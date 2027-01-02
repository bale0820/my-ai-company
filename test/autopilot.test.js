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

  // 4) ⏳ 한도 대기: 한도 오류 → 실패 대신 대기 → 시간이 되면 끊어진 작업부터 자동으로 이어서
  const now0 = Date.parse('2027-01-02T06:00:00Z');
  assert.equal(ap._parseResetAt('Claude AI usage limit reached|' + Math.floor((now0 + 2 * 3600000) / 1000), now0), now0 + 2 * 3600000 + 60000, 'Claude Code 형식 (epoch)');
  assert.equal(ap._parseResetAt('Rate limit. Please try again in 20 minutes', now0), now0 + 20 * 60000 + 60000);
  assert.equal(ap._parseResetAt('한도 초과: 45분 후 다시 시도', now0), now0 + 45 * 60000 + 60000);
  assert.equal(ap._parseResetAt('429 Too Many Requests', now0), now0 + 30 * 60000, '못 찾으면 30분');
  assert.equal(ap._parseResetAt('retry after 5 seconds', now0), now0 + 5 * 60000, '최소 5분');
  assert.equal(ap._parseResetAt('limit reached|' + Math.floor((now0 + 5 * 86400000) / 1000), now0), now0 + 24 * 3600000, '최대 24시간');
  const d = new Date(now0); d.setHours(17, 0, 0, 0); if (d.getTime() <= now0) d.setDate(d.getDate() + 1);
  assert.equal(ap._parseResetAt('usage limit reached, resets 5pm', now0), d.getTime() + 60000, '시각 형식');

  await prs.close(ap.list()[0].prId).catch(() => {});
  ap.stop(ap.list()[0].id);
  spent = 0; calls.length = 0;
  let limitOnce = true;
  const realWork = fake.work;
  fake.work = async function (agentId, project, message, opts) {
    if (agentId === 'qa' && limitOnce) { limitOnce = false; throw new Error('Claude AI usage limit reached|' + Math.floor((Date.now() + 40 * 60000) / 1000)); }
    return realWork.call(this, agentId, project, message, opts);
  };
  const powers = []; bus.on('autopilot-power', (p) => powers.push(p.on));
  script = { dev: [(dd) => fs.writeFileSync(path.join(dd, 'w1.txt'), '1')], qa: [(dd) => fs.writeFileSync(path.join(dd, 'w2.txt'), '2')] };
  run = await ap.plan({ project: 'shop', goal: '네 번째 목표', budgetUsd: 5, hours: 1 });
  ap.start(run.id);
  run = await waitDone();
  assert.equal(run.status, 'waiting', run.stopReason);
  assert.deepEqual(run.tasks.map((t) => t.status), ['done', 'todo'], '끝난 건 그대로, 끊어진 건 할 일로');
  assert(run.waitUntil > Date.now() + 35 * 60000 && run.waitUntil < Date.now() + 45 * 60000, '오류에 적힌 시각 + 1분');
  assert.equal(powers[powers.length - 1], true, '기다리는 동안 절전 막기 유지');
  await assert.rejects(ap.plan({ project: 'shop', goal: 'x' }), /진행 중/);
  const elapsedAtWait = run.elapsedBefore;
  // 아직 시간이 안 됐으면 그대로
  ap._checkWaiting(Date.now());
  assert.equal(ap.list()[0].status, 'waiting');
  // 시간이 되면 자동으로 이어서
  ap._checkWaiting(run.waitUntil + 1);
  run = await waitDone();
  assert.equal(run.status, 'done', run.stopReason);
  assert(calls.filter((c) => c.agentId === 'dev').length === 1, '끝난 작업은 다시 안 함');
  assert(fs.existsSync(path.join(prs.get(run.prId).dir, 'w2.txt')), '끊어진 작업부터 이어서 완료');
  assert(run.log.some((l) => /한도 대기 끝/.test(l.text)));
  assert(run.elapsedBefore - elapsedAtWait < 60000, '기다린 시간은 시간 한도에 안 셈');
  assert.equal(powers[powers.length - 1], false);
  console.log('4 ok: ⏳ 한도 대기 → 자동 이어하기');

  // 5) ⚡ 지금 바로 시도 · 대기 중 멈추기
  await prs.close(run.prId).catch(() => {});
  limitOnce = true;
  script = { dev: [() => {}], qa: [() => {}] };
  spent = 0;
  run = await ap.plan({ project: 'shop', goal: '다섯 번째 목표', budgetUsd: 5 });
  ap.start(run.id);
  run = await waitDone();
  assert.equal(run.status, 'waiting');
  ap.tryNow(run.id);
  run = await waitDone();
  assert.equal(run.status, 'done', run.stopReason);
  assert.throws(() => ap.tryNow(run.id), /한도 대기 중인 작업이 아니에요/);
  await prs.close(run.prId).catch(() => {});
  limitOnce = true;
  spent = 0;
  run = await ap.plan({ project: 'shop', goal: '여섯 번째 목표', budgetUsd: 5 });
  ap.start(run.id);
  run = await waitDone();
  assert.equal(run.status, 'waiting');
  await ap.stop(run.id);
  assert.equal(ap.list()[0].status, 'stopped');
  assert.equal(powers[powers.length - 1], false, '대기 중 멈추면 절전 막기 해제');
  // 한도가 아닌 오류는 예전처럼 실패
  fake.work = async () => { throw new Error('파일을 찾을 수 없어요'); };
  spent = 0;
  run = await ap.plan({ project: 'shop', goal: '일곱 번째 목표', budgetUsd: 5 });
  ap.start(run.id);
  run = await waitDone();
  assert.equal(run.status, 'failed');
  console.log('5 ok: ⚡ 지금 바로 시도 · 대기 중 멈추기 · 일반 오류는 실패');
  console.log('ALL OK');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
