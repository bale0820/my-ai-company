// 🪄 무엇이든 만들기 테스트: 종류 판단 · 비서실장 JSON · 이름 겹침 · 틀이 실제로 돌아가는지 · 요청서 · 자율 모드 시작/실패
const assert = require('assert'), path = require('path'), fs = require('fs');
const { execFileSync } = require('child_process');
const any = require(path.join(__dirname, '..', 'electron', 'anything'));

assert.equal(any._guessKind('간단한 점프 게임 만들어 줘'), 'game');
assert.equal(any._guessKind('월별 매출 보고서'), 'doc');
assert.equal(any._guessKind('재고 관리 API 서버'), 'api');
assert.equal(any._guessKind('회원 가입되는 게시판'), 'fullstack');
assert.equal(any._guessKind('사진 이름 일괄 변환 도구 자동화'), 'script');
assert.equal(any._guessKind('우리 가게 소개 페이지'), 'web');
assert.equal(any._slug('../../etc/passwd'), 'etc-passwd');
assert.equal(any._slug('  '), 'new-project');

// 프로젝트 폴더는 저장소 안 임시 폴더 (express를 루트 node_modules에서 찾게)
const root = fs.mkdtempSync(path.join(__dirname, '..', '.tmp-any-'));
const made = [];
let aiText = '', active = false, planArgs = null, planFail = false;
const company = {
  findAgent: (id) => (id === 'chief' ? { id: 'chief', name: '비서실장' } : null),
  ask: async () => ({ text: aiText }),
  listProjects: () => fs.readdirSync(root).map((name) => ({ name })),
  createProject: (name) => { const dir = path.join(root, name); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'README.md'), '# x'); made.push(name); return { name, path: dir }; },
};
const autopilot = { active: () => active, plan: async (o) => { if (planFail) throw new Error('계획 실패'); planArgs = o; return { id: 'run1', tasks: [1, 2, 3] }; } };
any.init({ company, autopilot });

(async () => {
  try {
    // 비서실장이 JSON으로 판단
    aiText = '네! {"kind":"fullstack","name":"cafe-booking","title":"카페 예약","summary":"메뉴와 예약","features":["메뉴 보기","예약 시간 고르기"],"steps":["화면","API","저장"]}';
    let p = await any.understand('동네 카페 예약 사이트 만들어 줘');
    assert.equal(p.kind, 'fullstack'); assert.equal(p.name, 'cafe-booking'); assert(p.byAI); assert.equal(p.features.length, 2);
    // AI 답이 이상하면 낱말로 추측
    aiText = '몰라요';
    p = await any.understand('간단한 점프 게임');
    assert.equal(p.kind, 'game'); assert.equal(p.byAI, false);
    await assert.rejects(any.understand('a'), /조금 더/);
    // AI 미연결(mock)이 질문을 그대로 돌려주면 형식 예시를 쓰지 않고 낱말로 추측
    aiText = '형식: {"kind":"web","name":"영문-소문자-폴더이름","title":"한국어 제목","summary":"한두 문장 설명","features":["핵심 기능 3~6개"],"steps":[]}\n\nCEO 요청: 동네 카페 예약';
    p = await any.understand('동네 카페 예약 사이트');
    assert.equal(p.byAI, false); assert.equal(p.kind, 'fullstack'); assert.notEqual(p.title, '한국어 제목');

    // 만들기: fullstack 틀 + 요청서 + 자율 모드
    const plan = { kind: 'fullstack', name: 'cafe-booking', title: '카페 예약', summary: '메뉴와 예약', features: ['메뉴 보기'], steps: [], request: '동네 카페 예약 사이트' };
    let r = await any.build(plan, { budgetUsd: 3, hours: 2 });
    assert.equal(r.project, 'cafe-booking'); assert.equal(r.runId, 'run1'); assert.equal(r.tasks, 3);
    const dir = path.join(root, 'cafe-booking');
    assert(fs.readFileSync(path.join(dir, 'docs', 'REQUEST.md'), 'utf8').includes('동네 카페 예약 사이트'));
    assert(fs.readFileSync(path.join(dir, 'README.md'), 'utf8').includes('웹 서비스'));
    assert.equal(planArgs.project, 'cafe-booking'); assert.equal(planArgs.budgetUsd, 3); assert(planArgs.startNow);
    assert(planArgs.goal.includes('기본 틀이 이미 깔려') && planArgs.goal.includes('메뉴 보기'));
    execFileSync(process.execPath, ['--test'], { cwd: dir, stdio: 'pipe' }); // 틀의 테스트가 실제로 통과

    // 같은 이름이면 -2
    r = await any.build(plan);
    assert.equal(r.project, 'cafe-booking-2');

    // api 틀도 테스트 통과, script 틀 --help, web·game·doc 파일
    r = await any.build({ ...plan, kind: 'api', name: 'stock-api' });
    execFileSync(process.execPath, ['--test'], { cwd: path.join(root, 'stock-api'), stdio: 'pipe' });
    r = await any.build({ ...plan, kind: 'script', name: 'renamer', title: '이름 바꾸기' });
    assert.match(execFileSync(process.execPath, ['index.js', '--help'], { cwd: path.join(root, 'renamer'), encoding: 'utf8' }), /이름 바꾸기/);
    for (const [kind, file] of [['web', 'index.html'], ['game', 'game.js'], ['doc', 'docs/README.md'], ['desktop', 'main.js']]) {
      r = await any.build({ ...plan, kind, name: 'k-' + kind });
      assert(fs.existsSync(path.join(root, 'k-' + kind, file)), kind);
    }
    // 제목에 태그가 있어도 HTML이 깨지지 않음
    r = await any.build({ ...plan, kind: 'web', name: 'xss', title: '<script>alert(1)</script>' });
    assert(!fs.readFileSync(path.join(root, 'xss', 'index.html'), 'utf8').includes('<script>alert'));

    // 자율 작업이 이미 돌고 있으면 틀만 만들고 알려 줌
    active = true;
    r = await any.build({ ...plan, name: 'busy' });
    assert.equal(r.runId, null); assert.match(r.runError, /이미 진행 중/);
    active = false; planFail = true;
    r = await any.build({ ...plan, name: 'failplan' });
    assert.match(r.runError, /계획 실패/); assert(fs.existsSync(path.join(root, 'failplan', 'docs', 'REQUEST.md')));
    await assert.rejects(any.build({ ...plan, kind: 'nope' }), /종류/);
    console.log('ALL OK anything');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch((e) => { console.error(e); process.exit(1); });
