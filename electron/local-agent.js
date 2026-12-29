// 💻 코딩 사내 AI: 내 PC의 모델이 도구를 불러서 프로젝트 파일을 읽고·고치고·명령을 실행한다
//   - 도구: list_files, read_file, search, write_file, edit_file, run_command
//   - 읽기는 자동, 쓰기·수정·명령은 Claude 직원과 똑같이 CEO 결재 (🤖 자율 모드 정책도 그대로)
//   - 프로젝트 폴더 밖 경로·무거운 폴더(node_modules 등)는 막는다
//   - llama-server(--jinja)의 OpenAI식 tool_calls를 쓰고, 모델이 <tool_call> 글로 쓰면 그것도 읽는다
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { randomUUID } = require('crypto');

const IGNORED = ['node_modules', '.git', 'dist', 'build', 'release', '.next', 'coverage', '__pycache__', '.venv', 'venv', 'Library', 'Temp', 'Logs', 'UserSettings', 'obj', 'bin'];
const MAX_STEPS = 30;
const READ_CAP = 8000;
const OUT_CAP = 4000;
let SESS_DIR = path.join(os.tmpdir(), 'myco-local-sessions');
let buildEnv = (x) => ({ ...process.env, ...x });
function configure({ sessionDir, env } = {}) {
  if (sessionDir) SESS_DIR = sessionDir;
  if (env) buildEnv = env;
}

const TOOLS = [
  { name: 'list_files', description: '폴더의 파일 목록을 본다 (node_modules 등 무거운 폴더는 빠짐)', parameters: { type: 'object', properties: { path: { type: 'string', description: '프로젝트 안 폴더 (기본 .)' }, depth: { type: 'integer', description: '몇 단계 아래까지 (기본 3)' } } } },
  { name: 'read_file', description: '파일 내용을 줄 번호와 함께 읽는다. 큰 파일은 start_line/end_line으로 나눠 읽는다', parameters: { type: 'object', properties: { path: { type: 'string' }, start_line: { type: 'integer' }, end_line: { type: 'integer' } }, required: ['path'] } },
  { name: 'search', description: '프로젝트 파일 안에서 글자나 정규식을 찾는다', parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string', description: '찾을 폴더 (기본 .)' } }, required: ['pattern'] } },
  { name: 'write_file', description: '새 파일을 만들거나 파일 전체를 다시 쓴다', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'edit_file', description: '파일의 일부를 바꾼다. old_text는 파일에 정확히 한 번 나오는 원문이어야 한다 (먼저 read_file로 확인)', parameters: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['path', 'old_text', 'new_text'] } },
  { name: 'run_command', description: '프로젝트 폴더에서 명령을 실행한다 (예: npm test, node src/main.js). 2분 제한', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
];
const READ_ONLY = new Set(['list_files', 'read_file', 'search']);

// ── 경로 안전 ────────────────────────────────────────────────────
function resolveIn(dir, p) {
  const abs = path.resolve(dir, String(p || '.'));
  const rel = path.relative(dir, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('프로젝트 폴더 밖은 볼 수 없어요');
  if (rel.split(/[\\/]/).some((part) => IGNORED.includes(part))) throw new Error(`${rel}: 자동 생성 폴더라 건너뛰어요`);
  return { abs, rel: rel || '.' };
}

// ── 도구 실행 ────────────────────────────────────────────────────
function listFiles(dir, p = '.', depth = 3) {
  const { abs } = resolveIn(dir, p);
  const out = [];
  const walk = (d, rel, lv) => {
    if (out.length >= 200 || lv > Math.min(6, depth)) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const e of ents) {
      if (IGNORED.includes(e.name) || e.name === '.DS_Store') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { out.push(r + '/'); walk(path.join(d, e.name), r, lv + 1); } else out.push(r);
      if (out.length >= 200) { out.push('… (더 있음)'); return; }
    }
  };
  walk(abs, p === '.' ? '' : path.relative(dir, abs).replace(/\\/g, '/'), 1);
  return out.join('\n') || '(빈 폴더)';
}
function readFile(dir, p, start, end) {
  const { abs, rel } = resolveIn(dir, p);
  const buf = fs.readFileSync(abs);
  if (buf.subarray(0, 8000).includes(0)) return `${rel}: 바이너리 파일이라 읽지 않았어요 (${buf.length}바이트)`;
  const lines = buf.toString('utf8').split('\n');
  const s = Math.max(1, Number(start) || 1);
  let e = Math.min(lines.length, Number(end) || lines.length);
  let out = '';
  for (let i = s; i <= e; i++) {
    const line = `${String(i).padStart(4)}| ${lines[i - 1]}\n`;
    if (out.length + line.length > READ_CAP) { e = i - 1; out += `… (${lines.length}줄 중 ${s}~${e}줄까지. 나머지는 start_line=${e + 1}로 읽기)\n`; break; }
    out += line;
  }
  return out || '(빈 파일)';
}
function search(dir, pattern, p = '.') {
  const { abs } = resolveIn(dir, p);
  let re;
  try { re = new RegExp(pattern, 'i'); } catch { re = new RegExp(String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
  const hits = [];
  const walk = (d) => {
    if (hits.length >= 80) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (IGNORED.includes(e.name)) continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.isFile()) {
        let t;
        try { const b = fs.readFileSync(f); if (b.length > 1e6 || b.subarray(0, 4000).includes(0)) continue; t = b.toString('utf8'); } catch { continue; }
        t.split('\n').forEach((line, i) => { if (hits.length < 80 && re.test(line)) hits.push(`${path.relative(dir, f).replace(/\\/g, '/')}:${i + 1}: ${line.trim().slice(0, 200)}`); });
      }
    }
  };
  walk(abs);
  return hits.length ? hits.join('\n') + (hits.length >= 80 ? '\n… (더 있음)' : '') : '찾은 것 없음';
}
function runCommand(dir, command, signal) {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const child = spawn(isWin ? 'cmd.exe' : 'bash', isWin ? ['/d', '/s', '/c', command] : ['-lc', command], { cwd: dir, env: buildEnv({ CI: '1', FORCE_COLOR: '0' }), windowsHide: true });
    let out = '';
    const add = (b) => { out += b.toString(); if (out.length > 200000) out = out.slice(-100000); };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const kill = () => { try { child.kill(); } catch {} };
    const timer = setTimeout(() => { kill(); out += '\n⏱️ 2분이 지나서 멈췄어요 (서버처럼 계속 도는 명령은 실행하지 마세요)'; }, 120000);
    signal?.addEventListener('abort', kill, { once: true });
    child.on('error', (e) => { clearTimeout(timer); resolve(`실행 실패: ${e.message}`); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const t = out.replace(/\x1b\[[0-9;]*m/g, '').trim();
      resolve(`종료 코드 ${code}\n${t.length > OUT_CAP ? '…' + t.slice(-OUT_CAP) : t || '(출력 없음)'}`);
    });
  });
}

// 결재 카드 (Claude 직원과 같은 모양 → 🤖 자율 모드 정책도 그대로 적용)
function approvalFor(name, args, dir) {
  const rel = (p) => { try { return resolveIn(dir, p).rel; } catch { return String(p); } };
  if (name === 'write_file') return { toolName: 'Write', title: `파일 만들기: ${rel(args.path)}`, detail: String(args.content ?? '').slice(0, 4000) };
  if (name === 'edit_file') return { toolName: 'Edit', title: `파일 수정: ${rel(args.path)}`, detail: `- 변경 전\n${String(args.old_text ?? '').slice(0, 2000)}\n\n+ 변경 후\n${String(args.new_text ?? '').slice(0, 2000)}` };
  return { toolName: 'Bash', title: '명령 실행', detail: String(args.command ?? '') };
}
function activity(name, args) {
  switch (name) {
    case 'list_files': return `📂 목록: ${args.path || '.'}`;
    case 'read_file': return `📖 읽는 중: ${args.path}`;
    case 'search': return `🔎 검색: ${args.pattern}`;
    case 'write_file': return `📝 파일 작성: ${args.path}`;
    case 'edit_file': return `✏️ 파일 수정: ${args.path}`;
    case 'run_command': return `⌨️ 명령: ${String(args.command).slice(0, 120)}`;
    default: return `🔧 ${name}`;
  }
}

async function execTool(name, args, ctx) {
  const { dir, requestApproval, changed, signal, readOnly } = ctx;
  if (!TOOLS.some((t) => t.name === name)) return `없는 도구예요: ${name}. 쓸 수 있는 도구: ${TOOLS.map((t) => t.name).join(', ')}`;
  if (readOnly && !READ_ONLY.has(name)) return '이 작업은 읽기 전용이에요 (파일을 바꾸거나 명령을 실행할 수 없어요)';
  try {
    if (name === 'list_files') return listFiles(dir, args.path, args.depth);
    if (name === 'read_file') return readFile(dir, args.path, args.start_line, args.end_line);
    if (name === 'search') return search(dir, args.pattern, args.path);
    // 쓰기·수정·명령: 먼저 확인할 수 있는 건 확인하고 결재
    let target;
    if (name === 'write_file' || name === 'edit_file') {
      target = resolveIn(dir, args.path);
      if (name === 'edit_file') {
        const cur = fs.readFileSync(target.abs, 'utf8');
        const n = String(args.old_text) ? cur.split(String(args.old_text)).length - 1 : 0;
        if (n !== 1) return n === 0 ? 'old_text를 파일에서 찾지 못했어요. read_file로 정확한 원문을 확인한 뒤 다시 하세요' : `old_text가 ${n}번 나와요. 앞뒤 줄을 더 넣어서 한 곳만 가리키게 하세요`;
      }
    }
    if (name === 'run_command' && !String(args.command || '').trim()) return '명령이 비었어요';
    const decision = await requestApproval(approvalFor(name, args, dir));
    if (!decision?.approved) return `CEO가 반려했어요${decision?.reason ? `: ${decision.reason}` : ''}. 다른 방법을 쓰거나, 안 되면 하지 말고 보고하세요`;
    if (name === 'write_file') {
      fs.mkdirSync(path.dirname(target.abs), { recursive: true });
      fs.writeFileSync(target.abs, String(args.content ?? ''));
      changed.add(target.rel);
      return `저장했어요: ${target.rel} (${Buffer.byteLength(String(args.content ?? ''))}바이트)`;
    }
    if (name === 'edit_file') {
      const cur = fs.readFileSync(target.abs, 'utf8');
      fs.writeFileSync(target.abs, cur.replace(String(args.old_text), () => String(args.new_text)));
      changed.add(target.rel);
      return `고쳤어요: ${target.rel}`;
    }
    return await runCommand(dir, String(args.command), signal);
  } catch (err) {
    return `오류: ${err.message}`;
  }
}

// 모델이 tool_calls 대신 글로 <tool_call>{...}</tool_call> 을 쓰는 경우
function parseTextCalls(content) {
  const calls = [];
  for (const m of String(content || '').matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)) {
    try {
      const j = JSON.parse(m[1]);
      if (j.name) calls.push({ id: 'txt-' + calls.length, function: { name: j.name, arguments: typeof j.arguments === 'string' ? j.arguments : JSON.stringify(j.arguments || {}) } });
    } catch {}
  }
  return calls;
}
const stripCalls = (c) => String(c || '').replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();

// 긴 대화 줄이기: 오래된 도구 결과는 짧게
function compact(messages) {
  const keepFrom = Math.max(2, messages.length - 14);
  return messages.map((m, i) => (i >= 2 && i < keepFrom && m.role === 'tool' && m.content.length > 300 ? { ...m, content: m.content.slice(0, 200) + '\n…(앞부분 결과 생략)' } : m));
}

function loadSession(id) {
  if (!id) return [];
  try { return JSON.parse(fs.readFileSync(path.join(SESS_DIR, `${id.replace(/[^\w-]/g, '')}.json`), 'utf8')); } catch { return []; }
}
function saveSession(id, msgs) {
  try {
    fs.mkdirSync(SESS_DIR, { recursive: true });
    // 다음 대화에는 사용자 요청과 최종 답만 (도구 기록은 빼서 가볍게)
    const slim = msgs.filter((m) => (m.role === 'user' || (m.role === 'assistant' && !m.tool_calls?.length)) && m.content).slice(-12);
    fs.writeFileSync(path.join(SESS_DIR, `${id}.json`), JSON.stringify(slim));
  } catch {}
}

async function runLocalAgent({ agent, project, message, sessionId, onEvent = () => {}, requestApproval, abortController, readOnly = false, extraSystem = '', chatTools }) {
  const dir = path.resolve(project.path);
  const signal = abortController?.signal;
  const sid = sessionId && String(sessionId).startsWith('local:') ? String(sessionId).slice(6) : randomUUID();
  const system = `너는 「${agent.name}」, ${agent.title || '개발자'}야. CEO의 PC에서 도는 사내 AI 개발자라서 인터넷 없이 일한다.
지금 프로젝트 폴더: ${project.name}
일하는 방법:
1. 먼저 list_files·read_file·search로 관련 파일을 확인한다. 추측으로 고치지 않는다.
2. 고칠 때는 edit_file로 필요한 부분만 바꾼다 (새 파일은 write_file). 경로는 프로젝트 기준 상대 경로.
3. 고친 뒤 테스트나 실행 명령이 있으면 run_command로 확인한다. 서버처럼 계속 도는 명령은 실행하지 않는다.
4. 다 끝나면 도구 없이 한국어로 짧게 보고한다: 무엇을 바꿨는지, 확인 결과, 남은 문제.
${readOnly ? '이번 작업은 읽기 전용이다. 파일을 바꾸지 말고 확인·의견만 말한다.\n' : ''}${extraSystem ? '\n' + extraSystem : ''}`;
  const tools = TOOLS.filter((t) => !readOnly || READ_ONLY.has(t.name)).map((t) => ({ type: 'function', function: t }));
  const messages = [{ role: 'system', content: system }, ...loadSession(sid), { role: 'user', content: message }];
  const changed = new Set();
  const usage = { input: 0, output: 0 };
  let finalText = '';
  for (let step = 0; step < MAX_STEPS; step++) {
    if (signal?.aborted) throw Object.assign(new Error('중단했어요'), { name: 'AbortError' });
    const r = await chatTools({ messages: compact(messages), tools, maxTokens: 2048, signal });
    usage.input += r.usage?.input || 0;
    usage.output += r.usage?.output || 0;
    const msg = r.message || {};
    let calls = Array.isArray(msg.tool_calls) && msg.tool_calls.length ? msg.tool_calls : parseTextCalls(msg.content);
    const text = stripCalls(msg.content);
    if (!calls.length) { finalText = text; messages.push({ role: 'assistant', content: text }); break; }
    calls = calls.slice(0, 5).map((c, i) => ({ id: c.id || `call-${step}-${i}`, type: 'function', function: { name: c.function?.name, arguments: c.function?.arguments || '{}' } }));
    if (text) onEvent({ kind: 'text', text });
    messages.push({ role: 'assistant', content: text || '', tool_calls: calls });
    for (const c of calls) {
      let args = {};
      try { args = typeof c.function.arguments === 'string' ? JSON.parse(c.function.arguments || '{}') : c.function.arguments || {}; } catch { messages.push({ role: 'tool', tool_call_id: c.id, content: '인자를 JSON으로 읽지 못했어요. 올바른 JSON으로 다시 부르세요' }); continue; }
      onEvent({ kind: 'activity', text: activity(c.function.name, args) });
      const out = await execTool(c.function.name, args, { dir, requestApproval, changed, signal, readOnly });
      messages.push({ role: 'tool', tool_call_id: c.id, content: String(out) });
    }
    if (step === MAX_STEPS - 1) finalText = `⚠️ ${MAX_STEPS}단계 안에 끝내지 못했어요. 지금까지 바꾼 파일: ${[...changed].join(', ') || '없음'}. 남은 일을 다시 시켜 주세요.`;
  }
  saveSession(sid, messages);
  return { text: finalText || '(보고 없음)', usage, provider: 'local', model: agent.model, sessionId: `local:${sid}`, costUsd: 0, changedFiles: [...changed] };
}

module.exports = { runLocalAgent, configure, TOOLS, _execTool: execTool, _parseTextCalls: parseTextCalls, _resolveIn: resolveIn };
