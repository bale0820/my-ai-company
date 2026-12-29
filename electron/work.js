// 프로젝트 작업: 직원이 선택한 프로젝트 폴더 안에서 파일을 읽고/쓰고/명령을 실행한다.
// 읽기는 자동 허용, 쓰기·수정·명령 실행은 CEO 결재(승인)를 받아야 한다.
const path = require('path');
const { resolveProvider, sdkUsage } = require('../src/llm');

// 직원이 쓸 수 있는 도구
const TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'Bash'];
const READ_ONLY = ['Read', 'Glob', 'Grep']; // 결재 없이 자동 허용
// 토큰 낭비 방지: 거대한 자동 생성 폴더는 읽지 못하게 막는다
const IGNORED_DIRS = ['node_modules', '.git', 'dist', 'build', 'release', '.next', 'coverage', '__pycache__', '.venv', 'Library', 'Temp', 'Logs', 'UserSettings'];
function touchesIgnored(...values) {
  return values.some((v) => v && String(v).split(/[\\/]/).some((part) => IGNORED_DIRS.includes(part)));
}

// 경로가 프로젝트 폴더 안인지 확인 (../ 로 빠져나가는 것 차단)
function isInside(projectDir, target) {
  if (!target) return true;
  const abs = path.resolve(projectDir, String(target));
  const rel = path.relative(projectDir, abs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// 결재 카드에 보여줄 요약
function describe(toolName, input, projectDir) {
  const rel = (p) => (p ? path.relative(projectDir, path.resolve(projectDir, String(p))) || '.' : '');
  switch (toolName) {
    case 'Write':
      return {
        title: `파일 만들기: ${rel(input.file_path)}`,
        detail: String(input.content ?? '').slice(0, 4000),
      };
    case 'Edit':
      return {
        title: `파일 수정: ${rel(input.file_path)}`,
        detail: `- 변경 전\n${String(input.old_string ?? '').slice(0, 2000)}\n\n+ 변경 후\n${String(input.new_string ?? '').slice(0, 2000)}`,
      };
    case 'Bash':
      return { title: '명령 실행', detail: String(input.command ?? '') + (input.description ? `\n\n# ${input.description}` : '') };
    default:
      return { title: toolName, detail: JSON.stringify(input, null, 2).slice(0, 2000) };
  }
}

// 진행 상황 한 줄 요약 (채팅에 활동 기록으로 표시)
function activityLine(toolName, input, projectDir) {
  const rel = (p) => path.relative(projectDir, path.resolve(projectDir, String(p || '.'))) || '.';
  switch (toolName) {
    case 'Read': return `📖 읽는 중: ${rel(input.file_path)}`;
    case 'Glob': return `🔎 파일 찾는 중: ${input.pattern}`;
    case 'Grep': return `🔎 내용 검색 중: ${input.pattern}`;
    case 'Write': return `📝 파일 작성: ${rel(input.file_path)}`;
    case 'Edit': return `✏️ 파일 수정: ${rel(input.file_path)}`;
    case 'Bash': return `⌨️ 명령: ${String(input.command).slice(0, 120)}`;
    default: return `🔧 ${toolName}`;
  }
}

/**
 * 직원 한 명이 프로젝트에서 지시를 수행한다.
 * @param onEvent        진행 상황을 화면에 보내는 함수 ({ kind: 'activity' | 'text', text })
 * @param requestApproval 결재 요청 함수 → Promise<{ approved, reason }>
 */
// readOnly: 리뷰처럼 읽기만 하는 작업 (쓰기·명령 도구 없음, 결재 불필요)
// previewTool: () => Promise<{ text, image }> — 👀 실행 화면을 보는 도구 (Claude 직원이 작업 중에 직접 부른다)
async function runInProject({ agent, project, message, sessionId, onEvent, requestApproval, abortController, readOnly = false, extraSystem = '', previewTool = null }) {
  const provider = resolveProvider(agent.provider);

  // 연결이 없으면 mock: 파일 작업 없이 흉내만
  if (provider === 'mock') {
    return {
      text: `[mock] "${project.name}" 프로젝트에서 "${message}" 작업을 하려면 설정에서 Claude 로그인이나 API 키가 필요해요.`,
      usage: { input: 0, output: 0 },
      provider,
      sessionId,
    };
  }
  // 💻 사내 AI: 내 PC 모델이 도구를 불러서 파일을 읽고·고치고·명령 실행 (결재는 똑같이)
  if (provider === 'local') {
    const localAI = require('./local-ai');
    const tag = String(agent.model || '').replace(/^local:/, '');
    return require('./local-agent').runLocalAgent({
      agent, project, message, sessionId, onEvent, requestApproval, abortController, readOnly, extraSystem,
      chatTools: (opts) => localAI.chatTools({ tag, ...opts }),
    });
  }
  // 세션 ID는 "회사:ID" 형태로 저장한다 (모델을 Claude↔GPT로 바꾸면 이전 세션은 이어가지 않음)
  const family = provider.startsWith('openai') ? 'codex' : 'claude';
  const [savedFamily, savedId] = String(sessionId || '').includes(':') ? String(sessionId).split(/:(.*)/s) : ['claude', sessionId];
  sessionId = savedFamily === family ? savedId || undefined : undefined;

  // GPT 직원: Codex 엔진으로 (계획 결재 → 실행)
  if (family === 'codex') {
    if (!process.env.MYCO_CODEX_EXE && !hasDevCodex()) throw new Error('GPT 엔진이 설치되어 있지 않아요. ⚙️ 설정 → GPT 엔진 설치를 먼저 해 주세요.');
    const r = await require('../src/llm/codex').runInProject({
      agent, project, message, threadId: sessionId, onEvent, requestApproval, abortController, readOnly, extraSystem,
      useApiKey: provider === 'openai',
    });
    return { text: r.text, usage: r.usage, provider, model: agent.model, sessionId: r.threadId ? `codex:${r.threadId}` : undefined, costUsd: 0, changedFiles: r.changedFiles };
  }

  const { query, createSdkMcpServer, tool } = await import('@anthropic-ai/claude-agent-sdk');
  // 👀 look_at_preview: 프로젝트를 실행해서 브라우저 화면(스크린샷)·콘솔 오류·실패한 요청을 본다
  let mcpServers;
  if (previewTool && createSdkMcpServer && tool) {
    mcpServers = {
      preview: createSdkMcpServer({
        name: 'preview',
        version: '1.0.0',
        tools: [
          tool('look_at_preview', '이 프로젝트를 실행해서 실제 화면을 본다. 웹이면 브라우저 스크린샷·콘솔 오류·실패한 요청·로딩 시간, 창 프로그램(데스크톱 앱·Python GUI)이면 새로 뜬 창 스크린샷과 실행 로그의 오류를 돌려준다. 화면이 있는 프로그램을 만들거나 고친 뒤 결과를 확인할 때 쓴다.', {}, async () => {
            onEvent({ kind: 'activity', text: '👀 실행 화면 확인 중...' });
            try {
              const r = await previewTool();
              const content = [{ type: 'text', text: r.text }];
              if (r.image) content.push({ type: 'image', data: r.image.base64, mimeType: r.image.mediaType });
              onEvent({ kind: 'activity', text: '👀 ' + r.text.split('\n')[1] });
              return { content };
            } catch (err) {
              return { content: [{ type: 'text', text: '화면 확인 실패: ' + err.message }], isError: true };
            }
          }),
        ],
      }),
    };
  }
  const env = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: 'my-ai-company' };
  if (provider === 'claude-account') delete env.ANTHROPIC_API_KEY; // 계정 모드는 키 없이

  const projectDir = project.path;
  const systemPrompt =
    `${agent.system}\n\n` +
    (mcpServers ? '- 화면이 있는 프로그램(웹·창 프로그램)을 만들거나 고쳤으면 마지막에 mcp__preview__look_at_preview 도구로 실제 화면을 보고, 오류가 있으면 고친 뒤 다시 확인한다 (최대 3번).\n' : '') +
    `지금 너는 "${project.name}" 프로젝트 폴더(${projectDir})에서 일하고 있다.\n` +
    `- 파일은 반드시 이 폴더 안에서만 만들고 수정한다.\n` +
    `- 파일을 쓰거나 명령을 실행하면 CEO의 결재를 받는다. 반려되면 이유를 반영해서 다른 방법을 찾는다.\n` +
    `- ${IGNORED_DIRS.join(', ')} 폴더는 읽거나 검색하지 않는다 (토큰 낭비).\n` +
    `- 필요한 파일만 골라 읽고, 같은 파일을 반복해서 읽지 않는다.\n` +
    `- 작업이 끝나면 무엇을 했는지 짧게 보고한다. 한국어로 답한다.` + (extraSystem ? `\n\n${extraSystem}` : '');

  let text = '';
  let usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let newSessionId = sessionId;
  let costUsd = 0;
  const changedFiles = new Set(); // 승인되어 실제로 만들거나 고친 파일 (짝꿍 리뷰용)

  const stream = query({
    prompt: message,
    options: {
      cwd: projectDir,
      model: agent.model,
      systemPrompt,
      tools: readOnly ? READ_ONLY : TOOLS,
      permissionMode: 'default',
      settingSources: [],
      maxTurns: 20, // 무한 반복으로 토큰이 새지 않게 상한
      resume: sessionId || undefined, // 같은 프로젝트에서는 이전 대화를 이어간다
      env,
      abortController,
      pathToClaudeCodeExecutable: process.env.MYCO_CLAUDE_EXE || undefined,
      ...(mcpServers ? { mcpServers } : {}),

      // 읽기 도구 검문소: 읽기는 결재 없이 자동 허용되므로 hook으로 먼저 걸러낸다
      // (프로젝트 밖 경로, node_modules 같은 거대한 폴더 → 차단)
      hooks: {
        PreToolUse: [
          {
            matcher: 'Read|Glob|Grep',
            hooks: [
              async (hookInput) => {
                const ti = hookInput.tool_input || {};
                let reason = null;
                if (!isInside(projectDir, ti.file_path || ti.path)) reason = '프로젝트 폴더 밖의 파일은 읽을 수 없습니다.';
                else if (touchesIgnored(ti.file_path, ti.path, ti.pattern, ti.glob))
                  reason = `${IGNORED_DIRS.join(', ')} 폴더는 읽지 않습니다 (토큰 절약). 소스 파일만 보세요.`;
                if (!reason) return {};
                onEvent({ kind: 'activity', text: `🚫 차단: ${reason}` });
                return {
                  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
                };
              },
            ],
          },
        ],
      },

      // 결재: 읽기 외의 도구는 여기로 와서 CEO 승인을 기다린다
      canUseTool: async (toolName, input) => {
        const target = input.file_path || input.path;
        if (!isInside(projectDir, target)) {
          onEvent({ kind: 'activity', text: `⛔ 프로젝트 밖 접근 차단: ${target}` });
          return { behavior: 'deny', message: '프로젝트 폴더 밖의 파일은 다룰 수 없습니다.' };
        }
        if (touchesIgnored(input.file_path, input.path, input.pattern, input.glob)) {
          onEvent({ kind: 'activity', text: `🚫 토큰 절약: ${IGNORED_DIRS.join('/')} 폴더 접근 차단` });
          return { behavior: 'deny', message: `${IGNORED_DIRS.join(', ')} 폴더는 읽지 않습니다. 소스 파일만 보세요.` };
        }
        if (READ_ONLY.includes(toolName)) return { behavior: 'allow', updatedInput: input };
        if (toolName.startsWith('mcp__preview__')) return { behavior: 'allow', updatedInput: input }; // 👀 보기만 하는 도구

        const { title, detail } = describe(toolName, input, projectDir);
        const decision = await requestApproval({ toolName, title, detail });
        if (decision.approved) {
          if (input.file_path) changedFiles.add(path.relative(projectDir, path.resolve(projectDir, String(input.file_path))));
          return { behavior: 'allow', updatedInput: input };
        }
        return {
          behavior: 'deny',
          message: `CEO가 반려했습니다${decision.reason ? `: ${decision.reason}` : '.'}`,
        };
      },
    },
  });

  for await (const m of stream) {
    if (m.type === 'assistant') {
      for (const block of m.message?.content || []) {
        if (block.type === 'tool_use') onEvent({ kind: 'activity', text: activityLine(block.name, block.input || {}, projectDir) });
        if (block.type === 'text' && block.text?.trim()) onEvent({ kind: 'text', text: block.text });
      }
    }
    if (m.type === 'result') {
      newSessionId = m.session_id || newSessionId;
      usage = sdkUsage(m.usage);
      costUsd = m.total_cost_usd ?? 0;
      if (m.subtype === 'success' && !m.is_error) text = m.result;
      else throw new Error(m.result || (m.errors || []).join(', ') || m.subtype);
    }
  }

  return { text, usage, provider, model: agent.model, sessionId: newSessionId ? `claude:${newSessionId}` : undefined, costUsd, changedFiles: [...changedFiles] };
}

// 개발 모드에서는 node_modules 안의 Codex 엔진을 쓸 수 있다
function hasDevCodex() {
  try {
    require.resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`);
    return true;
  } catch {
    return false;
  }
}

module.exports = { runInProject, isInside, touchesIgnored, IGNORED_DIRS };
