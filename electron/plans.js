// 📋 내 계획: 앞으로 할 일을 순서대로 두고 하나씩 진행한다
//   - 상태: todo(할 일) · doing(진행 중) · done(완료) · hold(보류)
//   - "지금 할 일" = 진행 중인 첫 항목, 없으면 할 일 중 첫 항목
//   - 처음 켜면 CEO와 정한 기본 계획 16개로 시작 (지우거나 고칠 수 있음)
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

let deps = {}; // { dataDir, bus, now? }
const STATUS = ['todo', 'doing', 'done', 'hold'];
const AREAS = ['💰 돈 관리', '📈 투자', '🤖 자동매매', '💻 개발', '💼 취업', '🎮 부수입', '📚 공부', '🏠 생활', '📌 기타'];

const DEFAULT = [
  ['💰 돈 관리', '2월 보증금으로 나갈 돈은 손대지 않고 따로 두기', '지금', '투자 계좌에 넣지 않기. 주가가 떨어졌을 때 꺼내면 손해가 확정돼요'],
  ['💰 돈 관리', '비상금(생활비 3~6개월) 파킹통장에 따로 넣기', '1월', '언제든 꺼낼 수 있는 통장. 투자는 몇 년 안 꺼내도 되는 돈으로만'],
  ['📈 투자', '한 달 투자 금액 정하기', '1월', '처음엔 작게 (예: 월 10~30만 원). 30% 떨어져도 잠이 잘 오는 금액'],
  ['📈 투자', '한국투자증권 계좌 + 중개형 ISA 만들기', '1월', '앱에서 비대면 10~20분. 서민형 조건(소득 기준)에 해당하는지 확인'],
  ['📈 투자', '생산적금융 ISA 출시 여부·청년 소득공제 조건 확인', '1월', '15~34세, 군 복무는 최대 6년 빼 줌. 해외지수 ETF는 못 담음 → 국내 고배당용'],
  ['📈 투자', 'ETF 2개 고르기 (미국배당다우존스 1개 + 국내 고배당 1개)', '2월', '총보수 낮고 순자산 큰 것, 최근 3~5년 총수익률 비교. 커버드콜은 제외'],
  ['📈 투자', '보증금 이체 끝나면 적립식 자동매수 걸기', '2월 말~3월', '월급 다음 날, 예: 60% 미국배당다우존스 / 40% 국내 고배당. 분배금은 다시 사기'],
  ['📈 투자', '6개월 점검: 비율 맞추기, 월급 오르면 금액 늘리기', '8월', '매일 수익률 보지 않기. 1년에 두 번만'],
  ['🤖 자동매매', '한국투자증권 모의투자 신청 + KIS Developers 모의 키 받기', '2월', '키는 채팅에 붙여 넣지 않기. 프로그램 안에만 저장'],
  ['🤖 자동매매', '투자 전용 프로그램 만들기', '원할 때', '깃허브 trading-archive 브랜치에 예전 코드가 보관돼 있어요'],
  ['🤖 자동매매', '모의투자로 몇 달 돌려 보기 (실제 돈 X)', '3~6월', '🧪 백테스트로 규칙 먼저 시험. 실제 돈은 적립식 ETF에만'],
  ['💻 개발', '집 PC에 서버 설치해 보고 노트북에서 연결하기', '1월', '🤝 고객 → 서버 연결 → 🏠 이 PC를 서버로. 오류 나면 화면 보내기'],
  ['💼 취업', 'My AI Company로 포트폴리오 정리 (README·화면·설계 설명)', '1~2월', 'PR 흐름, 자율 실행, 안전장치, 증권사 API 연동이 좋은 이야깃거리'],
  ['💼 취업', '이력서·자기소개서에 개발 경험 + 매장 관리 경험 정리', '2월', '점장 때 스케줄·인력 관리 → 문제 해결·운영 경험으로'],
  ['💼 취업', 'Node.js 백엔드 지원 시작', '3월~', '월급이 오르는 게 가장 큰 수익 (월 50만 원 = 배당 1.2억 원어치)'],
  ['🎮 부수입', '사이드 프로젝트 하나 정하기 (작은 게임 or 가게용 관리 도구)', '2월', '가게 사장님이 진짜 불편한 것을 아는 게 무기. 작게 빨리 만들기'],
];

const file = () => path.join(deps.dataDir, 'plans.json');
const now = () => (deps.now ? deps.now() : Date.now());
let items = null;

function init(d) {
  deps = d;
  try { items = JSON.parse(fs.readFileSync(file(), 'utf8')).items; } catch { items = null; }
  if (!Array.isArray(items)) {
    items = DEFAULT.map(([area, title, when, how]) => ({ id: randomUUID().slice(0, 8), area, title, when, how, status: 'todo', note: '', created: now() }));
    save(false);
  }
}
function save(emit = true) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify({ items }, null, 1));
  if (emit) deps.bus?.emit('plans-changed', {});
}
function find(id) { const it = items.find((x) => x.id === id); if (!it) throw new Error('계획을 찾지 못했어요'); return it; }
const clean = (s, n) => String(s ?? '').trim().slice(0, n);

function current() { return items.find((x) => x.status === 'doing') || items.find((x) => x.status === 'todo') || null; }
function list() {
  const done = items.filter((x) => x.status === 'done').length;
  const cur = current();
  const next = cur ? items.slice(items.indexOf(cur) + 1).find((x) => x.status === 'todo') : null;
  return { items, done, total: items.length, current: cur, next, areas: AREAS };
}

function add({ title, area = '📌 기타', when = '', how = '', afterId } = {}) {
  const t = clean(title, 120);
  if (!t) throw new Error('할 일을 적어 주세요');
  const it = { id: randomUUID().slice(0, 8), area: clean(area, 20) || '📌 기타', title: t, when: clean(when, 30), how: clean(how, 500), status: 'todo', note: '', created: now() };
  const i = afterId ? items.findIndex((x) => x.id === afterId) : -1;
  if (i >= 0) items.splice(i + 1, 0, it); else items.push(it);
  save();
  return list();
}
function edit(id, p = {}) {
  const it = find(id);
  if (p.title !== undefined) { const t = clean(p.title, 120); if (!t) throw new Error('할 일을 적어 주세요'); it.title = t; }
  if (p.area !== undefined) it.area = clean(p.area, 20) || '📌 기타';
  if (p.when !== undefined) it.when = clean(p.when, 30);
  if (p.how !== undefined) it.how = clean(p.how, 500);
  if (p.note !== undefined) it.note = clean(p.note, 2000);
  save();
  return list();
}
function setStatus(id, status) {
  if (!STATUS.includes(status)) throw new Error('상태가 이상해요');
  const it = find(id);
  it.status = status;
  if (status === 'done') it.doneAt = now(); else delete it.doneAt;
  if (status === 'doing') it.startedAt = it.startedAt || now();
  save();
  return list();
}
// ✅ 지금 할 일 끝 → 다음 할 일을 자동으로 "진행 중"으로
function completeCurrent() {
  const cur = current();
  if (!cur) throw new Error('남은 할 일이 없어요');
  cur.status = 'done'; cur.doneAt = now();
  const nxt = items.slice(items.indexOf(cur) + 1).find((x) => x.status === 'todo') || items.find((x) => x.status === 'todo');
  if (nxt) { nxt.status = 'doing'; nxt.startedAt = nxt.startedAt || now(); }
  save();
  return { ...list(), finished: cur.title };
}
function move(id, dir) {
  const i = items.findIndex((x) => x.id === id);
  if (i < 0) throw new Error('계획을 찾지 못했어요');
  const j = i + (dir === 'up' ? -1 : 1);
  if (j < 0 || j >= items.length) return list();
  [items[i], items[j]] = [items[j], items[i]];
  save();
  return list();
}
function remove(id) { find(id); items = items.filter((x) => x.id !== id); save(); return list(); }

// 비서실장이 보는 요약 (제목만, 메모는 안 보냄)
function snapshot() {
  const l = list();
  if (!l.total) return '';
  const doing = items.filter((x) => x.status === 'doing').map((x) => x.title);
  const todo = items.filter((x) => x.status === 'todo').slice(0, 5).map((x) => x.title);
  return `[CEO의 📋 계획 — 완료 ${l.done}/${l.total}]\n- 진행 중: ${doing.join(' / ') || '없음'}\n- 다음 할 일: ${todo.join(' / ') || '없음'}`;
}

module.exports = { init, list, add, edit, setStatus, completeCurrent, move, remove, snapshot, current, STATUS, AREAS, _items: () => items };
