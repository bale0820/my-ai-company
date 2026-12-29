// 🗄️ 사내 데이터 + 🔒 비밀 자료로 만들기 테스트 (정형·반정형·비정형 읽기, 검색, 학습 데이터, 가짜 명세서, 비밀 검사, 진짜 데이터 실행)
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const E = path.join(__dirname, '..', 'electron'), F = path.join(__dirname, 'fixtures');
const root = path.join(os.tmpdir(), 'myco-ds-test'); fs.rmSync(root, { recursive: true, force: true }); fs.mkdirSync(root, { recursive: true });
const { EventEmitter } = require('events'); const bus = new EventEmitter();
const calls = [];
const localAI = {
  chat: async ({ messages }) => {
    const m = messages[messages.length - 1].content;
    calls.push(m.slice(0, 60));
    if (m.includes('질문-답')) return { text: '[{"q":"강남점 담당자는?","a":"김민수"}]' };
    if (m.includes('구조를')) return { text: '회의록 문서. 항목: 참석자 목록, 결정 사항. 김민수가 참석.' }; // 사내 AI가 실수로 이름을 넣은 경우
    return { text: '답: 자료 기준으로 계산했어요' };
  },
  embed: async () => null,
};
const ds = require(path.join(E, 'datastore'));
ds.init({ companyDir: root, bus, localAI });
(async () => {
  const files = ['sales.csv', 'stock.xlsx', 'orders.json', 'cfg.json', 'items.xml', 'app.log', 'memo.txt', 'meeting.docx', 't.pdf'].map((f) => path.join(F, f));
  const r = await ds.addFiles(files);
  assert.deepEqual(r.errors, [], JSON.stringify(r.errors));
  const by = Object.fromEntries(ds.list().map((d) => [d.file, d]));
  assert.equal(by['sales.csv'].kind, 'structured'); assert.equal(by['sales.csv'].profiles[0].rowCount, 20);
  const amt = by['sales.csv'].profiles[0].columns.find((c) => c.name === '금액');
  assert.equal(amt.type, 'number'); assert.equal(amt.sum, 15000 * 210);
  assert.equal(by['stock.xlsx'].profiles[0].name, '재고'); assert.equal(by['stock.xlsx'].profiles[0].columns[1].sum, 52);
  assert.equal(by['orders.json'].kind, 'semi'); assert.equal(by['orders.json'].profiles[0].rowCount, 5);
  assert(by['cfg.json'].keyPaths.includes('server.host'));
  assert.equal(by['items.xml'].profiles[0].rowCount, 2);
  assert.equal(by['app.log'].lines, 5);
  assert.equal(by['memo.txt'].kind, 'unstructured'); assert.equal(by['meeting.docx'].kind, 'unstructured');
  assert(ds.preview(by['t.pdf'].id).samples[0].includes('Quarterly'));
  console.log('parse ok:', ds.list().map((d) => `${d.file}=${d.kindLabel}`).join(' '));
  // 검색·질문 (꺼진 데이터는 안 찾음)
  let hits = await ds.search('강남점 금액');
  assert(hits.some((h) => h.ds.file === 'sales.csv'));
  ds.setEnabled(by['sales.csv'].id, false);
  hits = await ds.search('강남점 금액');
  assert(!hits.some((h) => h.ds.file === 'sales.csv'));
  ds.setEnabled(by['sales.csv'].id, true);
  const a = await ds.ask('강남점 매출 합계?');
  assert(a.sources.length && a.text);
  // 학습 데이터
  await assert.rejects(ds.buildTraining([by['sales.csv'].id], { maxChunks: 4 }), /비밀/, '🔒 비밀(기본)은 학습 불가');
  ds.setSecret(by['sales.csv'].id, false); ds.setSecret(by['memo.txt'].id, false);
  const t = await ds.buildTraining([by['sales.csv'].id, by['memo.txt'].id], { maxChunks: 4 });
  const lines = fs.readFileSync(t.file, 'utf8').trim().split('\n').map(JSON.parse);
  assert(lines.length >= 10 && lines.every((l) => l.messages.length === 3));
  assert(lines.some((l) => l.messages[2].content.includes(String(15000 * 210))));
  console.log('training ok:', t.pairs, 'pairs');
  // 🔒 비밀 자료로 만들기
  const company = (() => {
    const projects = path.join(root, 'projects'); fs.mkdirSync(projects, { recursive: true });
    const work = [];
    return {
      work: async (...a) => { work.push(a); }, _work: work,
      findProject: (n) => { const p = path.join(projects, n); if (!fs.existsSync(p)) throw new Error('없음'); return { name: n, path: p }; },
      createProject: (n) => { const p = path.join(projects, n); fs.mkdirSync(p, { recursive: true }); return { name: n, path: p }; },
      versions: { snapshot: async () => null },
    };
  })();
  const ss = require(path.join(E, 'secretspec'));
  ss.init({ companyDir: root, datastore: ds, company, localAI, buildEnv: (x) => ({ ...process.env, ...x }), nodePath: () => process.execPath, pythonExe: () => null, bus });
  const ids = [by['sales.csv'].id, by['meeting.docx'].id];
  const spec = await ss.makeSpec({ goal: '강남점 김민수 매니저용 주간 매출 보고서를 PDF로 (연락처 010-9999-8888)', datasetIds: ids });
  assert(!spec.spec.includes('김민수') && !spec.spec.includes('강남점') && !spec.spec.includes('010-9999-8888'), spec.spec);
  assert(spec.samples[0].content.startsWith('날짜,지점,담당자,수량,금액'));
  assert(!/강남점|홍대점|김민수|이영희/.test(spec.samples[0].content), spec.samples[0].content);
  assert.equal(spec.leaks.length, 0, JSON.stringify(spec.leaks));
  const docOnly = await ss.makeSpec({ goal: '회의록 요약 도구', datasetIds: [by['meeting.docx'].id] });
  assert(!docOnly.spec.includes('김민수'), docOnly.spec);
  const hidden = await ss.makeSpec({ goal: '보고서', datasetIds: [by['sales.csv'].id], hideColumns: true });
  assert(hidden.samples[0].content.startsWith('열1,열2') && !hidden.spec.includes('담당자'));
  // 사람이 고치다 진짜 값을 넣으면 막힘
  const bad = spec.spec + '\n참고: 홍대점 이영희';
  let b = await ss.build({ projectName: '매출보고서', spec: bad, samples: spec.samples, datasetIds: ids, agentId: 'dev' });
  assert.equal(b.code, 'LEAKS'); assert(b.leaks.some((l) => l.value === '홍대점'));
  b = await ss.build({ projectName: '강남점 보고서', spec: spec.spec, samples: spec.samples, datasetIds: ids, agentId: 'dev' });
  assert.equal(b.code, 'LEAKS', 'project name leak blocked');
  b = await ss.build({ projectName: '매출보고서', spec: spec.spec, samples: spec.samples, datasetIds: ids, agentId: 'dev' });
  assert(b.ok, JSON.stringify(b)); assert.equal(company._work.length, 1);
  const P = path.join(root, 'projects', '매출보고서');
  assert(fs.existsSync(path.join(P, 'docs/SPEC.md')) && fs.existsSync(path.join(P, 'samples/자료1.csv')));
  // 직원이 만든 프로그램 (흉내) → 진짜 데이터로 실행
  fs.mkdirSync(path.join(P, 'src'), { recursive: true });
  fs.writeFileSync(path.join(P, 'src/main.js'), "const fs=require('fs'),path=require('path');const [inp,out]=process.argv.slice(2);const rows=fs.readFileSync(inp,'utf8').trim().split('\\n').length-1;fs.writeFileSync(path.join(out,'report.txt'),'rows='+rows);console.log('done',rows)");
  fs.writeFileSync(path.join(P, 'myco-run.json'), JSON.stringify({ cmd: 'node', args: ['src/main.js', '{input}', '{output}'] }));
  const run = await ss.runReal({ projectName: '매출보고서', datasetId: by['sales.csv'].id, buildId: b.build.id });
  assert.equal(run.code, 0, run.log); assert.equal(fs.readFileSync(path.join(run.outDir, 'report.txt'), 'utf8'), 'rows=20');
  const me = ss.maskedError('Error at row: 2026-12-01,강남점,김민수 in ' + ds.filePathOf(by['sales.csv'].id), ids);
  assert(!me.text.includes('김민수') && me.text.includes('<입력파일>'), me.text);
  console.log('secret build ok: spec masked, leaks blocked, real run rows=20');
  // 🛡️ 프로젝트에 사내 데이터가 섞이면 잡기 (☁️ 올리기·🔀 PR 검사용)
  ds.setSecret(by['sales.csv'].id, true); ds.setSecret(by['memo.txt'].id, true);
  fs.copyFileSync(path.join(F, 'stock.xlsx'), path.join(P, 'copy.xlsx'));
  fs.writeFileSync(path.join(P, 'leak.csv'), '지점,담당\n강남점,김민수\n홍대점,이영희\n');
  fs.writeFileSync(path.join(P, 'note.md'), '# 메모\n2027년 3월 강남점에서 딸기 라떼를 먼저 출시한다.\n');
  fs.writeFileSync(path.join(P, 'ok.js'), "const branches = ['A', 'B']; // 날짜 2026-12-01");
  const g = ds.guardFiles(P, ['copy.xlsx', 'leak.csv', 'note.md', 'ok.js', 'samples/자료1.csv', 'docs/SPEC.md', 'src/main.js']);
  const gf = Object.fromEntries(g.map((h) => [h.file, h.why]));
  assert(/원본/.test(gf['copy.xlsx']) && /실제 값/.test(gf['leak.csv']) && /문장/.test(gf['note.md']), JSON.stringify(g));
  assert(!gf['ok.js'] && !gf['samples/자료1.csv'] && !gf['docs/SPEC.md'] && !gf['src/main.js'], '가짜 샘플·명세서는 통과: ' + JSON.stringify(g));
  ds.setSecret(by['memo.txt'].id, false);
  assert(!ds.guardFiles(P, ['note.md']).length, '학습용(🔒 끔) 문서 문장은 막지 않음');
  console.log('guard ok:', g.length, 'blocked');
  // 🩺 회사 폴더가 OneDrive 안이면 경고
  const dg = require(path.join(E, 'diagnose')); const cb = dg.CHECKS.find((x) => x.id === 'cloudbackup');
  const od = path.join(root, 'OneDrive'); process.env.OneDrive = od;
  dg.init({ companyDir: path.join(od, 'Documents', 'MyAICompany') }); assert.equal((await cb.run()).status, 'warn');
  dg.init({ companyDir: root }); assert.equal((await cb.run()).status, 'ok'); delete process.env.OneDrive;
  console.log('onedrive check ok');
  console.log('ALL OK');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
