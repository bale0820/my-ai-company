import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const won = (n) => (n == null || Number.isNaN(n) ? '-' : `${Math.round(n).toLocaleString()}원`);
const pct = (r) => (r == null ? '-' : `${r >= 0 ? '+' : ''}${(r * 100).toFixed(2)}%`);
const tone = (n) => (n > 0 ? '#ef4444' : n < 0 ? '#3b82f6' : undefined); // 한국식: 오르면 빨강, 내리면 파랑
const time = (t) => new Date(t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function Curve({ points, capital }) {
  if (!points || points.length < 2) return <div className="muted small" style={{ height: 60, display: 'flex', alignItems: 'center' }}>그래프는 5분마다 한 점씩 쌓여요</div>;
  const w = 320, h = 60;
  const vs = points.map((p) => p.v);
  const lo = Math.min(...vs, capital), hi = Math.max(...vs, capital);
  const y = (v) => h - ((v - lo) / (hi - lo || 1)) * (h - 4) - 2;
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${(i / (points.length - 1)) * w},${y(p.v)}`).join(' ');
  const last = vs[vs.length - 1];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: h }}>
      <line x1="0" x2={w} y1={y(capital)} y2={y(capital)} stroke="#64748b" strokeDasharray="4 4" strokeWidth="1" />
      <path d={d} fill="none" stroke={tone(last - capital) || '#94a3b8'} strokeWidth="2" />
    </svg>
  );
}

// 📈 모의투자: 실제 시세(업비트)로 부서별 가상 계좌 운용 — 실제 주문은 절대 안 나감
export default function Trading({ departments = [], flash }) {
  const [s, setS] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState('');
  const [addDept, setAddDept] = useState('');
  const [addStrat, setAddStrat] = useState('rule');
  const [showSet, setShowSet] = useState(false);
  const [setForm, setSetForm] = useState(null);

  async function load() { try { setS(await api.trade.summary()); } catch (e) { setErr(cleanError(e)); } }
  useEffect(() => {
    load();
    const off = api.on('papertrade-changed', load);
    return () => off?.();
  }, []);
  async function act(label, fn) {
    setBusy(label); setErr('');
    try { const r = await fn(); if (r?.accounts) setS(r); else await load(); } catch (e) { setErr(cleanError(e)); } finally { setBusy(''); }
  }
  if (!s) return <div className="card small">⏳ 불러오는 중...</div>;
  const free = departments.filter((d) => !s.accounts.find((a) => a.deptId === d.id));
  const total = s.accounts.reduce((x, a) => x + a.pnl, 0);

  return (
    <div className="trade-wrap">
      <div className="card small">
        <div className="spread" style={{ flexWrap: 'wrap', gap: 6 }}>
          <div>
            <b>📈 모의투자</b> <span className="muted">· 실제 시세(업비트) · 가상 돈 · 실제 주문 없음</span>
            <div className="muted">{s.running ? `🟢 돌아가는 중 · 마지막 시세 ${s.lastTick ? time(s.lastTick) : '-'}` : '⚪ 멈춤'} · 회사 전체 손익 <b style={{ color: tone(total) }}>{won(total)}</b></div>
          </div>
          <span className="row" style={{ gap: 4 }}>
            <button className="ghost small" onClick={() => { setShowSet(!showSet); setSetForm({ ...s.settings, markets: s.settings.markets.join(', ') }); }}>⚙️ 규칙</button>
            <button className="ghost small" disabled={!!busy} onClick={() => act('tick', api.trade.tick)}>🔄 지금 시세</button>
            {s.running
              ? <button disabled={!!busy} onClick={() => act('stop', api.trade.stop)}>⏸ 멈추기</button>
              : <button disabled={!!busy || !s.accounts.length} onClick={() => act('start', api.trade.start)}>▶ 시작</button>}
          </span>
        </div>
        {s.error && <div className="sync-error small" style={{ marginTop: 6 }}>⚠️ {s.error} (인터넷 연결을 확인하세요)</div>}
        {err && <div className="sync-error small" style={{ marginTop: 6 }}>⚠️ {err}</div>}
        {Object.keys(s.prices || {}).length > 0 && (
          <div className="row" style={{ gap: 12, flexWrap: 'wrap', marginTop: 6 }}>
            {Object.entries(s.prices).map(([m, p]) => <span key={m}>{m.replace('KRW-', '')} <b>{won(p.price)}</b> <span style={{ color: tone(p.change) }}>{pct(p.change)}</span></span>)}
          </div>
        )}
        {showSet && setForm && (
          <div className="trade-set" style={{ marginTop: 8 }}>
            <label>시작 자금 <input type="number" value={setForm.capital} onChange={(e) => setSetForm({ ...setForm, capital: e.target.value })} /></label>
            <label>종목 (최대 10개) <input value={setForm.markets} onChange={(e) => setSetForm({ ...setForm, markets: e.target.value })} /></label>
            <label>한 종목 최대 비중 % <input type="number" value={Math.round(setForm.maxWeight * 100)} onChange={(e) => setSetForm({ ...setForm, maxWeight: e.target.value / 100 })} /></label>
            <label>손절 % <input type="number" value={Math.round(setForm.stopLoss * 100)} onChange={(e) => setSetForm({ ...setForm, stopLoss: e.target.value / 100 })} /></label>
            <label>🧠 AI 판단 주기(분, 최소 15) <input type="number" value={setForm.aiMinutes} onChange={(e) => setSetForm({ ...setForm, aiMinutes: e.target.value })} /></label>
            <button onClick={() => act('set', () => api.trade.settings({ ...setForm, markets: setForm.markets.split(/[,\s]+/).filter(Boolean).map((x) => (x.startsWith('KRW-') ? x : 'KRW-' + x).toUpperCase()) }))}>저장</button>
            <p className="hint">시작 자금은 새로 만들거나 🧹 초기화한 계좌부터 적용돼요. 수수료 0.05%·미끄러짐 0.1%를 매번 빼요.</p>
          </div>
        )}
      </div>

      <div className="card small" style={{ marginTop: 10 }}>
        <b>🏆 부서 순위</b>
        {s.accounts.length === 0 && <p className="hint">아래에서 부서에 가상 계좌를 만들어 주세요.</p>}
        <table className="trade-table" style={{ width: '100%', marginTop: 6 }}>
          {s.accounts.length > 0 && <thead><tr><th>순위</th><th>부서</th><th>전략</th><th>총자산</th><th>손익</th><th>수익률</th><th>승률</th><th>거래</th><th></th></tr></thead>}
          <tbody>
            {s.accounts.map((a, i) => (
              <React.Fragment key={a.deptId}>
                <tr onClick={() => setOpen(open === a.deptId ? '' : a.deptId)} style={{ cursor: 'pointer', opacity: a.on ? 1 : 0.5 }}>
                  <td>{['🥇', '🥈', '🥉'][i] || i + 1}</td>
                  <td>{a.name}</td>
                  <td>{a.strategy === 'ai' ? '🧠 AI' : '📏 규칙'}</td>
                  <td>{won(a.equity)}</td>
                  <td style={{ color: tone(a.pnl) }}>{won(a.pnl)}</td>
                  <td style={{ color: tone(a.ret) }}>{pct(a.ret)}</td>
                  <td>{a.winRate == null ? '-' : `${Math.round(a.winRate * 100)}%`}</td>
                  <td>{a.trades}</td>
                  <td>{open === a.deptId ? '▲' : '▼'}</td>
                </tr>
                {open === a.deptId && (
                  <tr><td colSpan={9}>
                    <div className="trade-detail">
                      <Curve points={a.curve} capital={a.capital} />
                      <div className="row" style={{ gap: 4, flexWrap: 'wrap', margin: '6px 0' }}>
                        <button className="ghost small" onClick={() => act('s', () => api.trade.set(a.deptId, { strategy: a.strategy === 'ai' ? 'rule' : 'ai' }))}>{a.strategy === 'ai' ? '📏 규칙으로 바꾸기' : '🧠 AI로 바꾸기'}</button>
                        <button className="ghost small" onClick={() => act('o', () => api.trade.set(a.deptId, { on: !a.on }))}>{a.on ? '⏸ 이 부서 쉬기' : '▶ 이 부서 다시'}</button>
                        <button className="ghost small" onClick={() => { if (confirm(`${a.name} 계좌를 시작 자금으로 되돌릴까요?`)) act('r', () => api.trade.reset(a.deptId)); }}>🧹 초기화</button>
                        <button className="ghost small" onClick={() => { if (confirm(`${a.name} 계좌를 삭제할까요?`)) act('d', () => api.trade.remove(a.deptId)); }}>🗑 삭제</button>
                      </div>
                      <div>현금 {won(a.cash)} · 낸 수수료 {won(a.fees)}</div>
                      {a.comment && <div className="hint">🧠 {time(a.comment.t)} 판단: {a.comment.text}</div>}
                      {a.positions.length > 0 && <div style={{ marginTop: 4 }}><b>보유</b> {a.positions.map((p) => <span key={p.market} style={{ marginRight: 10 }}>{p.market.replace('KRW-', '')} 평단 {won(p.avg)} <span style={{ color: tone(p.ret) }}>{pct(p.ret)}</span></span>)}</div>}
                      <div style={{ marginTop: 4 }}><b>최근 거래</b></div>
                      {a.recent.length === 0 && <div className="muted">아직 거래가 없어요. 신호가 오면 사고팔아요.</div>}
                      {a.recent.map((t, k) => (
                        <div key={k} className="small">
                          {time(t.t)} {t.side === 'buy' ? '🔴 매수' : '🔵 매도'} {t.market.replace('KRW-', '')} {won(t.krw)}
                          {t.pnl != null && <span style={{ color: tone(t.pnl) }}> ({won(t.pnl)})</span>} <span className="muted">— {t.reason}</span>
                        </div>
                      ))}
                    </div>
                  </td></tr>
                )}
              </React.Fragment>
            ))}
          </tbody>
        </table>
        {free.length > 0 && (
          <div className="row" style={{ gap: 6, marginTop: 10 }}>
            <select value={addDept} onChange={(e) => setAddDept(e.target.value)}>
              <option value="">부서 고르기</option>
              {free.map((d) => <option key={d.id} value={d.id}>{d.icon} {d.name}</option>)}
            </select>
            <select value={addStrat} onChange={(e) => setAddStrat(e.target.value)}>
              <option value="rule">📏 규칙 (이동평균·RSI, 무료)</option>
              <option value="ai">🧠 AI 판단 (부서장이 판단, 토큰 사용)</option>
            </select>
            <button disabled={!addDept} onClick={() => { const d = departments.find((x) => x.id === addDept); act('add', () => api.trade.add(d.id, `${d.icon} ${d.name}`, addStrat)); setAddDept(''); }}>💰 가상 계좌 만들기</button>
          </div>
        )}
        <p className="hint">📏 규칙: 5·20 이동평균 골든크로스 + RSI 70 미만이면 매수, 데드크로스나 RSI 75 넘으면 매도. 🧠 AI: 부서장이 정해진 주기마다 시세·지표·보유 현황을 보고 판단해요 (💻 사내 AI 직원이면 무료). 모든 부서에 손절과 비중 한도가 똑같이 걸려요.</p>
        <p className="hint">⚠️ 연습용 시뮬레이션이에요. 과거·모의 수익이 실제 수익을 보장하지 않고, 실제 거래소 주문 기능은 없어요.</p>
      </div>
    </div>
  );
}
