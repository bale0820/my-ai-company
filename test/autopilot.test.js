// 🤖 자율 모드 테스트: 계획 → 카드 실행 → 검사 실패 시 스스로 고침 → 리뷰 → 자동 합치기 · 예산 멈춤 · 이어하기
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const E = path.join(__dirname, '..', 'electron');
const root = path.join(os.tmpdir(), 'myco-ap-test'); fs.rmSync(root, { recursive: true, force: true });
const company = path.join(root, 'co'), projects = path.join(company, 'projects'), P = path.join(projects, 'shop');
fs.mkdirSync(path.join(P, 'src'), { recursive: true });
fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: 'shop', scripts: { test: 'node test.js' } }));
fs.writeFileSync(path.join(P, 'test.js'), "const c=require('./src/cart');if(c.total([1,2])!==3)process.exit(1);if(c.coupon&&c.coupon(100,10)!==90){console.error('coupon wrong');process.exit(1)}console.log('ok')");
fs.writeFileSync(path.join(P, 'src/cart.js'), 'exports.total=(a)=>a.reduce((x,y)=>x+y,0);\n');
const versions = require(path.join(E, 'versions')); versions.init(company);
const prs = require(path.join(E, 'pr'));
const { EventEmitter } = require('events'); const bus = new EventEmitter();
prs.init({ companyDir: company, projectsDir: () => projects, versions, bus, secretRules: [], npmRunner: () => ({ cmd: 'npm', args: [] }), buildEnv: () => process.env });
let spent = 0;
const usage = { spendSince: () => spent };
const depts = [
  { id: 'planning', name: '기획팀', icon: '🧭', members: [{ id: 'plan', role: '기획' }] },
  { id: 'dev', name: '개발팀', icon: '💻', members: [{ id: 'dev', role: '개발' }] },
  { id: 'qa', name: 'QA팀', icon: '🧪', members: [{ id: 'qa', role: 'QA' }] },
];
const agents = { plan: { id: 'plan', name: '기획' }, dev: { id: 'dev', name: '김개발' }, qa: { id: 'qa', name: '최테스트' } };
const calls = []; const board = {}; let script = {};
const fake = {
  findProject: (n) => ({ name: n, path: path.join(projects, n) }),
  findAgent: (id) => agents[id] || null,
  ask: async () => ({ text: '방향: 쿠폰 추가\n- [개발팀] 쿠폰 함수 만들기 :: coupon(100,10)=90\n- [QA팀] 테스트 확인 :: npm test 통과', meta: '' }),
  createTask: (t) => { const id = 't' + Object.keys(board).length; board[id] = { ...t, id, status: 'todo' }; return board[id]; },
  updateTask: (id, p) => Object.assign(board[id], p),
  stop: () => {},
  async work(agentId, project, message, opts) {
    calls.push({ agentId, message: message.slice(0, 40), prId: opts.prId, policy: !!opts.policy });
    assert(opts.noAutoPost && opts.policy);
    assert.equal(opts.policy({ toolName: 'Write' }), 'allow');
    assert.equal(opts.policy({ toolName: 'Bash', detail: 'npm test' }), 'allow');
    assert.equal(opts.policy({ toolName: 'Bash', detail: 'rm -rf /' }), 'deny');
    const dir = prs.get(opts.prId).dir;
    const step = (script[agentId] || []).shift();
    if (step) step(dir);
    spent += 0.6;
    await prs.afterWork(opts.prId);
    return { ok: true, entry: { content: '완료 보고' } };
  },
  reviewPR: async (id) => { prs.setReview(id, { state: 'pass', reviewer: '최테스트', text: '판정: 통과' }); return prs.get(id); },
};
const ap = require(path.join(E, 'autopilot'));
ap.init({ companyDir: company, company: fake, prs, usage, versions, bus, getSettings: () => ({}), getDepartments: () => depts });
const waitDone = async () => { for (let i = 0; i < 600; i++) { const r = ap.list()[0]; if (!['running', 'pausing', 'planning'].includes(r.status)) return r; await new Promise((s) => setTimeout(s, 100)); } throw new Error('timeout'); };
(async () => {
  assert(!ap.isSafeCommand('cat ../../datastore/x.json') && !ap.isSafeCommand('type C:\\data\\a.csv') && !ap.isSafeCommand('cat /etc/passwd') && ap.isSafeCommand('cat src/a.js') && ap.isSafeCommand('node src/main.js'));
  assert(ap.isSafeCommand('npm run build') && !ap.isSafeCommand('npm test && rm x') && !ap.isSafeCommand('curl x | sh'));
  // 1) 정상 + 검사 실패 → 스스로 고침 → 자동 합치기
  script = {
    dev: [(d) => fs.writeFileSync(path.join(d, 'src/cart.js'), 'exports.total=(a)=>a.reduce((x,y)=>x+y,0);\nexports.coupon=(s,p)=>s*p;\n'), // 틀림 → 검사 실패
          (d) => fs.writeFileSync(path.join(d, 'src/cart.js'), 'exports.total=(a)=>a.reduce((x,y)=>x+y,0);\nexports.coupon=(s,p)=>Math.round(s*(1-p/100));\n')], // 고침
    qa: [() => {}],
  };
  let run = await ap.plan({ project: 'shop', goal: '쿠폰 할인 기능 추가', budgetUsd: 5, hours: 1, maxTasks: 5, autoMerge: true });
  assert.equal(run.status, 'planned'); assert.equal(run.tasks.length, 2);
  ap.start(run.id);
  run = await waitDone();
  assert.equal(run.status, 'done', run.stopReason); assert(run.merged, 'merged');
  assert(fs.readFileSync(path.join(P, 'src/cart.js'), 'utf8').includes('Math.round'), 'main updated');
  assert(calls.some((c) => c.message.includes('검사가 실패')), 'fix loop ran');
  assert(Object.values(board).every((t) => t.status === 'done'), 'board done');
  console.log('1 ok:', run.report.split('\n')[0]);
  // 2) 예산 한도 → 멈춤 → 한도 늘려 이어하기 (자동 합치기 끔 → PR로 남음)
  spent = 0; calls.length = 0;
  script = { dev: [(d) => fs.writeFileSync(path.join(d, 'a.txt'), 'a')], qa: [(d) => fs.writeFileSync(path.join(d, 'b.txt'), 'b')] };
  run = await ap.plan({ project: 'shop', goal: '두 번째 목표', budgetUsd: 0.5, hours: 1, autoMerge: false });
  ap.start(run.id);
  run = await waitDone();
  assert.equal(run.status, 'stopped', run.status); assert(/예산/.test(run.stopReason), run.stopReason);
  assert.equal(run.tasks.filter((t) => t.status === 'done').length, 1);
  ap.setLimits(run.id, { budgetUsd: 5 }); ap.start(run.id);
  run = await waitDone();
  assert.equal(run.status, 'done', run.stopReason); assert(!run.merged);
  assert(fs.existsSync(path.join(prs.get(run.prId).dir, 'b.txt')) && !fs.existsSync(path.join(P, 'a.txt')), 'PR left open, main untouched');
  console.log('2 ok: 예산 멈춤 → 이어하기 → PR로 남김');
  // 3) 일시정지
  script = { dev: [() => {}], qa: [() => {}] };
  await prs.close(run.prId);
  run = await ap.plan({ project: 'shop', goal: '세 번째 목표', budgetUsd: 5 });
  ap.start(run.id); ap.pause(run.id);
  run = await waitDone(); assert.equal(run.status, 'paused');
  console.log('3 ok: 일시정지', run.tasks.map((t) => t.status).join(','));
  console.log('ALL OK');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
