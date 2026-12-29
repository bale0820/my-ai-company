// 🧑‍🏫 자동 학습 테스트: 🔒 비밀 제외 · 계산 정답 · 선생님 정답 자동 검사 · 확인 대기열 · 시험 세트 · 학습(가짜 스크립트) → 불러오기 → 시험 → 교체
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const E = path.join(__dirname, '..', 'electron'), F = path.join(__dirname, 'fixtures');
const root = path.join(os.tmpdir(), 'myco-tr-test'); fs.rmSync(root, { recursive: true, force: true }); fs.mkdirSync(root, { recursive: true });
const { EventEmitter } = require('events'); const bus = new EventEmitter();
let settings = { localModel: 'base-8b', teacherModel: 'teacher-30b' };
const models = ['base-8b'];
const seenTags = new Set();
const localAI = {
  defaultModel: () => settings.localModel,
  importModel: async (f, label) => { assert(fs.readFileSync(f).subarray(0, 4).toString() === 'GGUF'); const id = 'my-' + label; models.push(id); return id; },
  embed: async () => null,
  chat: async ({ tag, messages }) => {
    seenTags.add(tag);
    const m = messages[messages.length - 1].content;
    if (m.includes('질문-정답')) {
      // 하나는 자료에 근거, 하나는 지어낸 숫자, 하나는 애매
      return { text: JSON.stringify([
        { q: '강남점 담당자는 누구야?', a: '강남점 담당자는 김민수예요' },
        { q: '홍대점 하루 최대 매출은?', a: '9,999,999원이에요' },
        { q: '이 표는 무엇을 기록해?', a: '강남점과 홍대점의 판매 기록이에요' },
      ]) };
    }
    // 시험: 새 모델은 정답을 잘 맞히고, 옛 모델은 못 맞힘
    const item = st().items.find((x) => x.q === m);
    if (tag && tag.startsWith('my-') && item) return { text: '정답: ' + item.a };
    return { text: '잘 모르겠어요' };
  },
};
const ds = require(path.join(E, 'datastore'));
ds.init({ companyDir: root, bus, localAI });
const tr = require(path.join(E, 'trainer'));
const st = () => tr._state();
(async () => {
  const r = await ds.addFiles([path.join(F, 'sales.csv'), path.join(F, 'meeting.docx')]);
  const [sales, meeting] = r.added;
  assert(sales.secret === true, '기본은 🔒 비밀');
  tr.init({ companyDir: root, datastore: ds, localAI, bus, getSettings: () => settings, saveSettings: (p) => Object.assign(settings, p), scriptOverride: path.join(root, 'fake-train.sh') });
  await assert.rejects(tr.generate({}), /비밀/);
  // 자동 검사 단위 테스트
  const src = '날짜=2026-12-01; 지점=강남점; 담당자=김민수; 금액=15,000';
  assert.equal(tr.check('강남점 담당자?', '김민수예요', src).reasons.length, 0);
  assert(tr.check('금액?', '99,999원', src).score <= 0.4);
  assert(tr.grade('합계는 3150000이에요', '3,150,000원입니다') && !tr.grade('합계는 3150000', '모름'));
  // 🔒 끄고 정답 만들기 (meeting은 비밀 유지)
  ds.setSecret(sales.id, false);
  const g = await tr.generate({});
  assert(seenTags.has('teacher-30b'), '선생님 모델 사용');
  assert(g.calc >= 8 && g.pending >= 1 && g.approved >= 1 && g.rejected >= 1, JSON.stringify(g));
  assert(st().items.every((x) => x.datasetId !== meeting.id), '비밀 데이터는 안 씀');
  const fake = st().items.find((x) => x.a.includes('9,999,999'));
  assert.equal(fake.status, 'rejected', '지어낸 숫자 버림');
  const pend = tr.list({ status: 'pending' });
  assert(pend.length >= 1 && pend[0].chunk, '애매한 것 확인 대기열 + 근거 보여줌');
  tr.update(pend[0].id, { a: '지점별 판매 실적을 기록해요', status: 'approved' });
  // 정답 직접 추가 (시험 세트가 생기도록 충분히)
  for (let i = 0; i < 70; i++) tr.add({ q: `사내 규정 ${i}번은?`, a: `규정 ${i}번은 출근 ${i % 10 + 1}분 전 도착이에요` });
  const c = tr.counts();
  assert(c.test >= 5 && c.train >= 30, JSON.stringify(c));
  const ex = tr.exportFiles();
  const lines = fs.readFileSync(path.join(ex.dir, 'train.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(lines.length, c.train); assert(lines.every((l) => l.messages[2].role === 'assistant'));
  assert(fs.existsSync(path.join(ex.dir, 'train-lora.sh')) && fs.readFileSync(path.join(ex.dir, 'train_lora.py'), 'utf8').includes('save_pretrained_gguf'));
  assert.equal(tr.wslPath('C:\\Users\\a\\MyAICompany\\x.sh'), '/mnt/c/Users/a/MyAICompany/x.sh');
  console.log('generate/review/export ok:', JSON.stringify(c));
  // 가짜 학습 스크립트: 진행 줄 → GGUF 파일 → DONE
  fs.writeFileSync(path.join(root, 'fake-train.sh'), `#!/usr/bin/env bash\necho "[myco] 베이스 모델: $MYCO_BASE"\necho " 5/10 [00:01<00:01]"\nmkdir -p out/gguf && printf 'GGUFxxxx' > out/gguf/m.Q4_K_M.gguf\necho "[myco] DONE out/gguf/m.Q4_K_M.gguf"\n`, { mode: 0o755 });
  const run = await tr.train({ base: '4b' });
  assert.equal(run.status, 'done', run.error + '\n' + run.log);
  assert(run.log.includes('Qwen3-4B'), 'MYCO_BASE 전달');
  assert(run.adopted && run.after.score > run.before.score, JSON.stringify(run));
  assert.equal(settings.localModel, run.model, '점수가 오르면 교체');
  // 더 나쁜 모델은 교체 안 함
  const before = settings.localModel;
  const worse = path.join(root, 'worse.gguf'); fs.writeFileSync(worse, 'GGUFbad');
  localAI.chat = async ({ messages }) => ({ text: messages[0]?.content?.includes('질문-정답') ? '[]' : '모름' });
  const cmp = await tr.importAndCompare(worse, 'worse');
  assert(!cmp.adopted && settings.localModel === before, '점수가 내리면 그대로');
  console.log('train → import → exam → swap ok:', run.before.score, '→', run.after.score, '| worse:', cmp.after.score);
  // 실패 안내
  fs.writeFileSync(path.join(root, 'fake-train.sh'), '#!/usr/bin/env bash\necho "torch.cuda.OutOfMemoryError: CUDA out of memory"\nexit 1\n', { mode: 0o755 });
  const bad = await tr.train({});
  assert(bad.status === 'failed' && /4B/.test(bad.error), bad.error);
  console.log('ALL OK');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
