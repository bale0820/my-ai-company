// 📊 주식 자동매매 (한국투자증권): 비밀 정보만 넣으면 장 시간에 알아서 사고판다
//   안전장치 (실전·모의 똑같이)
//   - 🔒 비밀 정보(앱키·시크릿·계좌)는 따로 암호화 저장. 화면·AI·로그·직원 작업 환경변수로 절대 안 나감
//   - 🧪 모의가 기본. 실전은 실전 키를 따로 저장하고, 켤 때마다 "실전 시작"을 직접 입력해야 함
//   - 💵 한 번 주문 최대 금액 · 하루 최대 주문 수 · 최대 보유 종목 수 · 종목당 30분 재주문 금지
//   - 📉 손절 · 익절 · 하루 손실 한도(넘으면 그날은 정지) · 🛑 전체 정지 버튼
//   - ⏰ 장 시간에만 (국내 09:00~15:20, 미국 정규장 09:30~15:55 뉴욕 시간)
//   - 🧠 AI 전략도 주문을 "제안"만 하고, 위 한도는 프로그램이 강제
const fs = require('fs');
const path = require('path');
const kis = require('./kis');
const { _sma: sma, _rsi: rsi } = require('./papertrade');
const rules = require('./rules');

let deps = {}; // { dataDir, bus, secrets: {get(mode), set(mode,v), status(mode)}, decide(agentId, prompt), now?, fetch?, baseUrl? }
let st = null;
let timer = null;
let looping = false;
const tokens = { mock: null, real: null }; // 접근 토큰은 메모리에만
const dailyCache = {}; // `${sym}:${date}` → closes
const DEFAULT = {
  mode: 'mock', running: false, strategy: 'rule', agentId: '', ruleId: 'preset-golden', rules: [], symbols: [
    { market: 'KR', code: '005930', name: '삼성전자' },
    { market: 'KR', code: '000660', name: 'SK하이닉스' },
    { market: 'US', code: 'AAPL', excd: 'NAS', name: 'Apple' },
  ],
  settings: { intervalMin: 5, maxOrderKRW: 500000, maxOrderUSD: 300, maxOrdersPerDay: 10, maxPositions: 5, stopLoss: 0.07, takeProfit: 0.15, dailyLossPct: 0.03, rsiBuyMax: 70, rsiSell: 75, cooldownMin: 30 },
  orders: [], apiLog: [], notes: [], halted: null, day: null, lastRun: 0, lastOrderAt: {}, prices: {}, positions: [], cash: null, total: null, aiComment: null,
};

const file = () => path.join(deps.dataDir, 'autotrade.json');
const now = () => (deps.now ? deps.now() : Date.now());
function save() {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(st, null, 1));
  deps.bus?.emit('autotrade-changed', {});
}
function note(text, level = 'info') {
  st.notes = [...st.notes, { t: now(), text, level }].slice(-200);
  if (level !== 'debug') deps.bus?.emit('autotrade-notice', { text, level });
}

function init(d) {
  deps = d;
  try { st = { ...DEFAULT, ...JSON.parse(fs.readFileSync(file(), 'utf8')) }; } catch { st = JSON.parse(JSON.stringify(DEFAULT)); }
  st.settings = { ...DEFAULT.settings, ...st.settings };
  st.rules = Array.isArray(st.rules) ? [...st.rules] : [];
  // 실전은 프로그램을 다시 켜면 자동으로 이어가지 않는다 (사람이 다시 확인)
  if (st.running && st.mode === 'real') { st.running = false; note('프로그램을 다시 켜서 실전 자동매매를 멈춰 뒀어요. 확인 후 다시 시작하세요', 'warn'); save(); }
  if (st.running) startTimer();
}

// ── 시간 ──────────────────────────────────────────────────────────
function zoned(tz, t = now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, wd: p.weekday, min: (Number(p.hour) % 24) * 60 + Number(p.minute) };
}
function marketOpen(market, t = now()) {
  const z = market === 'KR' ? zoned('Asia/Seoul', t) : zoned('America/New_York', t);
  if (z.wd === 'Sat' || z.wd === 'Sun') return false;
  return market === 'KR' ? z.min >= 9 * 60 && z.min < 15 * 60 + 20 : z.min >= 9 * 60 + 30 && z.min < 15 * 60 + 55;
}
const today = () => zoned('Asia/Seoul').date;

// ── 클라이언트 ────────────────────────────────────────────────────
function client(mode = st.mode) {
  const s = deps.secrets.get(mode);
  if (!s?.appkey) throw new Error(`${mode === 'real' ? '실전' : '모의'} 투자용 비밀 정보를 먼저 저장하세요`);
  return kis.createClient({
    mode, appkey: s.appkey, appsecret: s.appsecret, account: s.account, baseUrl: deps.baseUrl, fetchImpl: deps.fetch,
    tokenCache: { get: () => tokens[mode], set: (v) => { tokens[mode] = v; } },
    log: (e) => { st.apiLog = [...st.apiLog, e].slice(-100); },
  });
}
const key = (s) => `${s.market}:${s.code}`;

// ── 한 번 돌기 ────────────────────────────────────────────────────
async function runOnce({ force = false } = {}) {
  if (looping) return summary();
  looping = true;
  try {
    const s = st.settings;
    const open = st.symbols.filter((x) => marketOpen(x.market));
    st.lastRun = now();
    if (!open.length && !force) { save(); return summary(); }
    const c = client();
    // 날짜가 바뀌면 하루 기록 초기화
    if (!st.day || st.day.date !== today()) { st.day = { date: today(), startTotal: null, orders: 0 }; if (st.halted?.untilNextDay) st.halted = null; }
    // 잔고
    const needKR = st.symbols.some((x) => x.market === 'KR');
    const needUS = st.symbols.some((x) => x.market === 'US');
    const positions = [];
    if (needKR) {
      const b = await c.balanceKR();
      st.cash = b.cash; st.total = b.total;
      positions.push(...b.positions);
      if (st.day.startTotal == null && b.total > 0) st.day.startTotal = b.total;
    }
    if (needUS) { try { positions.push(...(await c.balanceUS()).positions); } catch (err) { note('미국 잔고 조회 실패: ' + err.message, 'warn'); } }
    st.positions = positions;
    // 하루 손실 한도
    if (st.day.startTotal && st.total && st.total < st.day.startTotal * (1 - s.dailyLossPct)) {
      if (!st.halted) { st.halted = { reason: `하루 손실 ${Math.round(s.dailyLossPct * 100)}% 도달 (시작 ${st.day.startTotal.toLocaleString()}원 → ${st.total.toLocaleString()}원)`, untilNextDay: true, t: now() }; note('🛑 ' + st.halted.reason + ' — 오늘은 더 주문하지 않아요', 'error'); }
    }
    // 시세·지표
    const data = {};
    for (const sym of (force ? st.symbols : open)) {
      try {
        const p = await c.price(sym);
        const ck = `${key(sym)}:${today()}`;
        const need = st.strategy === 'rule' ? rules.lookback(currentRule()) + 2 : 0;
        if (!dailyCache[ck]) dailyCache[ck] = need > 28 ? await c.history(sym, need + 10) : await c.dailyCloses(sym);
        // 오늘 봉이 있으면(장중) 빼고 현재가를 오늘 종가로 쓴다
        const tday = (sym.market === 'KR' ? zoned('Asia/Seoul') : zoned('America/New_York')).date.replace(/-/g, '');
        const hist = dailyCache[ck].filter((x) => x.d !== tday).map((x) => x.c);
        const closes = [...hist, p.price];
        data[key(sym)] = { ...p, closes, sma5: sma(closes, 5), sma20: sma(closes, 20), prevSma5: sma(closes.slice(0, -1), 5), prevSma20: sma(closes.slice(0, -1), 20), rsi: rsi(closes) };
        st.prices[key(sym)] = { price: p.price, change: p.change, t: now(), ...data[key(sym)] };
      } catch (err) { note(`${sym.name || sym.code} 시세 실패: ${err.message}`, 'warn'); }
    }
    if (st.halted || !st.running || force && !st.running) { save(); return summary(); }

    // 주문 후보
    let wants = [];
    for (const sym of open) {
      const d = data[key(sym)];
      if (!d) continue;
      const pos = positions.find((p) => p.market === sym.market && p.code === sym.code);
      if (pos && d.price <= pos.avg * (1 - s.stopLoss)) wants.push({ sym, side: 'sell', qty: pos.qty, reason: `손절 ${Math.round(s.stopLoss * 100)}%`, by: 'risk' });
      else if (pos && s.takeProfit && d.price >= pos.avg * (1 + s.takeProfit)) wants.push({ sym, side: 'sell', qty: pos.qty, reason: `익절 ${Math.round(s.takeProfit * 100)}%`, by: 'risk' });
    }
    if (st.strategy === 'rule') {
      const rule = currentRule();
      for (const sym of open) {
        const d = data[key(sym)];
        if (!d || wants.some((w) => key(w.sym) === key(sym))) continue;
        const pos = positions.find((p) => p.market === sym.market && p.code === sym.code);
        if (!pos) { const why = rules.check(rule.buy, d.closes); if (why) wants.push({ sym, side: 'buy', reason: `${rule.name}: ${why}`, by: 'rule' }); }
        else { const why = rules.check(rule.sell, d.closes, d.closes.length - 1, { avg: pos.avg }); if (why) wants.push({ sym, side: 'sell', qty: pos.qty, reason: `${rule.name}: ${why}`, by: 'rule' }); }
      }
    } else if (st.strategy === 'ai' && deps.decide && st.agentId) {
      wants.push(...(await aiOrders(open, data, positions)));
    }

    // 한도 적용 후 주문
    for (const w of wants) {
      if (st.day.orders >= s.maxOrdersPerDay) { note(`하루 최대 주문 ${s.maxOrdersPerDay}건에 도달해서 오늘은 그만해요`, 'warn'); break; }
      const k = key(w.sym);
      if (st.lastOrderAt[k] && now() - st.lastOrderAt[k] < s.cooldownMin * 60000 && w.by !== 'risk') continue;
      const d = data[k];
      let qty = w.qty;
      if (w.side === 'buy') {
        const held = positions.filter((p) => p.qty > 0).length;
        if (held >= s.maxPositions) { note(`최대 보유 ${s.maxPositions}종목이라 ${w.sym.name || w.sym.code} 매수를 건너뛰어요`, 'debug'); continue; }
        const budget = w.sym.market === 'KR' ? Math.min(s.maxOrderKRW, st.cash ?? s.maxOrderKRW) : s.maxOrderUSD;
        qty = Math.floor(budget / (d.price * (w.sym.market === 'US' ? 1.005 : 1)));
        if (qty < 1) { note(`${w.sym.name || w.sym.code}: 한 번 주문 한도(${w.sym.market === 'KR' ? s.maxOrderKRW.toLocaleString() + '원' : '$' + s.maxOrderUSD})로는 1주도 못 사요`, 'debug'); continue; }
      }
      if (!(qty > 0)) continue;
      const rec = { t: now(), mode: st.mode, market: w.sym.market, code: w.sym.code, name: w.sym.name, side: w.side, qty, price: d.price, reason: w.reason, by: w.by };
      try {
        const r = await c.order(w.sym, w.side, qty, d.price);
        Object.assign(rec, { ok: true, orderNo: r.orderNo, msg: r.msg, limit: r.limit });
        st.day.orders++;
        st.lastOrderAt[k] = now();
        if (w.side === 'buy' && w.sym.market === 'KR' && st.cash != null) st.cash -= qty * d.price;
        note(`${st.mode === 'real' ? '💰 실전' : '🧪 모의'} ${w.side === 'buy' ? '🔴 매수' : '🔵 매도'} ${w.sym.name || w.sym.code} ${qty}주 — ${w.reason}`);
      } catch (err) {
        Object.assign(rec, { ok: false, msg: err.message });
        st.lastOrderAt[k] = now(); // 실패해도 바로 재시도하지 않게
        note(`주문 실패 ${w.sym.name || w.sym.code}: ${err.message}`, 'warn');
      }
      st.orders = [...st.orders, rec].slice(-300);
    }
    save();
    return summary();
  } catch (err) {
    note('⚠️ ' + err.message, 'warn');
    save();
    return summary();
  } finally { looping = false; }
}

// 🧠 AI 전략: 담당 직원에게 시세 요약을 주고 JSON 주문을 받는다 (한도는 프로그램이 다시 적용)
async function aiOrders(open, data, positions) {
  const s = st.settings;
  const lines = open.map((sym) => { const d = data[key(sym)] || {}; return `${sym.market}:${sym.code} ${sym.name || ''} 현재가 ${d.price} (${((d.change || 0) * 100).toFixed(2)}%), 일봉 SMA5 ${d.sma5?.toFixed(2)}, SMA20 ${d.sma20?.toFixed(2)}, RSI ${d.rsi?.toFixed(0)}`; });
  const pos = positions.map((p) => `${p.market}:${p.code} ${p.qty}주 평단 ${p.avg} 현재 ${p.price}`);
  const prompt = `너는 주식 자동매매 판단 담당이다. 지금 ${st.mode === 'real' ? '실제 돈' : '모의투자'} 계좌다. 손실을 피하는 것을 가장 우선한다. 확신이 없으면 매매하지 않는다.
[국내 예수금] ${st.cash?.toLocaleString() ?? '-'}원
[보유] ${pos.join(' / ') || '없음'}
[지금 장이 열린 종목]
${lines.join('\n')}
[프로그램이 강제하는 규칙] 한 번 주문 최대 ${s.maxOrderKRW.toLocaleString()}원 / $${s.maxOrderUSD}, 하루 최대 ${s.maxOrdersPerDay}건, 최대 ${s.maxPositions}종목, 손절 ${Math.round(s.stopLoss * 100)}%. 수량은 프로그램이 정한다.
JSON만 출력: {"orders":[{"symbol":"KR:005930","side":"buy|sell","reason":"한 줄"}],"comment":"한 줄 판단"}`;
  try {
    const text = await deps.decide(st.agentId, prompt);
    const m = String(text).match(/\{[\s\S]*\}/);
    const j = m ? JSON.parse(m[0]) : { orders: [] };
    st.aiComment = { t: now(), text: String(j.comment || '').slice(0, 200) };
    return (Array.isArray(j.orders) ? j.orders : []).slice(0, 3).map((o) => {
      const sym = open.find((x) => key(x) === o.symbol);
      if (!sym || !['buy', 'sell'].includes(o.side)) return null;
      const pos = positions.find((p) => key(p) === o.symbol);
      if (o.side === 'sell' && !pos) return null;
      if (o.side === 'buy' && pos) return null;
      return { sym, side: o.side, qty: o.side === 'sell' ? pos.qty : undefined, reason: '🧠 ' + String(o.reason || '').slice(0, 100), by: 'ai' };
    }).filter(Boolean);
  } catch (err) { st.aiComment = { t: now(), text: '⚠️ ' + err.message }; return []; }
}

// ── 🧩 규칙 ──────────────────────────────────────────────────────
function allRules() { return [...rules.PRESETS.map((r) => ({ ...r, preset: true })), ...(st.rules || [])]; }
function currentRule() { return allRules().find((r) => r.id === st.ruleId) || rules.PRESETS[0]; }
function saveRule(rule) {
  const r = rules.validate(rule);
  if (r.id && r.id.startsWith('preset-')) r.id = undefined; // 기본 규칙은 복사본으로 저장
  if (!r.id) r.id = 'r' + now().toString(36) + Math.random().toString(36).slice(2, 5);
  const i = st.rules.findIndex((x) => x.id === r.id);
  if (i >= 0) st.rules[i] = r; else { if (st.rules.length >= 30) throw new Error('규칙은 30개까지'); st.rules.push(r); }
  save();
  return { rule: r, summary: summary() };
}
function deleteRule(id) {
  if (st.running && st.ruleId === id) throw new Error('지금 쓰는 규칙이라 멈춘 뒤에 지울 수 있어요');
  st.rules = st.rules.filter((r) => r.id !== id);
  if (st.ruleId === id) st.ruleId = 'preset-golden';
  save();
  return summary();
}
function selectRule(id) {
  if (!allRules().some((r) => r.id === id)) throw new Error('규칙을 찾지 못했어요');
  st.ruleId = id; st.strategy = 'rule';
  for (const k of Object.keys(dailyCache)) delete dailyCache[k]; // 기간이 달라질 수 있어서
  save();
  return summary();
}
// 💬 말로 만들기: 직원 AI가 규칙 JSON으로 바꿔 준다 (저장은 사람이 확인 후)
async function ruleFromText(text, agentId) {
  if (!String(text || '').trim()) throw new Error('규칙을 말로 써 주세요');
  if (!deps.decide) throw new Error('AI 직원을 쓸 수 없어요');
  const r = rules.parseNL(await deps.decide(agentId || st.agentId, rules.NL_PROMPT(text)));
  return { ...r, text: rules.describe(r.rule) };
}
// 🧪 백테스트: 과거 일봉으로 "이 규칙이었다면?" (주문 없음)
const FEES = { KR: { fee: 0.00015, tax: 0.002 }, US: { fee: 0.0025, tax: 0 }, COIN: { fee: 0.0005, tax: 0 } };
async function runBacktest({ rule, ruleId, symbol, days = 365 } = {}) {
  const r = rule ? rules.validate(rule) : allRules().find((x) => x.id === ruleId);
  if (!r) throw new Error('규칙을 골라 주세요');
  const sym = symbol || st.symbols[0];
  if (!sym) throw new Error('종목을 골라 주세요');
  days = Math.min(1000, Math.max(60, Number(days) || 365));
  const want = days + rules.lookback(r);
  let bars;
  if (sym.market === 'COIN') bars = await kis.coinHistory(sym.code, want, deps.fetch);
  else {
    const mode = deps.secrets.status('mock').saved ? 'mock' : 'real';
    bars = await client(mode).history(sym, want);
  }
  const res = rules.backtest(r, bars, { ...FEES[sym.market], stopLoss: st.settings.stopLoss, takeProfit: st.settings.takeProfit, fractional: sym.market === 'COIN', capital: sym.market === 'US' ? 10000 : 10000000 });
  return { ...res, rule: r, ruleText: rules.describe(r), symbol: sym };
}

function startTimer() {
  clearInterval(timer);
  timer = setInterval(() => {
    if (st.running && now() - st.lastRun >= st.settings.intervalMin * 60000) runOnce();
  }, 30000);
  timer.unref?.(); // 테스트에서 프로세스가 안 끝나는 것 방지 (앱은 창이 붙잡고 있음)
}

// ── 조작 ──────────────────────────────────────────────────────────
async function start({ mode = 'mock', confirm = '' } = {}) {
  if (!['mock', 'real'].includes(mode)) throw new Error('모드가 이상해요');
  if (mode === 'real' && confirm.trim() !== '실전 시작') throw new Error('실전은 확인 칸에 「실전 시작」을 정확히 입력해야 켜져요');
  if (!deps.secrets.status(mode).saved) throw new Error(`${mode === 'real' ? '실전' : '모의'} 투자용 비밀 정보를 먼저 저장하세요`);
  if (!st.symbols.length) throw new Error('종목을 하나 이상 넣어 주세요');
  if (st.strategy === 'ai' && !st.agentId) throw new Error('🧠 AI 전략은 판단할 직원을 골라야 해요');
  st.mode = mode;
  st.running = true;
  st.halted = st.halted?.untilNextDay && st.day?.date === today() ? st.halted : null;
  st.lastRun = 0;
  note(`${mode === 'real' ? '💰 실전' : '🧪 모의'} 자동매매 시작`, mode === 'real' ? 'warn' : 'info');
  startTimer();
  save();
  return runOnce();
}
function stop(reason = '🛑 직접 정지') {
  st.running = false;
  clearInterval(timer); timer = null;
  note(reason, 'warn');
  save();
  return summary();
}
// 연결 확인: 토큰 발급 + 잔고 조회 (주문 없음)
async function test(mode) {
  const c = client(mode);
  await c.token();
  const r = { ok: true };
  try { const b = await c.balanceKR(); r.cash = b.cash; r.total = b.total; r.positions = b.positions.length; } catch (err) { r.krError = err.message; }
  return r;
}
function saveSecrets(mode, v) {
  if (!['mock', 'real'].includes(mode)) throw new Error('모드가 이상해요');
  const cur = deps.secrets.get(mode) || {};
  const next = { appkey: (v.appkey || '').trim() || cur.appkey, appsecret: (v.appsecret || '').trim() || cur.appsecret, account: (v.account || '').trim() || cur.account };
  if (!next.appkey || !next.appsecret) throw new Error('앱키와 앱시크릿을 모두 넣어 주세요');
  kis.splitAccount(next.account);
  if (st.running && st.mode === mode) stop('비밀 정보를 바꿔서 멈췄어요');
  deps.secrets.set(mode, next);
  tokens[mode] = null;
  save();
  return summary();
}
function clearSecrets(mode) { if (st.running && st.mode === mode) stop('비밀 정보를 지워서 멈췄어요'); deps.secrets.set(mode, null); tokens[mode] = null; save(); return summary(); }

function setConfig(p = {}) {
  if (p.strategy && ['rule', 'ai'].includes(p.strategy)) st.strategy = p.strategy;
  if (typeof p.agentId === 'string') st.agentId = p.agentId;
  if (Array.isArray(p.symbols)) {
    st.symbols = p.symbols.map((x) => {
      const market = x.market === 'US' ? 'US' : 'KR';
      const code = String(x.code || '').trim().toUpperCase();
      if (market === 'KR' && !/^\d{6}$/.test(code)) throw new Error(`국내 종목코드는 6자리 숫자예요: ${code}`);
      if (market === 'US' && !/^[A-Z.]{1,6}$/.test(code)) throw new Error(`미국 티커가 이상해요: ${code}`);
      return { market, code, excd: market === 'US' ? (['NAS', 'NYS', 'AMS'].includes(x.excd) ? x.excd : 'NAS') : undefined, name: String(x.name || '').slice(0, 30) };
    }).slice(0, 20);
  }
  const s = st.settings;
  const num = (k, lo, hi) => { if (p[k] != null && p[k] !== '') s[k] = Math.min(hi, Math.max(lo, Number(p[k]))); };
  num('intervalMin', 1, 60); num('maxOrderKRW', 10000, 50000000); num('maxOrderUSD', 10, 50000); num('maxOrdersPerDay', 1, 50);
  num('maxPositions', 1, 20); num('stopLoss', 0.01, 0.5); num('takeProfit', 0, 2); num('dailyLossPct', 0.005, 0.3); num('cooldownMin', 5, 1440);
  save();
  return summary();
}
function clearHalt() { st.halted = null; note('정지 해제'); save(); return summary(); }

function summary() {
  return {
    mode: st.mode, running: st.running, halted: st.halted, strategy: st.strategy, agentId: st.agentId, symbols: st.symbols, settings: st.settings,
    open: { KR: marketOpen('KR'), US: marketOpen('US') }, ruleId: st.ruleId, rules: allRules().map((r) => ({ ...r, text: rules.describe(r) })), lastRun: st.lastRun, day: st.day,
    cash: st.cash, total: st.total, positions: st.positions, prices: st.prices,
    orders: st.orders.slice(-50).reverse(), notes: st.notes.slice(-50).reverse(), apiLog: st.apiLog.slice(-30).reverse(), aiComment: st.aiComment,
    secrets: { mock: deps.secrets.status('mock'), real: deps.secrets.status('real') },
  };
}

module.exports = { init, start, stop, runOnce, test, saveSecrets, clearSecrets, setConfig, clearHalt, summary, saveRule, deleteRule, selectRule, ruleFromText, runBacktest, _marketOpen: marketOpen, _state: () => st };
