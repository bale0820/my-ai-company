// GPT 직원 실행기 (OpenAI Codex SDK 사용)
// - ChatGPT 구독 로그인 또는 OpenAI API 키로 동작
// - 대화: 읽기 전용 샌드박스에서 한 번 답하기
// - 프로젝트 작업: ① 읽기 전용으로 계획 → ② CEO 결재 → ③ 프로젝트 폴더 안에서만 쓰기 가능한 샌드박스로 실행
const os = require('os');
const fs = require('fs');
const path = require('path');

// 작업 금지 폴더 (토큰 낭비 방지) — Claude 쪽과 같은 목록
const IGNORED = 'node_modules, .git, dist, build, release, .next, coverage, __pycache__, .venv';

async function client(useApiKey) {
  const { Codex } = await import('@openai/codex-sdk'); // ESM 패키지라 동적 import
  const env = { ...process.env };
  delete env.CODEX_API_KEY;
  if (!useApiKey) delete env.OPENAI_API_KEY; // 구독 모드: 키가 있으면 키로 청구되므로 뺀다
  const dirs = (process.env.MYCO_CODEX_PATHDIRS || '').split(path.delimiter).filter(Boolean);
  if (dirs.length) {
    const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
    env[key] = [...dirs, env[key] || ''].join(path.delimiter);
  }
  return new Codex({
    codexPathOverride: process.env.MYCO_CODEX_EXE || undefined, // 없으면 SDK가 node_modules에서 찾는다 (개발 모드)
    env,
    apiKey: useApiKey ? process.env.OPENAI_API_KEY : undefined,
  });
}

// Codex 사용량 → 공통 형식 (OpenAI는 input_tokens 안에 캐시 읽기가 포함되어 있어서 빼서 계산)
function toUsage(u) {
  if (!u) return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const cached = u.cached_input_tokens || 0;
  return {
    input: Math.max(0, (u.input_tokens || 0) - cached),
    output: u.output_tokens || 0,
    cacheRead: cached,
    cacheWrite: u.cache_write_input_tokens || 0,
  };
}
function addUsage(a, b) {
  return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite };
}

function scratchDir() {
  // 일반 대화용 빈 폴더 (읽을 파일이 없어야 엉뚱한 파일을 뒤지지 않는다)
  const dir = process.env.MYCO_GPT_SCRATCH || path.join(os.tmpdir(), 'myco-gpt-chat');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function transcript(messages) {
  if (messages.length === 1) return `[CEO]\n${messages[0].content}`;
  const past = messages.slice(0, -1).map((m) => `${m.role === 'user' ? 'CEO' : '나'}: ${m.content}`).join('\n\n');
  return `[지금까지의 대화]\n${past}\n\n[CEO의 새 메시지]\n${messages[messages.length - 1].content}`;
}

// ── 일반 대화 / 회의 ────────────────────────────────────────────
async function chat({ model, system, messages, useApiKey, signal }) {
  const codex = await client(useApiKey);
  const thread = codex.startThread({
    model,
    sandboxMode: 'read-only',
    workingDirectory: scratchDir(),
    skipGitRepoCheck: true,
    approvalPolicy: 'never',
    webSearchMode: 'disabled',
    modelReasoningEffort: 'low', // 대화는 깊게 생각할 필요가 적다 (토큰 절약)
  });
  const prompt =
    `[너의 역할과 규칙]\n${system}\n\n` +
    `이번에는 도구나 명령을 쓰지 말고 바로 답만 한다.\n\n${transcript(messages)}`;
  const turn = await thread.run(prompt, { signal });
  return { text: turn.finalResponse || '', usage: toUsage(turn.usage) };
}

// ── 프로젝트 작업 ───────────────────────────────────────────────
async function runStream(thread, prompt, { signal, onEvent, projectDir, changed }) {
  const { events } = await thread.runStreamed(prompt, { signal });
  let usage = null;
  let finalText = '';
  for await (const ev of events) {
    if (ev.type === 'item.started' && ev.item.type === 'command_execution') {
      onEvent({ kind: 'activity', text: `⌨️ 명령: ${String(ev.item.command).slice(0, 120)}` });
    }
    if (ev.type === 'item.completed') {
      const it = ev.item;
      if (it.type === 'file_change' && it.status === 'completed') {
        for (const c of it.changes || []) {
          const rel = path.relative(projectDir, path.resolve(projectDir, c.path)) || c.path;
          changed?.add(rel);
          onEvent({ kind: 'activity', text: `${c.kind === 'add' ? '📝 파일 작성' : c.kind === 'delete' ? '🗑 파일 삭제' : '✏️ 파일 수정'}: ${rel}` });
        }
      }
      if (it.type === 'command_execution' && it.status === 'failed') onEvent({ kind: 'activity', text: `⚠️ 명령 실패 (exit ${it.exit_code ?? '?'})` });
      if (it.type === 'agent_message' && it.text?.trim()) finalText = it.text;
      if (it.type === 'error') onEvent({ kind: 'activity', text: `⚠️ ${it.message}` });
    }
    if (ev.type === 'turn.completed') usage = ev.usage;
    if (ev.type === 'turn.failed') throw new Error(ev.error?.message || 'GPT 작업 실패');
    if (ev.type === 'error') throw new Error(ev.message);
  }
  return { text: finalText, usage: toUsage(usage), threadId: thread.id };
}

/**
 * GPT 직원이 프로젝트 폴더에서 일한다.
 * Codex는 도구 하나하나를 물어보는 방식이 아니어서, "계획 결재"로 안전장치를 둔다.
 */
async function runInProject({ agent, project, message, threadId, onEvent, requestApproval, abortController, readOnly = false, extraSystem = '', useApiKey }) {
  const codex = await client(useApiKey);
  const projectDir = project.path;
  const signal = abortController?.signal;
  const base = {
    model: agent.model,
    workingDirectory: projectDir,
    skipGitRepoCheck: true,
    approvalPolicy: 'never',
    webSearchMode: 'disabled',
    networkAccessEnabled: false,
    modelReasoningEffort: 'medium',
  };
  const rules =
    `[너의 역할과 규칙]\n${agent.system}\n\n` +
    `지금 너는 "${project.name}" 프로젝트 폴더에서 일한다.\n` +
    `- 이 폴더 밖의 파일은 절대 건드리지 않는다.\n` +
    `- ${IGNORED} 폴더는 읽거나 검색하지 않는다 (토큰 낭비).\n` +
    `- 한국어로 답한다.` +
    (extraSystem ? `\n\n${extraSystem}` : '');
  const changed = new Set();
  let usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

  // 리뷰 같은 읽기 전용 작업은 한 번에
  if (readOnly) {
    const thread = codex.startThread({ ...base, sandboxMode: 'read-only' });
    const r = await runStream(thread, `${rules}\n\n[CEO 지시]\n${message}`, { signal, onEvent, projectDir });
    return { text: r.text, usage: r.usage, threadId: r.threadId, changedFiles: [] };
  }

  // ① 계획 (읽기 전용)
  const planThread = threadId ? codex.resumeThread(threadId, { ...base, sandboxMode: 'read-only' }) : codex.startThread({ ...base, sandboxMode: 'read-only' });
  onEvent({ kind: 'activity', text: '🧭 작업 계획을 세우는 중 (읽기 전용)' });
  const plan = await runStream(
    planThread,
    `${rules}\n\n[CEO 지시]\n${message}\n\n` +
      `지금은 "계획 단계"다. 파일을 수정하지 말고 필요한 파일만 읽은 뒤 아래 형식으로 계획만 써라.\n` +
      `1) 할 일 요약 (2줄)\n2) 만들거나 고칠 파일 목록\n3) 실행할 명령 (없으면 "없음")\n4) 주의할 점`,
    { signal, onEvent, projectDir }
  );
  usage = addUsage(usage, plan.usage);

  // ② CEO 결재
  const decision = await requestApproval({ toolName: 'Plan', title: `GPT 작업 계획 결재 · ${agent.name}`, detail: plan.text || '(계획 없음)' });
  if (!decision.approved) {
    onEvent({ kind: 'note', text: plan.text });
    return {
      text: `계획이 반려되어 작업하지 않았어요.${decision.reason ? ` (사유: ${decision.reason})` : ''} 다른 방향으로 다시 지시해 주세요.`,
      usage,
      threadId: plan.threadId,
      changedFiles: [],
    };
  }

  // ③ 실행 (프로젝트 폴더 안에서만 쓰기 가능, 네트워크 차단)
  onEvent({ kind: 'activity', text: '🛠️ 승인된 계획대로 작업 시작 (폴더 안에서만 쓰기 가능)' });
  const execThread = codex.resumeThread(plan.threadId, { ...base, sandboxMode: 'workspace-write' });
  const done = await runStream(
    execThread,
    `CEO가 계획을 승인했다. 계획대로 진행해. 계획에 없는 파일은 만들거나 지우지 마.` +
      (decision.reason ? `\nCEO 메모: ${decision.reason}` : '') +
      `\n끝나면 무엇을 했는지 3줄로 보고해.`,
    { signal, onEvent, projectDir, changed }
  );
  usage = addUsage(usage, done.usage);
  return { text: done.text, usage, threadId: done.threadId, changedFiles: [...changed] };
}

module.exports = { chat, runInProject, toUsage };
