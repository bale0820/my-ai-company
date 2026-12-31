// 🧩 매매 규칙: 사람이 조립하거나 말로 만든 규칙을 검사·평가·백테스트한다
//   규칙 = { name, buy: { mode: 'all'|'any', conds: [...] }, sell: { mode, conds } }
//   조건 = { left: 값, op: '<'|'>'|'<='|'>='|'cross_up'|'cross_down', right: 값 }
//   값   = { k: 'price' } 현재가(종가)
//          { k: 'sma', n } n일 평균선   { k: 'rsi', n } RSI(기본 14)
//          { k: 'chg', n } n일 전 대비 등락 %   { k: 'high', n } / { k: 'low', n } 직전 n일 최고·최저 종가
//          { k: 'down', } / { k: 'up' } 연속 하락·상승 일수   { k: 'pnl' } 보유 수익률 % (팔기 조건에서만)
//          { k: 'num', v } 숫자
const OPS = ['<', '>', '<=', '>=', 'cross_up', 'cross_down'];
const KINDS = ['price', 'sma', 'rsi', 'chg', 'high', 'low', 'down', 'up', 'pnl', 'num'];
const LABEL = { price: '현재가', sma: '일 평균선', rsi: 'RSI', chg: '일 등락 %', high: '일 최고가', low: '일 최저가', down: '연속 하락 일수', up: '연속 상승 일수', pnl: '보유 수익률 %', num: '' };

function fixValue(v, side) {
  if (!v || !KINDS.includes(v.k)) throw new Error('값의 종류가 이상해요');
  if (v.k === 'pnl' && side !== 'sell') throw new Error('보유 수익률은 팔기 조건에서만 쓸 수 있어요');
  if (v.k === 'num') { const x = Number(v.v); if (!Number.isFinite(x)) throw new Error('숫자가 이상해요'); return { k: 'num', v: x }; }
  if (['sma', 'chg', 'high', 'low'].includes(v.k)) { const n = Math.round(Number(v.n)); if (!(n >= 1 && n <= 250)) throw new Error('기간은 1~250일'); return { k: v.k, n }; }
  if (v.k === 'rsi') { const n = Math.round(Number(v.n) || 14); if (!(n >= 2 && n <= 100)) throw new Error('RSI 기간은 2~100'); return { k: 'rsi', n }; }
  return { k: v.k };
}
function validate(rule) {
  if (!rule || typeof rule !== 'object') throw new Error('규칙이 비었어요');
  const out = { id: String(rule.id || '').slice(0, 40) || undefined, name: String(rule.name || '').trim().slice(0, 40) || '내 규칙', note: String(rule.note || '').slice(0, 300) };
  for (const side of ['buy', 'sell']) {
    const s = rule[side] || {};
    const conds = Array.isArray(s.conds) ? s.conds : [];
    if (side === 'buy' && !conds.length) throw new Error('사기 조건을 하나 이상 넣어 주세요');
    if (conds.length > 8) throw new Error('조건은 8개까지');
    out[side] = {
      mode: s.mode === 'any' ? 'any' : 'all',
      conds: conds.map((c) => {
        if (!OPS.includes(c.op)) throw new Error('비교 방법이 이상해요');
        const left = fixValue(c.left, side), right = fixValue(c.right, side);
        if (c.op.startsWith('cross') && (left.k === 'num' && right.k === 'num')) throw new Error('돌파 조건은 숫자끼리 못 해요');
        return { left, op: c.op, right };
      }),
    };
  }
  return out;
}

// ── 계산 (closes: 오래된 것 → 최신, i: 오늘 위치) ──
function value(v, closes, i, ctx) {
  switch (v.k) {
    case 'num': return v.v;
    case 'price': return closes[i];
    case 'sma': { if (i + 1 < v.n) return null; let s = 0; for (let j = i - v.n + 1; j <= i; j++) s += closes[j]; return s / v.n; }
    case 'rsi': {
      const n = v.n || 14;
      if (i < n) return null;
      let up = 0, down = 0;
      for (let j = i - n + 1; j <= i; j++) { const d = closes[j] - closes[j - 1]; if (d > 0) up += d; else down -= d; }
      return down === 0 ? 100 : 100 - 100 / (1 + up / down);
    }
    case 'chg': return i >= v.n ? (closes[i] / closes[i - v.n] - 1) * 100 : null;
    case 'high': { if (i < v.n) return null; let m = -Infinity; for (let j = i - v.n; j < i; j++) m = Math.max(m, closes[j]); return m; }
    case 'low': { if (i < v.n) return null; let m = Infinity; for (let j = i - v.n; j < i; j++) m = Math.min(m, closes[j]); return m; }
    case 'down': case 'up': { let c = 0; for (let j = i; j > 0; j--) { const d = closes[j] - closes[j - 1]; if (v.k === 'down' ? d < 0 : d > 0) c++; else break; } return c; }
    case 'pnl': return ctx?.avg ? (closes[i] / ctx.avg - 1) * 100 : null;
    default: return null;
  }
}
function test(c, closes, i, ctx) {
  const a = value(c.left, closes, i, ctx), b = value(c.right, closes, i, ctx);
  if (a == null || b == null) return false;
  switch (c.op) {
    case '<': return a < b;
    case '>': return a > b;
    case '<=': return a <= b;
    case '>=': return a >= b;
    case 'cross_up': case 'cross_down': {
      if (i < 1) return false;
      const pa = value(c.left, closes, i - 1, ctx), pb = value(c.right, closes, i - 1, ctx);
      if (pa == null || pb == null) return false;
      return c.op === 'cross_up' ? pa <= pb && a > b : pa >= pb && a < b;
    }
    default: return false;
  }
}
// 조건이 맞으면 이유 문장을, 아니면 null
function check(side, closes, i = closes.length - 1, ctx) {
  if (!side?.conds?.length) return null;
  const hits = side.conds.map((c) => test(c, closes, i, ctx));
  const ok = side.mode === 'any' ? hits.some(Boolean) : hits.every(Boolean);
  if (!ok) return null;
  return side.conds.filter((_, k) => hits[k]).map(describeCond).join(side.mode === 'any' ? ' 또는 ' : ' 그리고 ');
}

// ── 사람이 읽는 문장 ──
function describeValue(v) {
  if (v.k === 'num') return String(v.v);
  if (['sma', 'chg', 'high', 'low'].includes(v.k)) return `${v.n}${LABEL[v.k]}`;
  if (v.k === 'rsi') return v.n && v.n !== 14 ? `RSI(${v.n})` : 'RSI';
  return LABEL[v.k];
}
const OP_TXT = { '<': '<', '>': '>', '<=': '≤', '>=': '≥', cross_up: '위로 돌파', cross_down: '아래로 돌파' };
function describeCond(c) {
  return c.op.startsWith('cross') ? `${describeValue(c.left)}이 ${describeValue(c.right)}을 ${OP_TXT[c.op]}` : `${describeValue(c.left)} ${OP_TXT[c.op]} ${describeValue(c.right)}`;
}
function describe(rule) {
  const side = (s, w) => (s?.conds?.length ? `${w}: ${s.conds.map(describeCond).join(s.mode === 'any' ? ' 또는 ' : ' 그리고 ')}` : `${w}: (없음 — 손절·익절만)`);
  return `${side(rule.buy, '사기')}\n${side(rule.sell, '팔기')}`;
}
// 규칙이 필요로 하는 최소 일수
function lookback(rule) {
  let m = 2;
  for (const side of [rule.buy, rule.sell]) for (const c of side?.conds || []) for (const v of [c.left, c.right]) m = Math.max(m, (v.n || (v.k === 'rsi' ? 14 : 0)) + 2);
  return m;
}

// ── 기본 규칙 ──
const N = (v) => ({ k: 'num', v });
const PRESETS = [
  { id: 'preset-golden', name: '📏 골든크로스 + RSI (기본)', note: '오르기 시작할 때 사고, 꺾이거나 과열되면 판다',
    buy: { mode: 'all', conds: [{ left: { k: 'sma', n: 5 }, op: 'cross_up', right: { k: 'sma', n: 20 } }, { left: { k: 'rsi', n: 14 }, op: '<', right: N(70) }] },
    sell: { mode: 'any', conds: [{ left: { k: 'sma', n: 5 }, op: 'cross_down', right: { k: 'sma', n: 20 } }, { left: { k: 'rsi', n: 14 }, op: '>', right: N(75) }] } },
  { id: 'preset-rsi', name: '🔄 RSI 역추세', note: '많이 떨어졌을 때 사고 많이 오르면 판다',
    buy: { mode: 'all', conds: [{ left: { k: 'rsi', n: 14 }, op: '<', right: N(30) }] },
    sell: { mode: 'any', conds: [{ left: { k: 'rsi', n: 14 }, op: '>', right: N(65) }] } },
  { id: 'preset-breakout', name: '🚀 20일 신고가 돌파', note: '최근 20일 최고가를 넘으면 사고, 10일 최저가 아래로 가면 판다',
    buy: { mode: 'all', conds: [{ left: { k: 'price' }, op: '>', right: { k: 'high', n: 20 } }] },
    sell: { mode: 'any', conds: [{ left: { k: 'price' }, op: '<', right: { k: 'low', n: 10 } }] } },
  { id: 'preset-dip', name: '🛒 3일 연속 하락 매수', note: '3일 연속 떨어지면 사고 5% 오르면 판다',
    buy: { mode: 'all', conds: [{ left: { k: 'down' }, op: '>=', right: N(3) }] },
    sell: { mode: 'any', conds: [{ left: { k: 'pnl' }, op: '>=', right: N(5) }] } },
];

// ── 백테스트: 하루 한 번, 종가에 신호 → 다음 날 종가에 체결 (미래 정보를 안 쓰게) ──
function backtest(rule, bars, { capital = 10000000, fee = 0.00015, tax = 0.0018, slip = 0.001, stopLoss = 0.07, takeProfit = 0.15, fractional = false } = {}) {
  const closes = bars.map((b) => b.c);
  const need = lookback(rule);
  if (closes.length < need + 5) throw new Error(`과거 시세가 부족해요 (${closes.length}일, 최소 ${need + 5}일)`);
  let cash = capital, qty = 0, avg = 0, pending = null, peak = capital, mdd = 0, tooPricey = 0;
  const trades = [], curve = [];
  for (let i = need; i < closes.length; i++) {
    const px = closes[i];
    if (pending) {
      if (pending.side === 'buy') {
        const fill = px * (1 + slip);
        const raw = cash / (fill * (1 + fee));
        const q = fractional ? Math.floor(raw * 1e8) / 1e8 : Math.floor(raw);
        if (q > 0) { cash -= q * fill * (1 + fee); qty = q; avg = fill; trades.push({ d: bars[i].d, side: 'buy', price: fill, qty: q, reason: pending.reason }); } else tooPricey++;
      } else if (qty > 0) {
        const fill = px * (1 - slip);
        const gross = qty * fill;
        cash += gross * (1 - fee - tax);
        trades.push({ d: bars[i].d, side: 'sell', price: fill, qty, reason: pending.reason, pnl: gross * (1 - fee - tax) - qty * avg * (1 + fee), ret: fill * (1 - fee - tax) / (avg * (1 + fee)) - 1 });
        qty = 0; avg = 0;
      }
      pending = null;
    }
    // 오늘 종가 기준 신호 → 내일 체결
    if (qty > 0) {
      const r = px / avg - 1;
      if (stopLoss && r <= -stopLoss) pending = { side: 'sell', reason: `손절 ${Math.round(stopLoss * 100)}%` };
      else if (takeProfit && r >= takeProfit) pending = { side: 'sell', reason: `익절 ${Math.round(takeProfit * 100)}%` };
      else { const why = check(rule.sell, closes, i, { avg }); if (why) pending = { side: 'sell', reason: why }; }
    } else {
      const why = check(rule.buy, closes, i, null);
      if (why) pending = { side: 'buy', reason: why };
    }
    const eq = cash + qty * px;
    peak = Math.max(peak, eq);
    mdd = Math.min(mdd, eq / peak - 1);
    curve.push({ d: bars[i].d, v: Math.round(eq), bh: Math.round(capital * px / closes[need]) });
  }
  const end = curve[curve.length - 1].v;
  const sells = trades.filter((t) => t.side === 'sell');
  return {
    from: bars[need].d, to: bars[bars.length - 1].d, days: curve.length,
    ret: end / capital - 1, buyHold: closes[closes.length - 1] / closes[need] - 1, mdd,
    trades: trades.length, sells: sells.length, winRate: sells.length ? sells.filter((t) => t.pnl > 0).length / sells.length : null,
    holding: qty > 0, end, capital, tooPricey,
    curve: curve.length > 400 ? curve.filter((_, k) => k % Math.ceil(curve.length / 400) === 0 || k === curve.length - 1) : curve,
    list: trades.slice(-60).reverse(),
  };
}

// ── 말로 만들기: AI에게 줄 설명서 ──
const NL_PROMPT = (text) => `사용자가 말로 설명한 주식 매매 규칙을 아래 JSON 형식으로 바꿔라. JSON만 출력한다.
형식:
{"name":"짧은 이름","note":"한 줄 설명","buy":{"mode":"all|any","conds":[조건...]},"sell":{"mode":"all|any","conds":[조건...]},"unsupported":"형식으로 못 바꾼 부분(없으면 빈 문자열)"}
조건: {"left":값,"op":"<|>|<=|>=|cross_up|cross_down","right":값}
값 종류:
- {"k":"price"} 현재가(종가)
- {"k":"sma","n":5} n일 평균선
- {"k":"rsi","n":14} RSI
- {"k":"chg","n":5} n일 전 대비 등락률(%)
- {"k":"high","n":20} / {"k":"low","n":20} 직전 n일 최고·최저 종가
- {"k":"down"} / {"k":"up"} 연속 하락·상승 일수
- {"k":"pnl"} 보유 수익률(%) — sell 조건에서만
- {"k":"num","v":30} 숫자
"all"은 모두 만족, "any"는 하나라도 만족. 하루 한 번 종가 기준. 손절·익절 %는 별도 설정이 있으니, 사용자가 손절/익절을 말하면 pnl 조건으로 넣는다(예: "5% 오르면 팔아" → pnl >= 5, "3% 떨어지면 팔아" → pnl <= -3).
예: "5일선이 20일선 뚫으면 사고 RSI 75 넘으면 팔아" → {"name":"골든크로스","note":"","buy":{"mode":"all","conds":[{"left":{"k":"sma","n":5},"op":"cross_up","right":{"k":"sma","n":20}}]},"sell":{"mode":"any","conds":[{"left":{"k":"rsi","n":14},"op":">","right":{"k":"num","v":75}}]},"unsupported":""}
뉴스·재무제표·거래량·분봉처럼 형식에 없는 것은 넣지 말고 unsupported에 적는다.

사용자 설명: ${String(text).slice(0, 1000)}`;
function parseNL(text) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) throw new Error('AI 답에서 규칙을 찾지 못했어요. 조금 더 구체적으로 써 보세요');
  let j;
  try { j = JSON.parse(m[0]); } catch { throw new Error('AI 답을 읽지 못했어요. 다시 시도해 보세요'); }
  const rule = validate(j);
  return { rule, unsupported: String(j.unsupported || '').slice(0, 300) };
}

module.exports = { validate, check, value, describe, describeCond, lookback, backtest, PRESETS, NL_PROMPT, parseNL, KINDS, OPS, LABEL };
