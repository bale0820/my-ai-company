import React, { useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const KIND_OPTS = [
  ['price', '현재가'], ['sma', 'n일 평균선'], ['rsi', 'RSI'], ['chg', 'n일 등락 %'], ['high', 'n일 최고가'], ['low', 'n일 최저가'],
  ['down', '연속 하락 일수'], ['up', '연속 상승 일수'], ['pnl', '보유 수익률 %'], ['num', '숫자'],
];
const OP_OPTS = [['<', '보다 작음 <'], ['>', '보다 큼 >'], ['<=', '이하 ≤'], ['>=', '이상 ≥'], ['cross_up', '위로 돌파'], ['cross_down', '아래로 돌파']];
const NEEDS_N = ['sma', 'chg', 'high', 'low', 'rsi'];
const blankCond = () => ({ left: { k: 'rsi', n: 14 }, op: '<', right: { k: 'num', v: 30 } });
const pct = (r) => (r == null ? '-' : `${r >= 0 ? '+' : ''}${(r * 100).toFixed(1)}%`);
const tone = (n) => (n > 0 ? '#ef4444' : n < 0 ? '#3b82f6' : undefined);
const dfmt = (d) => (d && d.length === 8 ? `${d.slice(2, 4)}.${d.slice(4, 6)}.${d.slice(6)}` : d);

function ValuePick({ v, side, onChange }) {
  return (
    <span className="rl-val">
      <select value={v.k} onChange={(e) => { const k = e.target.value; onChange(k === 'num' ? { k, v: 30 } : NEEDS_N.includes(k) ? { k, n: k === 'rsi' ? 14 : 20 } : { k }); }}>
        {KIND_OPTS.filter(([k]) => k !== 'pnl' || side === 'sell').map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      {v.k === 'num' && <input type="number" value={v.v} onChange={(e) => onChange({ ...v, v: e.target.value })} style={{ width: 70 }} />}
      {NEEDS_N.includes(v.k) && <><input type="number" value={v.n} onChange={(e) => onChange({ ...v, n: e.target.value })} style={{ width: 52 }} /><span className="muted">일</span></>}
    </span>
  );
}

function SideEditor({ title, side, value, onChange }) {
  const set = (conds) => onChange({ ...value, conds });
  return (
    <div className="rl-side">
      <div className="spread">
        <b>{title}</b>
        <select value={value.mode} onChange={(e) => onChange({ ...value, mode: e.target.value })}>
          <option value="all">모두 맞으면</option>
          <option value="any">하나라도 맞으면</option>
        </select>
      </div>
      {value.conds.length === 0 && <div className="muted small">조건 없음{side === 'sell' ? ' — 🛡️ 손절·익절로만 팔아요' : ''}</div>}
      {value.conds.map((c, i) => (
        <div key={i} className="rl-cond">
          <ValuePick v={c.left} side={side} onChange={(left) => set(value.conds.map((x, k) => (k === i ? { ...x, left } : x)))} />
          <select value={c.op} onChange={(e) => set(value.conds.map((x, k) => (k === i ? { ...x, op: e.target.value } : x)))}>
            {OP_OPTS.map(([o, l]) => <option key={o} value={o}>{l}</option>)}
          </select>
          <ValuePick v={c.right} side={side} onChange={(right) => set(value.conds.map((x, k) => (k === i ? { ...x, right } : x)))} />
          <button className="link small" onClick={() => set(value.conds.filter((_, k) => k !== i))}>✕</button>
        </div>
      ))}
      {value.conds.length < 8 && <button className="ghost small" onClick={() => set([...value.conds, side === 'sell' ? { left: { k: 'pnl' }, op: '>=', right: { k: 'num', v: 5 } } : blankCond()])}>➕ 조건 추가</button>}
    </div>
  );
}

function Curve({ curve, capital }) {
  if (!curve?.length) return null;
  const w = 600, h = 140;
  const vs = curve.flatMap((p) => [p.v, p.bh]);
  const lo = Math.min(...vs, capital), hi = Math.max(...vs, capital);
  const x = (i) => (i / (curve.length - 1 || 1)) * w;
  const y = (v) => h - ((v - lo) / (hi - lo || 1)) * (h - 8) - 4;
  const line = (key) => curve.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join(' ');
  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: h }}>
        <line x1="0" x2={w} y1={y(capital)} y2={y(capital)} stroke="#475569" strokeDasharray="4 4" />
        <path d={line('bh')} fill="none" stroke="#64748b" strokeWidth="1.5" />
        <path d={line('v')} fill="none" stroke="#f59e0b" strokeWidth="2.2" />
      </svg>
      <div className="small muted"><span style={{ color: '#f59e0b' }}>━ 이 규칙</span> · <span>━ 그냥 사서 들고 있기</span> · ┄ 시작 금액 · {dfmt(curve[0].d)} ~ {dfmt(curve[curve.length - 1].d)}</div>
    </div>
  );
}

// 🧩 규칙 만들기 · 💬 말로 만들기 · 🧪 백테스트
export default function RuleLab({ s, agents = [], onChanged, flash }) {
  const [edit, setEdit] = useState(null); // 편집 중인 규칙
  const [nl, setNl] = useState('');
  const [nlAgent, setNlAgent] = useState('');
  const [nlNote, setNlNote] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [bt, setBt] = useState(null);
  const [btSym, setBtSym] = useState('0');
  const [btCoin, setBtCoin] = useState('KRW-BTC');
  const [btDays, setBtDays] = useState(365);
  const cur = s.rules.find((r) => r.id === s.ruleId);

  async function act(label, fn) {
    setBusy(label); setErr('');
    try { return await fn(); } catch (e) { setErr(cleanError(e)); } finally { setBusy(''); }
  }
  async function runBt(rule) {
    const symbol = btSym === 'coin' ? { market: 'COIN', code: btCoin.toUpperCase(), name: btCoin.toUpperCase() } : s.symbols[Number(btSym)];
    const r = await act('bt', () => api.autotrade.backtest(rule.id && !edit ? { ruleId: rule.id, symbol, days: btDays } : { rule, symbol, days: btDays }));
    if (r) setBt(r);
  }

  return (
    <div className="card small rl-wrap" style={{ marginTop: 10 }}>
      <div className="spread"><b>🧩 매매 규칙</b><span className="muted">지금 쓰는 규칙: <b>{cur?.name || '-'}</b></span></div>
      {err && <div className="sync-error small" style={{ marginTop: 6 }}>⚠️ {err}</div>}

      <div className="rl-list">
        {s.rules.map((r) => (
          <div key={r.id} className={`rl-item ${r.id === s.ruleId ? 'on' : ''}`}>
            <div className="spread">
              <b>{r.name}</b>
              <span className="row" style={{ gap: 4 }}>
                {r.id === s.ruleId ? <span className="badge">✅ 사용 중</span> : <button className="ghost small" disabled={s.running || !!busy} onClick={() => act('sel', async () => { await api.autotrade.selectRule(r.id); await onChanged(); flash?.(`🧩 「${r.name}」 규칙으로 바꿨어요`); })}>이걸로 쓰기</button>}
                <button className="ghost small" disabled={!!busy} onClick={() => { setEdit(JSON.parse(JSON.stringify({ ...r, id: r.preset ? undefined : r.id, name: r.preset ? `${r.name.replace(/^\S+\s/, '')} (내 버전)` : r.name }))); setBt(null); }}>{r.preset ? '복사해서 고치기' : '고치기'}</button>
                <button className="ghost small" disabled={!!busy} onClick={() => { setEdit(null); runBt(r); }}>🧪 백테스트</button>
                {!r.preset && <button className="link small" disabled={s.running && r.id === s.ruleId} onClick={() => { if (confirm(`「${r.name}」 규칙을 지울까요?`)) act('del', async () => { await api.autotrade.deleteRule(r.id); await onChanged(); }); }}>지우기</button>}
              </span>
            </div>
            <div className="muted small" style={{ whiteSpace: 'pre-line' }}>{r.note ? r.note + '\n' : ''}{r.text}</div>
          </div>
        ))}
      </div>

      <div className="rl-make">
        <b>💬 말로 만들기</b>
        <div className="row" style={{ gap: 6, marginTop: 6 }}>
          <input style={{ flex: 1 }} placeholder="예: 3일 연속 떨어지고 RSI 35 아래면 사고, 5% 오르거나 20일선 아래로 가면 팔아" value={nl} onChange={(e) => setNl(e.target.value)} />
          <select value={nlAgent} onChange={(e) => setNlAgent(e.target.value)}>
            <option value="">바꿔 줄 직원</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <button disabled={!nl.trim() || !nlAgent || !!busy} onClick={async () => {
            const r = await act('nl', () => api.autotrade.ruleFromText(nl, nlAgent));
            if (r) { setEdit(r.rule); setNlNote(r.unsupported); setBt(null); }
          }}>{busy === 'nl' ? '⏳ 바꾸는 중...' : '🪄 규칙으로 바꾸기'}</button>
        </div>
        <div className="hint">AI가 만든 규칙은 바로 쓰지 않고 아래 조립기에 먼저 보여 줘요. 확인하고 🧪 백테스트한 뒤 저장하세요.</div>
        {!edit && <button className="ghost small" style={{ marginTop: 6 }} onClick={() => { setEdit({ name: '내 규칙', note: '', buy: { mode: 'all', conds: [blankCond()] }, sell: { mode: 'any', conds: [] } }); setNlNote(''); setBt(null); }}>🧩 직접 조립하기</button>}
      </div>

      {edit && (
        <div className="rl-editor">
          <div className="row" style={{ gap: 6 }}>
            <input style={{ flex: 1 }} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="규칙 이름" />
            <input style={{ flex: 2 }} value={edit.note || ''} onChange={(e) => setEdit({ ...edit, note: e.target.value })} placeholder="한 줄 설명 (선택)" />
          </div>
          {nlNote && <div className="hint warn-text">⚠️ 형식으로 못 바꾼 부분: {nlNote}</div>}
          <div className="rl-sides">
            <SideEditor title="🔴 살 때 (보유 안 할 때)" side="buy" value={edit.buy} onChange={(buy) => setEdit({ ...edit, buy })} />
            <SideEditor title="🔵 팔 때 (보유 중일 때)" side="sell" value={edit.sell} onChange={(sell) => setEdit({ ...edit, sell })} />
          </div>
          <div className="hint">하루 한 번 종가 기준이에요. 🛡️ 손절({Math.round(s.settings.stopLoss * 100)}%)·익절({Math.round(s.settings.takeProfit * 100)}%)은 규칙과 상관없이 항상 걸려요.</div>
          <div className="row" style={{ gap: 6, marginTop: 6 }}>
            <button className="ghost" disabled={!!busy} onClick={() => runBt(edit)}>{busy === 'bt' ? '⏳ 계산 중...' : '🧪 백테스트'}</button>
            <button disabled={!!busy} onClick={() => act('save', async () => { const r = await api.autotrade.saveRule(edit); await onChanged(); setEdit(null); setNlNote(''); flash?.(`💾 「${r.rule.name}」 저장했어요`); })}>💾 저장</button>
            <button className="link" onClick={() => { setEdit(null); setNlNote(''); }}>취소</button>
          </div>
        </div>
      )}

      <div className="rl-bt-opts row" style={{ gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
        <b>🧪 백테스트 대상</b>
        <select value={btSym} onChange={(e) => setBtSym(e.target.value)}>
          {s.symbols.map((x, i) => <option key={i} value={String(i)}>{x.market === 'US' ? '🇺🇸' : '🇰🇷'} {x.name || x.code}</option>)}
          <option value="coin">🪙 코인 (키 없이)</option>
        </select>
        {btSym === 'coin' && <input style={{ width: 100 }} value={btCoin} onChange={(e) => setBtCoin(e.target.value)} />}
        <select value={btDays} onChange={(e) => setBtDays(Number(e.target.value))}>
          <option value={180}>최근 6개월</option><option value={365}>최근 1년</option><option value={730}>최근 2년</option><option value={1000}>최근 약 3년</option>
        </select>
        <span className="muted">주식은 저장한 증권사 키로 과거 시세를 받아요 (주문 없음)</span>
      </div>

      {bt && (
        <div className="rl-result">
          <div className="spread"><b>📊 {bt.rule.name} · {bt.symbol.name || bt.symbol.code} · {bt.days}일 · 시작 {bt.symbol.market === 'US' ? '$' + bt.capital.toLocaleString() : bt.capital.toLocaleString() + '원'}</b><button className="link small" onClick={() => setBt(null)}>닫기</button></div>
          <div className="rl-kpis">
            <div><span>이 규칙</span><b style={{ color: tone(bt.ret) }}>{pct(bt.ret)}</b></div>
            <div><span>그냥 들고 있기</span><b style={{ color: tone(bt.buyHold) }}>{pct(bt.buyHold)}</b></div>
            <div><span>최대 하락폭</span><b style={{ color: '#3b82f6' }}>{pct(bt.mdd)}</b></div>
            <div><span>승률</span><b>{bt.winRate == null ? '-' : `${Math.round(bt.winRate * 100)}%`}</b></div>
            <div><span>거래</span><b>{bt.trades}번</b></div>
          </div>
          <div className="hint">{bt.ret > bt.buyHold ? '✅ 그냥 들고 있는 것보다 나았어요.' : '⚠️ 그냥 사서 들고 있는 것보다 못했어요.'} {bt.mdd < -0.2 ? '중간에 크게(20% 넘게) 빠진 적이 있어요.' : ''}{bt.trades < 4 ? ' 거래가 적어서 결과를 믿기 어려워요.' : ''}{bt.tooPricey ? ` 주가가 시작 금액보다 비싸서 ${bt.tooPricey}번 못 샀어요.` : ''}</div>
          <Curve curve={bt.curve} capital={bt.capital} />
          <details style={{ marginTop: 6 }}>
            <summary className="small">거래 내역 ({bt.list.length})</summary>
            {bt.list.map((t, i) => (
              <div key={i} className="small">{dfmt(t.d)} {t.side === 'buy' ? '🔴 매수' : '🔵 매도'} {t.price.toLocaleString(undefined, { maximumFractionDigits: 2 })} × {+t.qty.toFixed(6)}
                {t.ret != null && <b style={{ color: tone(t.ret) }}> {pct(t.ret)}</b>} <span className="muted">— {t.reason}</span></div>
            ))}
          </details>
          <p className="hint">신호가 난 다음 날 종가에 샀다고 계산해요 (미래 정보 안 씀). 수수료·세금·미끄러짐을 대략 빼요. 과거 결과가 앞으로의 수익을 보장하지 않아요.</p>
        </div>
      )}
    </div>
  );
}
