// 🎯 내 계획 테스트: 기본 계획 · 지금 할 일 · 완료하면 다음으로 · 추가·고치기·순서·지우기 · 저장 · 비서실장 요약
const assert = require('assert'), path = require('path'), fs = require('fs'), os = require('os');
const plans = require(path.join(__dirname, '..', 'electron', 'plans'));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plans-'));
const ev = [];
plans.init({ dataDir, bus: { emit: (e) => ev.push(e) } });

let l = plans.list();
assert.equal(l.total, 16, '기본 계획 16개');
assert.equal(l.current.title, '2월 보증금으로 나갈 돈은 손대지 않고 따로 두기');
assert.equal(l.next.title, '비상금(생활비 3~6개월) 파킹통장에 따로 넣기');

// 시작 → 완료하면 다음이 자동으로 진행 중
l = plans.setStatus(l.current.id, 'doing');
assert.equal(l.current.status, 'doing');
l = plans.completeCurrent();
assert.equal(l.finished, '2월 보증금으로 나갈 돈은 손대지 않고 따로 두기');
assert.equal(l.done, 1);
assert.equal(l.current.title, '비상금(생활비 3~6개월) 파킹통장에 따로 넣기');
assert.equal(l.current.status, 'doing');
assert(l.items[0].doneAt);

// 보류하면 건너뛰고 그 다음이 지금 할 일
l = plans.setStatus(l.current.id, 'hold');
assert.equal(l.current.title, '한 달 투자 금액 정하기');

// 추가·고치기·메모·순서·지우기
l = plans.add({ title: 'ISA 서민형 조건 알아보기', area: '📈 투자', when: '1월', afterId: l.current.id });
const added = l.items[l.items.indexOf(l.current) + 1];
assert.equal(added.title, 'ISA 서민형 조건 알아보기');
assert.throws(() => plans.add({ title: '  ' }), /적어/);
l = plans.edit(added.id, { note: '홈택스에서 소득금액증명 확인', when: '1월 둘째 주' });
assert.equal(l.items.find((x) => x.id === added.id).note, '홈택스에서 소득금액증명 확인');
const idx = l.items.findIndex((x) => x.id === added.id);
l = plans.move(added.id, 'up');
assert.equal(l.items.findIndex((x) => x.id === added.id), idx - 1);
l = plans.move(l.items[0].id, 'up');
assert.equal(l.items[0].status, 'done', '맨 위에서 위로는 그대로');
assert.throws(() => plans.setStatus(added.id, 'weird'), /상태/);
l = plans.remove(added.id);
assert.equal(l.total, 16);

// 저장·다시 열기
plans.init({ dataDir, bus: { emit() {} } });
l = plans.list();
assert.equal(l.done, 1); assert.equal(l.items[1].status, 'hold');

// 비서실장 요약: 제목만, 메모는 안 보냄
plans.edit(l.items[2].id, { note: '비밀 메모' });
const snap = plans.snapshot();
assert.match(snap, /완료 1\/16/); assert.match(snap, /다음 할 일: .*한 달 투자 금액 정하기/);
assert(!snap.includes('비밀 메모'));
assert(ev.includes('plans-changed'));
console.log('ALL OK plans');
