// 💻 코딩 사내 AI 테스트: 도구 호출로 파일 읽기·고치기·명령 → 결재 · 폴더 밖 차단 · 읽기 전용 · <tool_call> 글 형식 · work.js 연결
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const E = path.join(__dirname, '..', 'electron');
const root = path.join(os.tmpdir(), 'myco-la-test'); fs.rmSync(root, { recursive: true, force: true });
const P = path.join(root, 'game'); fs.mkdirSync(path.join(P, 'src'), { recursive: true }); fs.mkdirSync(path.join(P, 'node_modules/x'), { recursive: true });
fs.writeFileSync(path.join(P, 'src/score.js'), "function add(a, b) {\n  return a - b; // 버그\n}\nmodule.exports = { add };\n");
fs.writeFileSync(path.join(P, 'test.js'), "const { add } = require('./src/score');\nif (add(2, 3) !== 5) { console.log('FAIL'); process.exit(1); }\nconsole.log('PASS');\n");
fs.writeFileSync(path.join(root, 'secret.txt'), 'TOP SECRET');
const la = require(path.join(E, 'local-agent'));
la.configure({ sessionDir: path.join(root, 'sess') });
const call = (name, args, id) => ({ id: id || name, type: 'function', function: { name, arguments: JSON.stringify(args) } });
function scripted(steps) {
  const seen = [];
  return { seen, fn: async ({ messages, tools }) => {
    seen.push({ last: messages[messages.length - 1], tools: tools.map((t) => t.function.name), n: messages.length });
    const s = steps.shift();
    return { message: s, usage: { input: 10, output: 5 } };
  } };
}
const approvals = [];
const approveAll = async (req) => { approvals.push(req); return { approved: true }; };
(async () => {
  // 1) 정상 흐름: 목록 → 읽기 → 고치기 → 테스트 → 보고
  const m = scripted([
    { content: '', tool_calls: [call('list_files', {})] },
    { content: '', tool_calls: [call('read_file', { path: 'src/score.js' })] },
    { content: '빼기를 더하기로 고칠게요', tool_calls: [call('edit_file', { path: 'src/score.js', old_text: 'return a - b; // 버그', new_text: 'return a + b;' })] },
    { content: '', tool_calls: [call('run_command', { command: 'node test.js' })] },
    { content: 'add 함수의 빼기를 더하기로 고쳤고 테스트 PASS예요.' },
  ]);
  const events = [];
  const r = await la.runLocalAgent({ agent: { name: '노코더', title: '개발', model: 'local:auto' }, project: { name: 'game', path: P }, message: '점수 계산 버그 고쳐줘', onEvent: (e) => events.push(e), requestApproval: approveAll, chatTools: m.fn });
  assert.equal(fs.readFileSync(path.join(P, 'src/score.js'), 'utf8').includes('return a + b;'), true);
  assert.deepEqual(r.changedFiles, ['src/score.js']);
  assert(r.text.includes('PASS') && r.sessionId.startsWith('local:') && r.costUsd === 0);
  assert(!m.seen[1].last.content.includes('node_modules'), 'node_modules 숨김');
  assert(m.seen[2].last.content.includes('2|   return a - b'), '줄 번호');
  assert(m.seen[4].last.content.includes('PASS') && m.seen[4].last.content.includes('종료 코드 0'));
  assert.deepEqual(approvals.map((a) => a.toolName), ['Edit', 'Bash']);
  assert.equal(approvals[1].detail, 'node test.js', '자율 모드 정책이 읽는 형식');
  assert(events.some((e) => e.text.startsWith('✏️')) && events.some((e) => e.kind === 'text'));
  console.log('1 ok: 읽기→수정→테스트→보고, 결재 2번');
  // 2) 안전: 폴더 밖·node_modules·반려·모호한 수정·읽기 전용
  approvals.length = 0;
  const m2 = scripted([
    { content: '', tool_calls: [call('read_file', { path: '../secret.txt' }, 'a'), call('read_file', { path: 'node_modules/x/i.js' }, 'b'), call('write_file', { path: '../evil.js', content: 'x' }, 'c')] },
    { content: '', tool_calls: [call('edit_file', { path: 'src/score.js', old_text: 'a', new_text: 'z' })] },
    { content: '', tool_calls: [call('write_file', { path: 'src/new.js', content: 'x' })] },
    { content: '못 했어요' },
  ]);
  const r2 = await la.runLocalAgent({ agent: { name: 'A' }, project: { name: 'game', path: P }, message: 'x', requestApproval: async (q) => { approvals.push(q); return { approved: false, reason: '아직 안 돼' }; }, chatTools: m2.fn });
  const toolMsgs = m2.seen[1] && m2.seen.slice(1).map((s) => s.last.content);
  assert(toolMsgs[0].includes('폴더 밖'), '쓰기 폴더 밖 차단: ' + toolMsgs[0]);
  assert(toolMsgs[1].includes('번 나와요') || toolMsgs[1].includes('찾지 못'), '모호한 수정: ' + toolMsgs[1]);
  assert(toolMsgs[2].includes('반려') && !fs.existsSync(path.join(P, 'src/new.js')));
  assert(!fs.existsSync(path.join(root, 'evil.js')) && approvals.length === 1, '결재까지 간 건 반려된 write 하나');
  assert.deepEqual(r2.changedFiles, []);
  // 첫 단계의 3개 도구 결과 각각 확인
  const m3 = scripted([{ content: '', tool_calls: [call('read_file', { path: '../secret.txt' }, 'a'), call('read_file', { path: 'node_modules/x/i.js' }, 'b')] }, { content: '끝' }]);
  const captured = [];
  await la.runLocalAgent({ agent: { name: 'A' }, project: { name: 'game', path: P }, message: 'x', requestApproval: approveAll, chatTools: async (o) => { captured.push(o.messages); return m3.fn(o); } });
  const tm = captured[1].filter((x) => x.role === 'tool').map((x) => x.content);
  assert(tm[0].includes('폴더 밖') && !tm[0].includes('TOP SECRET') && tm[1].includes('자동 생성 폴더'));
  const ro = scripted([{ content: '', tool_calls: [call('write_file', { path: 'a.js', content: 'x' })] }, { content: '읽기만 했어요' }]);
  await la.runLocalAgent({ agent: { name: 'A' }, project: { name: 'game', path: P }, message: 'x', readOnly: true, requestApproval: approveAll, chatTools: ro.fn });
  assert(!ro.seen[0].tools.includes('write_file') && ro.seen[1].last.content.includes('읽기 전용') && !fs.existsSync(path.join(P, 'a.js')));
  console.log('2 ok: 폴더 밖·node_modules 차단, 반려, 모호한 수정, 읽기 전용');
  // 3) 모델이 <tool_call> 글로 쓰는 경우 + 세션 이어가기
  const m4 = scripted([
    { content: '확인할게요 <tool_call>{"name": "search", "arguments": {"pattern": "add"}}</tool_call>' },
    { content: 'add는 src/score.js에 있어요' },
  ]);
  const r4 = await la.runLocalAgent({ agent: { name: 'A' }, project: { name: 'game', path: P }, message: 'add 어디 있어?', sessionId: r.sessionId, requestApproval: approveAll, chatTools: m4.fn });
  assert(m4.seen[1].last.content.includes('src/score.js:1'), '글 형식 도구 호출');
  assert(m4.seen[0].n >= 4, '이전 대화 이어짐');
  assert.equal(r4.sessionId, r.sessionId);
  console.log('3 ok: <tool_call> 글 형식, 세션 이어가기');
  // 4) work.js가 사내 AI 직원을 local-agent로 보냄
  const laPath = require.resolve(path.join(E, 'local-ai'));
  require.cache[laPath] = { id: laPath, filename: laPath, loaded: true, exports: { chatTools: async ({ tag }) => { assert.equal(tag, 'qwen3-coder-30b'); return { message: { content: 'work.js 경유 OK' }, usage: {} }; } } };
  const work = require(path.join(E, 'work'));
  const w = await work.runInProject({ agent: { name: 'B', provider: 'local', model: 'local:qwen3-coder-30b' }, project: { name: 'game', path: P }, message: 'hi', onEvent: () => {}, requestApproval: approveAll });
  assert.equal(w.text, 'work.js 경유 OK');
  console.log('4 ok: work.js → local-agent (직원 모델 태그 전달)');
  console.log('ALL OK');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
