// 🧩 규칙 테스트: 검증 · 계산 · 문장 · 백테스트(미래 정보 안 씀) · 말로 만들기 · 자동매매 연결
const assert = require('assert'), path = require('path'), fs = require('fs'), os = require('os');
const R = require(path.join(__dirname, '..', 'electron', 'rules'));
const at = require(path.join(__dirname, '..', 'electron', 'autotrade'));

// 검증
assert.throws(() => R.validate({ buy: { conds: [] } }), /사기 조건/);
assert.throws(() => R.validate({ buy: { conds: [{ left: { k: 'pnl' }, op: '>', right: { k: 'num', v: 3 } }] } }), /팔기 조건에서만/);
assert.throws(() => R.validate({ buy: { conds: [{ left: { k: 'sma', n: 999 }, op: '>', right: { k: 'num', v: 3 } }] } }), /1~250/);
assert.throws(() => R.validate({ buy: { conds: [{ left: { k: 'price' }, op: 'eval', right: { k: 'num', v: 3 } }] } }), /비교/);
for (const p of R.PRESETS) R.validate(p);

// 계산
const c = [10, 11, 12, 11, 10, 9, 8];
assert.equal(R.value({ k: 'sma', n: 3 }, c, 6), 9);
assert.equal(R.value({ k: 'down' }, c, 6), 4);
assert.equal(R.value({ k: 'up' }, c, 2), 2);
assert.equal(R.value({ k: 'high', n: 3 }, c, 6), 11, '직전 3일(오늘 제외) 최고');
assert(Math.abs(R.value({ k: 'chg', n: 2 }, c, 6) - (8 / 10 - 1) * 100) < 1e-9);
assert(Math.abs(R.value({ k: 'pnl' }, c, 6, { avg: 10 }) + 20) < 1e-9);
assert.equal(R.value({ k: 'sma', n: 10 }, c, 6), null, '기간 부족');
assert.equal(R.check({ mode: 'all', conds: [{ left: { k: 'down' }, op: '>=', right: { k: 'num', v: 3 } }] }, c), '연속 하락 일수 ≥ 3');
assert.equal(R.check({ mode: 'all', conds: [{ left: { k: 'down' }, op: '>=', right: { k: 'num', v: 3 } }, { left: { k: 'price' }, op: '>', right: { k: 'num', v: 100 } }] }, c), null, 'all = 모두');
assert(R.check({ mode: 'any', conds: [{ left: { k: 'down' }, op: '>=', right: { k: 'num', v: 3 } }, { left: { k: 'price' }, op: '>', right: { k: 'num', v: 100 } }] }, c), 'any = 하나라도');
assert.match(R.describe(R.PRESETS[0]), /사기: 5일 평균선이 20일 평균선을 위로 돌파 그리고 RSI < 70/);

// 백테스트: 부드러운 사인파 → 추세 추종(골든크로스)은 수익, 역추세(RSI)는 손해 — 규칙마다 결과가 달라야 함
const bars = Array.from({ length: 300 }, (_, i) => ({ d: String(20250000 + i), c: 100 + 20 * Math.sin(i / 8) }));
const bt = R.backtest(R.PRESETS[0], bars, { stopLoss: 0, takeProfit: 0 });
assert(bt.trades >= 4 && bt.ret > 0, '골든크로스가 사인파에서 수익: ' + bt.ret);
assert(R.backtest(R.PRESETS[1], bars, { stopLoss: 0, takeProfit: 0 }).ret < 0, 'RSI 역추세는 부드러운 추세에서 손해');
assert(bt.mdd <= 0 && bt.winRate > 0.5);
const first = bt.list[bt.list.length - 1];
const sigIdx = bars.findIndex((b) => b.d === first.d) - 1;
assert(R.check(R.PRESETS[0].buy, bars.map((b) => b.c), sigIdx), '체결 전날에 신호가 있었음 (미래 정보 안 씀)');
const noFee = R.backtest(R.PRESETS[0], bars, { fee: 0, tax: 0, slip: 0, stopLoss: 0, takeProfit: 0 });
assert(noFee.ret > bt.ret, '수수료·세금이 수익을 줄임');
assert.throws(() => R.backtest(R.PRESETS[0], bars.slice(0, 10)), /부족/);
// 손절이 걸리는지: 계속 하락
const fall = Array.from({ length: 80 }, (_, i) => ({ d: String(i), c: 100 - i * 0.8 }));
const btFall = R.backtest({ buy: { mode: 'all', conds: [{ left: { k: 'down' }, op: '>=', right: { k: 'num', v: 3 } }] }, sell: { mode: 'any', conds: [] } }, fall, { stopLoss: 0.05, takeProfit: 0 });
assert(btFall.list.some((t) => /손절/.test(t.reason)));

// 말로 만들기 파싱
const nl = R.parseNL('네 알겠습니다 {"name":"눌림목","buy":{"mode":"all","conds":[{"left":{"k":"down"},"op":">=","right":{"k":"num","v":3}}]},"sell":{"mode":"any","conds":[{"left":{"k":"pnl"},"op":">=","right":{"k":"num","v":5}}]},"unsupported":"거래량 조건은 못 넣었어요"}');
assert.equal(nl.rule.name, '눌림목'); assert.match(nl.unsupported, /거래량/);
assert.throws(() => R.parseNL('몰라요'), /찾지 못했/);
assert.throws(() => R.parseNL('{"buy":{"conds":[{"left":{"k":"pnl"},"op":">","right":{"k":"num","v":1}}]}}'), /팔기 조건에서만/);
assert(R.NL_PROMPT('3일 연속 떨어지면 사').includes('3일 연속 떨어지면 사'));

// 자동매매 연결: 내 규칙 저장 → 선택 → 그 규칙으로 주문 / 백테스트 / 말로 만들기
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-'));
const store = { mock: { appkey: 'k', appsecret: 's', account: '50123456-01' } };
let t = Date.UTC(2027, 0, 4, 1, 0); // 월 10:00 KST
const hist = Array.from({ length: 300 }, (_, i) => 70000 + 5000 * Math.sin(i / 8));
const reqs = [];
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date(t)).replace(/-/g, '');
const fake = async (url, opt = {}) => {
  const u = new URL(url); reqs.push({ path: u.pathname, tr: opt.headers?.tr_id, q: Object.fromEntries(u.searchParams), body: opt.body ? JSON.parse(opt.body) : null });
  const ok = (j) => ({ ok: true, status: 200, json: async () => ({ rt_cd: '0', ...j }) });
  if (u.pathname === '/oauth2/tokenP') return { ok: true, json: async () => ({ access_token: 'T', expires_in: 86400 }) };
  if (u.pathname.endsWith('/inquire-price')) return ok({ output: { stck_prpr: '60000', prdy_ctrt: '-1' } });
  if (u.pathname.endsWith('/inquire-daily-itemchartprice')) {
    const end = u.searchParams.get('FID_INPUT_DATE_2');
    // 날짜 = 20240101부터 하루씩 (페이지마다 100개, end 이전 것)
    const all = hist.map((c, i) => ({ d: new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10).replace(/-/g, ''), c }));
    const rows = all.filter((r) => r.d <= end).slice(-100).reverse();
    return ok({ output2: rows.map((r) => ({ stck_bsop_date: r.d, stck_clpr: String(Math.round(r.c)) })) });
  }
  // 최신이 먼저 (실제 KIS처럼): 오늘 봉, 그 전 3일 하락(63000←64000←65000), 그 전은 오르는 중
  if (u.pathname.endsWith('/inquire-daily-price')) { const old = [...Array(22)].map((_, i) => 58000 + i * 300).concat([65000, 64000, 63000]); return ok({ output: old.map((c, i) => ({ stck_clpr: String(c), stck_bsop_date: String(20261201 + i) })).concat([{ stck_clpr: '61000', stck_bsop_date: today() }]).reverse() }); }
  if (u.pathname.endsWith('/inquire-balance')) return ok({ output1: [], output2: [{ dnca_tot_amt: '10000000', tot_evlu_amt: '10000000' }] });
  if (u.pathname.endsWith('/order-cash')) return ok({ output: { ODNO: '1' } });
  return { ok: false, status: 404, json: async () => ({}) };
};
let aiText = '';
at.init({ dataDir, fetch: fake, now: () => t, bus: { emit() {} }, decide: async () => aiText,
  secrets: { get: (m) => store[m], set() {}, status: (m) => ({ saved: !!store[m] }) } });

(async () => {
  // 말로 만들기
  aiText = '{"name":"3일 하락 매수","note":"","buy":{"mode":"all","conds":[{"left":{"k":"down"},"op":">=","right":{"k":"num","v":3}}]},"sell":{"mode":"any","conds":[{"left":{"k":"pnl"},"op":">=","right":{"k":"num","v":5}}]},"unsupported":""}';
  const made = await at.ruleFromText('3일 연속 떨어지면 사고 5% 오르면 팔아', 'dev');
  assert.match(made.text, /연속 하락 일수 ≥ 3/);
  const { rule } = at.saveRule(made.rule);
  assert(rule.id && !rule.id.startsWith('preset'));
  assert.equal(at.saveRule({ ...R.PRESETS[0], name: '복사본' }).rule.id.startsWith('preset'), false, '기본 규칙은 복사본으로');

  // 백테스트 (KIS 기간별 시세 3페이지 이상 거슬러 올라감)
  const bt = await at.runBacktest({ ruleId: 'preset-rsi', symbol: { market: 'KR', code: '005930', name: '삼성전자' }, days: 250 });
  assert(bt.days >= 240, '250일치 확보: ' + bt.days);
  assert(reqs.filter((r) => r.path.endsWith('/inquire-daily-itemchartprice')).length >= 3, '여러 페이지');
  assert.equal(reqs.find((r) => r.path.endsWith('/inquire-daily-itemchartprice')).tr, 'FHKST03010100');
  assert(bt.trades > 0 && typeof bt.ret === 'number' && bt.curve.length > 10);
  assert(!reqs.some((r) => r.path.endsWith('/order-cash')), '백테스트는 주문 안 함');

  // 선택한 내 규칙으로 실제 판단: 일봉이 마지막에 3일 연속 하락하도록
  at.selectRule(rule.id);
  at.setConfig({ symbols: [{ market: 'KR', code: '005930', name: '삼성전자' }] });
  await at.start({ mode: 'mock' });
  const o = reqs.filter((r) => r.path.endsWith('/order-cash'));
  assert.equal(o.length, 1, '내 규칙으로 매수'); assert.equal(o[0].tr, 'VTTC0012U');
  const s = at.summary();
  assert.match(s.orders[0].reason, /3일 하락 매수: 연속 하락 일수 ≥ 3/);
  assert(s.rules.length === R.PRESETS.length + 2 && s.rules.every((r) => r.text));
  assert.throws(() => at.deleteRule(rule.id), /멈춘 뒤/);
  at.stop();
  at.deleteRule(rule.id);
  assert.equal(at.summary().ruleId, 'preset-golden');
  console.log('ALL OK rules');
})().catch((e) => { console.error(e); process.exit(1); });
