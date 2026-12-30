// 📈 모의투자: 실제 시세(업비트 공개 API, 키 필요 없음)로 부서별 가상 계좌를 굴린다
//   - 실제 주문 기능은 없다 (거래소 키를 받지도, 저장하지도 않는다)
//   - 수수료 0.05% + 미끄러짐 0.1%를 빼서 실제에 가깝게
//   - 전략: 📏 규칙(이동평균 교차·RSI, 무료) 또는 🧠 AI 판단(부서장이 N분마다 결정, 토큰 사용)
//   - 위험 규칙: 코인 하나에 최대 비중, 한 번에 최대 주문 수, 손절
const fs = require('fs');
const path = require('path');

const API = 'https://api.upbit.com/v1';
const FEE = 0.0005;
const SLIP = 0.001;
const MIN_ORDER = 5000; // 업비트 최소 주문 금액
let deps = {}; // { dataDir, bus, decide(deptId, prompt) → text, fetch?, now? }
let state = { running: false, accounts: {}, settings: null };
let timer = null;
let busyTick = false;
const lastAI = {};

const DEFAULTS = { capital: 10000000, markets: ['KRW-BTC', 'KRW-ETH', 'KRW-XRP', 'KRW-SOL', 'KRW-DOGE'], tickSec: 15, aiMinutes: 30, maxWeight: 0.3, maxOrders: 3, stopLoss: 0.08 };

function init(d) {
  deps = d;
  try { state = { ...state, ...JSON.parse(fs.readFileSync(file(), 'utf8')) }; } catch {}
  state.settings = { ...DEFAULTS, ...(state.settings || {}) };
  if (state.running) start(); // 프로그램을 다시 켜면 이어서
}
const file = () => path.join(deps.dataDir, 'papertrade.json');
const now = () => (deps.now ? deps.now() : Date.now());
function save() {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(state));
  deps.bus?.emit('papertrade-changed', {});
}
const fetchJson = async (url) => {
  const f = deps.fetch || fetch;
  const r = await f(url, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`시세를 가져오지 못했어요 (${r.status})`);
  return r.json();
};

// ── 시세 ──────────────────────────────────────────────────────────
let marketNames = null;
async function markets() {
  if (marketNames) return marketNames;
  const all = await fetchJson(`${API}/market/all`);
  marketNames = all.filter((m) => m.market.startsWith('KRW-')).map((m) => ({ market: m.market, name: m.korean_name }));
  return marketNames;
}
async function tickers(list) {
  const rows = await fetchJson(`${API}/ticker?markets=${list.join(',')}`);
  return Object.fromEntries(rows.map((r) => [r.market, { price: r.trade_price, change: r.signed_change_rate, volume24h: r.acc_trade_price_24h }]));
}
async function candles(market, count = 60) {
  const rows = await fetchJson(`${API}/candles/minutes/5?market=${market}&count=${count}`);
  return rows.map((r) => r.trade_price).reverse(); // 오래된 것 → 최신
}

// ── 지표 ──────────────────────────────────────────────────────────
const sma = (a, n) => (a.length >= n ? a.slice(-n).reduce((x, y) => x + y, 0) / n : null);
function rsi(a, n = 14) {
  if (a.length <= n) return null;
  let up = 0, down = 0;
  for (let i = a.length - n; i < a.length; i++) { const d = a[i] - a[i - 1]; if (d > 0) up += d; else down -= d; }
  if (down === 0) return 100;
  return 100 - 100 / (1 + up / down);
}
function indicators(closes) {
  return { sma5: sma(closes, 5), sma20: sma(closes, 20), prevSma5: sma(closes.slice(0, -1), 5), prevSma20: sma(closes.slice(0, -1), 20), rsi: rsi(closes) };
}

// ── 계좌 ──────────────────────────────────────────────────────────
function newAccount(deptId, opts = {}) {
  return { deptId, name: opts.name || deptId, strategy: opts.strategy || 'rule', capital: state.settings.capital, cash: state.settings.capital, positions: {}, trades: [], equity: [{ t: now(), v: state.settings.capital }], created: now(), on: true };
}
function equityOf(acc, prices) {
  return acc.cash + Object.entries(acc.positions).reduce((s, [m, p]) => s + p.qty * (prices[m]?.price ?? p.avg), 0);
}

function order(acc, market, side, krw, price, reason, by) {
  if (side === 'buy') {
    const spend = Math.min(krw, acc.cash);
    if (spend < MIN_ORDER) return null;
    const fill = price * (1 + SLIP);
    const qty = (spend * (1 - FEE)) / fill;
    const p = acc.positions[market] || { qty: 0, avg: 0 };
    p.avg = (p.avg * p.qty + fill * qty) / (p.qty + qty);
    p.qty += qty;
    acc.positions[market] = p;
    acc.cash -= spend;
    const t = { t: now(), market, side, price: fill, qty, krw: spend, fee: spend * FEE, reason, by };
    acc.trades.push(t);
    return t;
  }
  const p = acc.positions[market];
  if (!p || p.qty <= 0) return null;
  const fill = price * (1 - SLIP);
  const qty = Math.min(p.qty, krw === Infinity ? p.qty : krw / fill);
  if (qty * fill < MIN_ORDER && qty < p.qty) return null;
  const gross = qty * fill;
  const fee = gross * FEE;
  const pnl = (fill - p.avg) * qty - fee;
  acc.cash += gross - fee;
  p.qty -= qty;
  if (p.qty * fill < 1) delete acc.positions[market];
  const t = { t: now(), market, side, price: fill, qty, krw: gross, fee, pnl, reason, by };
  acc.trades.push(t);
  return t;
}

// 위험 규칙: 비중 한도까지만 사고, 손절선 아래면 판다
function riskCap(acc, market, krw, prices) {
  const eq = equityOf(acc, prices);
  const held = (acc.positions[market]?.qty || 0) * (prices[market]?.price || 0);
  return Math.max(0, Math.min(krw, eq * state.settings.maxWeight - held, acc.cash));
}

// 📏 규칙 전략: 5·20 이동평균 골든크로스 + RSI<70 매수, 데드크로스 또는 RSI>75 매도
function ruleOrders(acc, data, prices) {
  const out = [];
  for (const m of state.settings.markets) {
    const ind = data[m];
    if (!ind || ind.sma20 == null || ind.prevSma20 == null) continue;
    const held = acc.positions[m];
    const golden = ind.prevSma5 <= ind.prevSma20 && ind.sma5 > ind.sma20;
    const dead = ind.prevSma5 >= ind.prevSma20 && ind.sma5 < ind.sma20;
    if (!held && golden && ind.rsi < 70) out.push({ market: m, side: 'buy', krw: equityOf(acc, prices) * state.settings.maxWeight, reason: `5·20 골든크로스, RSI ${ind.rsi.toFixed(0)}` });
    if (held && (dead || ind.rsi > 75)) out.push({ market: m, side: 'sell', krw: Infinity, reason: dead ? '5·20 데드크로스' : `RSI ${ind.rsi.toFixed(0)} 과열` });
  }
  return out;
}

// 🧠 AI 전략: 부서장에게 시세 요약을 주고 JSON으로 주문을 받는다
function aiPrompt(acc, data, prices) {
  const eq = equityOf(acc, prices);
  const lines = state.settings.markets.map((m) => {
    const p = prices[m], i = data[m] || {};
    return `${m}: 현재가 ${p?.price?.toLocaleString()}원, 24시간 ${(p?.change * 100).toFixed(2)}%, SMA5 ${i.sma5?.toFixed(0)}, SMA20 ${i.sma20?.toFixed(0)}, RSI ${i.rsi?.toFixed(0)}`;
  });
  const pos = Object.entries(acc.positions).map(([m, p]) => `${m}: ${p.qty.toFixed(6)}개, 평단 ${p.avg.toFixed(0)}원, 수익률 ${(((prices[m]?.price || p.avg) / p.avg - 1) * 100).toFixed(2)}%`);
  return `너는 우리 회사 「${acc.name}」 부서의 모의투자 담당이다. 실제 돈이 아닌 가상 계좌다. 수익을 내되 손실을 피하는 쪽을 우선한다.
[계좌] 총자산 ${Math.round(eq).toLocaleString()}원 (시작 ${acc.capital.toLocaleString()}원), 현금 ${Math.round(acc.cash).toLocaleString()}원
[보유] ${pos.join(' / ') || '없음'}
[시세 · 5분봉 지표]
${lines.join('\n')}
[규칙] 거래 가능 종목은 위 목록뿐. 한 종목 최대 비중 ${Math.round(state.settings.maxWeight * 100)}%. 한 번에 최대 ${state.settings.maxOrders}건. 수수료 0.05%·미끄러짐 0.1%가 있어 잦은 매매는 손해다.
아래 JSON만 출력한다 (설명 문장 없이):
{"orders":[{"market":"KRW-BTC","side":"buy|sell","krw":숫자(매도 전량이면 "all"),"reason":"한 줄 이유"}],"comment":"전체 판단 한 줄"}
매매할 게 없으면 {"orders":[],"comment":"이유"}`;
}
function parseAI(text) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) return { orders: [], comment: 'AI 답을 읽지 못했어요' };
  try {
    const j = JSON.parse(m[0]);
    const orders = (Array.isArray(j.orders) ? j.orders : [])
      .filter((o) => state.settings.markets.includes(o.market) && (o.side === 'buy' || o.side === 'sell'))
      .map((o) => ({ market: o.market, side: o.side, krw: o.krw === 'all' ? Infinity : Math.max(0, Number(o.krw) || 0), reason: String(o.reason || '').slice(0, 120) }))
      .slice(0, state.settings.maxOrders);
    return { orders, comment: String(j.comment || '').slice(0, 200) };
  } catch { return { orders: [], comment: 'AI 답을 읽지 못했어요' }; }
}

// ── 한 번 돌기 ────────────────────────────────────────────────────
async function tick() {
  if (busyTick) return;
  busyTick = true;
  try {
    const s = state.settings;
    const prices = await tickers(s.markets);
    const data = {};
    for (const m of s.markets) { try { data[m] = indicators(await candles(m)); } catch {} }
    state.lastPrices = prices;
    state.lastTick = now();
    for (const acc of Object.values(state.accounts)) {
      if (!acc.on) continue;
      // 손절: 평단 대비 stopLoss 이상 떨어지면 전량 매도 (전략과 상관없이)
      for (const [m, p] of Object.entries(acc.positions)) {
        const pr = prices[m]?.price;
        if (pr && pr <= p.avg * (1 - s.stopLoss)) order(acc, m, 'sell', Infinity, pr, `손절 ${Math.round(s.stopLoss * 100)}%`, 'risk');
      }
      let orders = [];
      if (acc.strategy === 'rule') orders = ruleOrders(acc, data, prices);
      else if (acc.strategy === 'ai' && deps.decide && (lastAI[acc.deptId] == null || now() - lastAI[acc.deptId] >= s.aiMinutes * 60000)) {
        lastAI[acc.deptId] = now();
        try {
          const r = parseAI(await deps.decide(acc.deptId, aiPrompt(acc, data, prices)));
          orders = r.orders;
          acc.lastComment = { t: now(), text: r.comment };
        } catch (err) { acc.lastComment = { t: now(), text: '⚠️ ' + err.message }; }
      }
      for (const o of orders.slice(0, s.maxOrders)) {
        const pr = prices[o.market]?.price;
        if (!pr) continue;
        if (o.side === 'buy') { const k = riskCap(acc, o.market, o.krw, prices); if (k >= MIN_ORDER) order(acc, o.market, 'buy', k, pr, o.reason, acc.strategy); }
        else order(acc, o.market, 'sell', o.krw, pr, o.reason, acc.strategy);
      }
      // 자산 기록: 5분마다 한 점 (그래프용, 최대 2000점)
      const last = acc.equity[acc.equity.length - 1];
      if (!last || now() - last.t >= 5 * 60000) acc.equity = [...acc.equity, { t: now(), v: Math.round(equityOf(acc, prices)) }].slice(-2000);
      acc.trades = acc.trades.slice(-500);
    }
    state.error = '';
    save();
  } catch (err) {
    state.error = err.message;
    save();
  } finally { busyTick = false; }
}

function start() {
  state.running = true;
  clearInterval(timer);
  timer = setInterval(tick, Math.max(5, state.settings.tickSec) * 1000);
  timer.unref?.();
  save();
  tick();
  return summary();
}
function stop() { state.running = false; clearInterval(timer); timer = null; save(); return summary(); }

function addAccount(deptId, opts = {}) {
  if (state.accounts[deptId]) throw new Error('이미 계좌가 있어요');
  state.accounts[deptId] = newAccount(deptId, opts);
  save();
  return summary();
}
function setAccount(deptId, patch) {
  const a = state.accounts[deptId];
  if (!a) throw new Error('계좌가 없어요');
  if (patch.strategy && ['rule', 'ai'].includes(patch.strategy)) a.strategy = patch.strategy;
  if (typeof patch.on === 'boolean') a.on = patch.on;
  save();
  return summary();
}
function resetAccount(deptId) {
  const a = state.accounts[deptId];
  if (!a) throw new Error('계좌가 없어요');
  state.accounts[deptId] = { ...newAccount(deptId, a), name: a.name, strategy: a.strategy };
  save();
  return summary();
}
function removeAccount(deptId) { delete state.accounts[deptId]; save(); return summary(); }
function setSettings(p) {
  const s = state.settings;
  if (p.capital) s.capital = Math.min(1e10, Math.max(100000, Number(p.capital)));
  if (Array.isArray(p.markets) && p.markets.length) s.markets = p.markets.filter((m) => /^KRW-[A-Z0-9]+$/.test(m)).slice(0, 10);
  if (p.aiMinutes) s.aiMinutes = Math.max(15, Number(p.aiMinutes)); // AI 비용 보호: 최소 15분
  if (p.maxWeight) s.maxWeight = Math.min(1, Math.max(0.05, Number(p.maxWeight)));
  if (p.stopLoss) s.stopLoss = Math.min(0.5, Math.max(0.01, Number(p.stopLoss)));
  if (p.maxOrders) s.maxOrders = Math.min(10, Math.max(1, Number(p.maxOrders)));
  save();
  if (state.running) start();
  return summary();
}

function summary() {
  const prices = state.lastPrices || {};
  const accounts = Object.values(state.accounts).map((a) => {
    const eq = equityOf(a, prices);
    const sells = a.trades.filter((t) => t.side === 'sell');
    return {
      deptId: a.deptId, name: a.name, strategy: a.strategy, on: a.on, capital: a.capital, cash: a.cash,
      equity: Math.round(eq), pnl: Math.round(eq - a.capital), ret: eq / a.capital - 1,
      fees: Math.round(a.trades.reduce((s, t) => s + t.fee, 0)),
      winRate: sells.length ? sells.filter((t) => t.pnl > 0).length / sells.length : null, trades: a.trades.length,
      positions: Object.entries(a.positions).map(([m, p]) => ({ market: m, qty: p.qty, avg: p.avg, price: prices[m]?.price, ret: prices[m]?.price ? prices[m].price / p.avg - 1 : 0 })),
      recent: a.trades.slice(-20).reverse(), curve: a.equity.slice(-300), comment: a.lastComment,
    };
  }).sort((x, y) => y.ret - x.ret);
  return { running: state.running, settings: state.settings, prices, lastTick: state.lastTick, error: state.error || '', accounts };
}

module.exports = { init, start, stop, tick, summary, addAccount, setAccount, resetAccount, removeAccount, setSettings, markets, _order: order, _rsi: rsi, _sma: sma, _parseAI: parseAI, _ruleOrders: ruleOrders, _state: () => state, DEFAULTS };
