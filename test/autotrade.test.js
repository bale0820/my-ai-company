// 📊 주식 자동매매 테스트: 가짜 한국투자증권 서버로 토큰·tr_id·주문 바디·장 시간·한도·손절·하루 손실·실전 확인·비밀 노출 검사
const assert = require('assert'), path = require('path'), fs = require('fs'), os = require('os');
const kis = require(path.join(__dirname, '..', 'electron', 'kis'));
const at = require(path.join(__dirname, '..', 'electron', 'autotrade'));

assert.deepEqual(kis.splitAccount('12345678-01'), { CANO: '12345678', ACNT_PRDT_CD: '01' });
assert.throws(() => kis.splitAccount('1234-01'), /12345678-01/);

// 가짜 KIS
const reqs = [];
let tokenCalls = 0;
let closes = { '005930': [], AAPL: [] };
let price = { '005930': 70000, AAPL: 200 };
let bal = { cash: 10000000, total: 10000000, pos: [] };
let rejectNext = false;
const fake = async (url, opt = {}) => {
  const u = new URL(url);
  const h = opt.headers || {};
  const body = opt.body ? JSON.parse(opt.body) : null;
  reqs.push({ path: u.pathname, tr: h.tr_id, q: Object.fromEntries(u.searchParams), body, host: u.host, auth: h.authorization });
  const ok = (j) => ({ ok: true, status: 200, json: async () => ({ rt_cd: '0', msg1: '정상처리', ...j }) });
  if (u.pathname === '/oauth2/tokenP') { tokenCalls++; return { ok: true, status: 200, json: async () => ({ access_token: 'TKN' + tokenCalls, expires_in: 86400 }) }; }
  if (u.pathname.endsWith('/inquire-price')) return ok({ output: { stck_prpr: String(price['005930']), prdy_ctrt: '1.5', hts_kor_isnm: '삼성전자' } });
  if (u.pathname.endsWith('/quotations/price')) return ok({ output: { last: String(price.AAPL), rate: '0.5' } });
  // 마지막 값은 '오늘' 봉 (날짜를 오늘로) — 엔진이 빼고 현재가로 대신해야 함
  const days = (arr, tz) => { const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(t)).replace(/-/g, ''); return arr.map((c, i) => ({ c, d: i === arr.length - 1 ? today : String(20260000 + i) })).reverse(); };
  if (u.pathname.endsWith('/inquire-daily-price')) return ok({ output: days(closes['005930'], 'Asia/Seoul').map((x) => ({ stck_clpr: String(x.c), stck_bsop_date: x.d })) });
  if (u.pathname.endsWith('/dailyprice')) return ok({ output2: days(closes.AAPL, 'America/New_York').map((x) => ({ clos: String(x.c), xymd: x.d })) });
  if (u.pathname === '/uapi/domestic-stock/v1/trading/inquire-balance') return ok({ output1: bal.pos.filter((p) => p.m === 'KR').map((p) => ({ pdno: p.code, prdt_name: p.code, hldg_qty: String(p.qty), pchs_avg_pric: String(p.avg), prpr: String(price[p.code]) })), output2: [{ dnca_tot_amt: String(bal.cash), tot_evlu_amt: String(bal.total) }] });
  if (u.pathname === '/uapi/overseas-stock/v1/trading/inquire-balance') return ok({ output1: bal.pos.filter((p) => p.m === 'US').map((p) => ({ ovrs_pdno: p.code, ovrs_cblc_qty: String(p.qty), pchs_avg_pric: String(p.avg), now_pric2: String(price[p.code]), ovrs_excg_cd: 'NASD' })) });
  if (u.pathname.endsWith('/order-cash') || u.pathname.endsWith('/trading/order')) {
    if (rejectNext) { rejectNext = false; return { ok: true, status: 200, json: async () => ({ rt_cd: '1', msg_cd: 'APBK0013', msg1: '주문가능금액을 초과했습니다' }) }; }
    return ok({ output: { ODNO: 'A' + reqs.length } });
  }
  return { ok: false, status: 404, json: async () => ({}) };
};

// 시간: 2027-01-04(월) 10:00 KST = 01:00 UTC (국내 장중, 미국 장 마감)
let t = Date.UTC(2027, 0, 4, 1, 0);
const store = {};
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-'));
const notices = [];
let aiAnswer = '';
at.init({
  dataDir, fetch: fake, now: () => t, bus: { emit: (e, d) => e === 'autotrade-notice' && notices.push(d.text) },
  secrets: { get: (m) => store[m] || null, set: (m, v) => { if (v) store[m] = v; else delete store[m]; }, status: (m) => ({ saved: !!store[m], account: store[m] ? store[m].account.replace(/^(\d{4})\d{4}/, '$1****') : '' }) },
  decide: async () => aiAnswer,
});

(async () => {
  assert.equal(at._marketOpen('KR', t), true); assert.equal(at._marketOpen('US', t), false);
  assert.equal(at._marketOpen('KR', Date.UTC(2027, 0, 2, 1, 0)), false, '토요일');
  assert.equal(at._marketOpen('US', Date.UTC(2027, 0, 4, 15, 0)), true, '뉴욕 10:00');
  assert.equal(at._marketOpen('KR', Date.UTC(2027, 0, 4, 6, 25)), false, '15:25는 동시호가라 안 함');

  await assert.rejects(at.start({ mode: 'mock' }), /비밀 정보/);
  at.saveSecrets('mock', { appkey: 'PSmockKEY', appsecret: 'mockSECRET', account: '50123456-01' });
  at.saveSecrets('real', { appkey: 'PSrealKEY', appsecret: 'realSECRET', account: '60123456-01' });
  await assert.rejects(at.start({ mode: 'real' }), /실전 시작/);
  await assert.rejects(at.start({ mode: 'real', confirm: '실전' }), /실전 시작/);

  // 골든크로스 만드는 일봉 (오늘 자리는 현재가로 바뀜)
  const down = Array.from({ length: 40 }, (_, i) => 100 - i * 0.5);
  closes['005930'] = [...down, 80.5, 84, 88, 50].map((x) => x * 1000);
  price['005930'] = 92000;
  at.setConfig({ symbols: [{ market: 'KR', code: '005930', name: '삼성전자' }, { market: 'US', code: 'AAPL', excd: 'NAS' }], maxOrderKRW: 500000 });
  let s = await at.start({ mode: 'mock' });
  const tok = reqs.filter((r) => r.path === '/oauth2/tokenP');
  assert.equal(tok.length, 1); assert.equal(tok[0].host, 'openapivts.koreainvestment.com:29443', '모의 도메인');
  const ord = reqs.find((r) => r.path.endsWith('/order-cash'));
  assert(ord, '골든크로스 매수 주문');
  assert.equal(ord.tr, 'VTTC0012U', '모의 국내 매수 tr_id');
  assert.deepEqual([ord.body.CANO, ord.body.ACNT_PRDT_CD, ord.body.PDNO, ord.body.ORD_DVSN, ord.body.ORD_UNPR, ord.body.EXCG_ID_DVSN_CD], ['50123456', '01', '005930', '01', '0', 'KRX']);
  assert.equal(ord.body.ORD_QTY, String(Math.floor(500000 / 92000)), '한 번 주문 한도 50만원 → 5주');
  assert(!reqs.some((r) => r.path.includes('overseas-price')), '미국 장 닫힘 → 미국 시세 안 부름');
  assert.equal(reqs.find((r) => r.path.endsWith('/inquire-balance')).tr, 'VTTC8434R');
  assert.equal(s.orders[0].ok, true);

  // 같은 종목 30분 재주문 금지 + 토큰 재사용
  bal.pos = [];
  t += 6 * 60000;
  await at.runOnce();
  assert.equal(reqs.filter((r) => r.path.endsWith('/order-cash')).length, 1, '쿨다운');
  assert.equal(tokenCalls, 1, '토큰 다시 안 받음');

  // 손절: 보유 평단 100,000 → 현재 92,000 (-8%) → 전량 매도 (쿨다운 무시)
  bal.pos = [{ m: 'KR', code: '005930', qty: 5, avg: 100000 }];
  t += 6 * 60000;
  await at.runOnce();
  const sell = reqs.filter((r) => r.path.endsWith('/order-cash')).pop();
  assert.equal(sell.tr, 'VTTC0011U'); assert.equal(sell.body.ORD_QTY, '5'); assert.equal(sell.body.SLL_TYPE, '01');
  assert.match(at.summary().orders[0].reason, /손절/);

  // 미국 장중: 지정가(현재가 +0.5%) · NASD · 모의 미국 매수 tr_id
  t = Date.UTC(2027, 0, 4, 15, 0);
  bal.pos = [];
  closes.AAPL = [...down, 80.5, 84, 88, 50].map((x) => x * 2.5);
  price.AAPL = 230;
  await at.runOnce();
  const us = reqs.find((r) => r.path === '/uapi/overseas-stock/v1/trading/order');
  assert(us, '미국 매수');
  assert.equal(us.tr, 'VTTT1002U'); assert.equal(us.body.OVRS_EXCG_CD, 'NASD'); assert.equal(us.body.OVRS_ORD_UNPR, (230 * 1.005).toFixed(2)); assert.equal(us.body.ORD_DVSN, '00');
  assert.equal(us.body.ORD_QTY, String(Math.floor(300 / (230 * 1.005))));
  assert.equal(reqs.find((r) => r.path.endsWith('/quotations/price')).q.EXCD, 'NAS');

  // 미국 모의 매도는 VTTT1001U (실전 1006U와 다름)
  bal.pos = [{ m: 'US', code: 'AAPL', qty: 1, avg: 300 }];
  t += 6 * 60000;
  await at.runOnce();
  assert.equal(reqs.filter((r) => r.path === '/uapi/overseas-stock/v1/trading/order').pop().tr, 'VTTT1001U');

  // 주문 거부 → 기록만 남기고 계속
  t = Date.UTC(2027, 0, 6, 1, 0); // 다음 날 (한국 날짜 기준)
  bal.pos = []; at._state().lastOrderAt = {};
  rejectNext = true;
  await at.runOnce();
  s = at.summary();
  assert.equal(s.orders[0].ok, false); assert.match(s.orders[0].msg, /주문가능금액/);
  assert.equal(s.day.orders, 0, '실패는 하루 주문 수에 안 셈');

  // 하루 손실 한도: 시작 1천만 → 960만 (-4%) → 정지
  bal.total = 9600000;
  t += 6 * 60000;
  const before = reqs.length;
  s = await at.runOnce();
  assert(s.halted && /하루 손실/.test(s.halted.reason));
  assert(!reqs.slice(before).some((r) => r.path.includes('order')), '정지되면 주문 안 함');
  bal.total = 10000000;

  // 🧠 AI: 없는 종목·이미 보유 매수 거름, 수량은 프로그램이 정함
  at.clearHalt();
  at.setConfig({ strategy: 'ai', agentId: 'dev' });
  at._state().lastOrderAt = {};
  closes['005930'] = Array(45).fill(90000);
  price['005930'] = 90000;
  aiAnswer = '{"orders":[{"symbol":"KR:005930","side":"buy","reason":"박스권 하단"},{"symbol":"KR:999999","side":"buy","reason":"x"}],"comment":"분할 매수"}';
  t += 6 * 60000;
  const n0 = reqs.filter((r) => r.path.endsWith('/order-cash')).length;
  s = await at.runOnce();
  const aiOrd = reqs.filter((r) => r.path.endsWith('/order-cash'));
  assert.equal(aiOrd.length, n0 + 1); assert.equal(aiOrd.pop().body.ORD_QTY, String(Math.floor(500000 / 90000)));
  assert.equal(s.aiComment.text, '분할 매수');

  // 장 닫힘 → 아무것도 안 함
  t = Date.UTC(2027, 0, 6, 8, 0); // 17:00 KST
  const n1 = reqs.length;
  await at.runOnce();
  assert.equal(reqs.length, n1, '장 시간 밖에는 호출 없음');

  // 실전: 도메인·tr_id·계좌 바뀜, 재시작하면 자동으로 이어가지 않음
  at.stop();
  at.setConfig({ strategy: 'rule' });
  t = Date.UTC(2027, 0, 7, 1, 0);
  closes['005930'] = [...down, 80.5, 84, 88, 50].map((x) => x * 1000);
  price['005930'] = 92000;
  await at.start({ mode: 'real', confirm: '실전 시작' });
  const real = reqs.filter((r) => r.path.endsWith('/order-cash')).pop();
  assert.equal(real.tr, 'TTTC0012U'); assert.equal(real.body.CANO, '60123456');
  assert(reqs.some((r) => r.host === 'openapi.koreainvestment.com:9443'), '실전 도메인');
  at.init({ dataDir, fetch: fake, now: () => t, bus: { emit() {} }, secrets: { get: (m) => store[m], set() {}, status: (m) => ({ saved: !!store[m] }) } });
  assert.equal(at.summary().running, false, '실전은 재시작 시 멈춤');

  // 비밀 정보는 요약·저장 파일에 없음
  const dump = JSON.stringify(at.summary()) + fs.readFileSync(path.join(dataDir, 'autotrade.json'), 'utf8');
  for (const secret of ['PSmockKEY', 'mockSECRET', 'PSrealKEY', 'realSECRET', 'TKN']) assert(!dump.includes(secret), '노출: ' + secret);
  assert(!dump.includes('60123456'), '계좌번호 전체 노출 안 됨');
  console.log('ALL OK autotrade');
})().catch((e) => { console.error(e); process.exit(1); });
