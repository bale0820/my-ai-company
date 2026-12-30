// 📈 모의투자 테스트: 가짜 시세로 매수·매도·수수료·손절·비중 한도·규칙 전략·AI 전략 확인
const assert = require('assert'), path = require('path'), fs = require('fs'), os = require('os');
const pt = require(path.join(__dirname, '..', 'electron', 'papertrade'));

assert.equal(pt._sma([1, 2, 3, 4], 2), 3.5);
assert.equal(pt._rsi([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]), 100);
assert(Math.abs(pt._rsi([10, 11, 10, 11, 10, 11, 10, 11, 10, 11, 10, 11, 10, 11, 10, 11]) - 50) < 1);

let price = { 'KRW-BTC': 100000000, 'KRW-ETH': 5000000 };
let series = { 'KRW-BTC': [], 'KRW-ETH': [] };
const fakeFetch = async (url) => {
  const ok = (j) => ({ ok: true, json: async () => j });
  if (url.includes('/ticker')) return ok(Object.keys(price).map((m) => ({ market: m, trade_price: price[m], signed_change_rate: 0.01, acc_trade_price_24h: 1e9 })));
  const m = /market=([A-Z-]+)/.exec(url)[1];
  return ok(series[m].slice().reverse().map((p) => ({ trade_price: p }))); // 업비트처럼 최신이 먼저
};
let t = 1_000_000;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-'));
let aiAnswer = '';
const asked = [];
pt.init({ dataDir, fetch: fakeFetch, now: () => t, decide: async (dept, prompt) => { asked.push(prompt); return aiAnswer; } });
pt.setSettings({ markets: ['KRW-BTC', 'KRW-ETH'], capital: 10000000, maxWeight: 0.3, stopLoss: 0.1 });
const st = pt._state();

(async () => {
  // 직접 주문: 수수료·미끄러짐
  pt.addAccount('dev', { name: '개발팀', strategy: 'rule' });
  const acc = st.accounts.dev;
  const b = pt._order(acc, 'KRW-BTC', 'buy', 1000000, 100000000, '테스트', 'me');
  assert.equal(acc.cash, 9000000);
  assert(Math.abs(b.qty - (1000000 * 0.9995) / (100000000 * 1.001)) < 1e-12);
  const s = pt._order(acc, 'KRW-BTC', 'sell', Infinity, 100000000, '테스트', 'me');
  assert(s.pnl < 0 && s.pnl > -4000, '같은 값에 사고팔면 수수료·미끄러짐만큼 손해: ' + s.pnl);
  assert.equal(Object.keys(acc.positions).length, 0);
  assert.equal(pt._order(acc, 'KRW-BTC', 'buy', 3000, 1e8, 'x', 'me'), null, '최소 주문 5천원');
  pt.resetAccount('dev');

  // 📏 규칙: 하락 뒤 반등 → 골든크로스에 매수 (비중 30% 한도)
  const down = Array.from({ length: 40 }, (_, i) => 100 - i * 0.5);
  series['KRW-BTC'] = [...down, 80.5, 84, 88, 92].map((x) => x * 1e6);
  series['KRW-ETH'] = Array(45).fill(5e6);
  price['KRW-BTC'] = 92e6;
  await pt.tick();
  let a = st.accounts.dev;
  const pos = a.positions['KRW-BTC'];
  assert(pos, '골든크로스 매수');
  assert(Math.abs(pos.qty * 92e6 - 3e6) < 3e6 * 0.01, '비중 30% 한도: ' + pos.qty * 92e6);
  assert.match(a.trades[0].reason, /골든크로스/);

  // 손절: 평단 대비 -10% 아래 → 전량 매도
  series['KRW-BTC'] = Array(45).fill(80e6);
  price['KRW-BTC'] = 82e6;
  t += 60000;
  await pt.tick();
  a = st.accounts.dev;
  assert(!a.positions['KRW-BTC'], '손절');
  assert.match(a.trades[a.trades.length - 1].reason, /손절/);
  let sum = pt.summary();
  assert(sum.accounts[0].pnl < 0 && sum.accounts[0].winRate === 0);

  // 🧠 AI: N분마다만 묻고, 잘못된 종목·초과 비중은 걸러냄
  pt.addAccount('qa', { name: 'QA팀', strategy: 'ai' });
  aiAnswer = '생각해 보면... {"orders":[{"market":"KRW-ETH","side":"buy","krw":9000000,"reason":"횡보 하단"},{"market":"KRW-FAKE","side":"buy","krw":1000,"reason":"x"}],"comment":"ETH 분할 매수"}';
  t += 60000;
  await pt.tick();
  const q = st.accounts.qa;
  assert.equal(asked.length, 1); assert(asked[0].includes('가상 계좌') && asked[0].includes('KRW-ETH'));
  assert(q.positions['KRW-ETH'] && !q.positions['KRW-FAKE']);
  assert(Math.abs(q.positions['KRW-ETH'].qty * 5e6 - 3e6) < 3e4, '9백만 요청해도 30%까지만');
  assert.equal(q.lastComment.text, 'ETH 분할 매수');
  t += 60000;
  await pt.tick();
  assert.equal(asked.length, 1, '30분 안에는 다시 안 물음 (토큰 절약)');
  t += 31 * 60000;
  aiAnswer = '{"orders":[{"market":"KRW-ETH","side":"sell","krw":"all","reason":"목표 도달"}],"comment":"정리"}';
  price['KRW-ETH'] = 5.5e6;
  await pt.tick();
  assert(!q.positions['KRW-ETH'] && q.trades[q.trades.length - 1].pnl > 0, '익절');
  assert.deepEqual(pt._parseAI('엉뚱한 답').orders, []);

  // 순위·저장·이어하기
  sum = pt.summary();
  assert.equal(sum.accounts[0].deptId, 'qa', '수익률 순 정렬');
  assert(sum.accounts[0].curve.length >= 1);
  pt.stop();
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'papertrade.json'), 'utf8'));
  assert(saved.accounts.qa && saved.running === false);
  assert.equal(pt.setSettings({ aiMinutes: 1 }).settings.aiMinutes, 15, 'AI 주기 최소 15분');
  console.log('ALL OK papertrade');
})().catch((e) => { console.error(e); process.exit(1); });
