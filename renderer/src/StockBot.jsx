import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';
import Trading from './Trading.jsx';
import RuleLab from './RuleLab.jsx';

const api = window.company;
const tone = (n) => (n > 0 ? '#ef4444' : n < 0 ? '#3b82f6' : undefined);
const time = (t) => (t ? new Date(t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-');
const fmt = (n, m) => (n == null || Number.isNaN(n) ? '-' : m === 'US' ? `$${Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 })}` : `${Math.round(n).toLocaleString()}원`);

// 📈 탭: 코인 모의투자(부서 경쟁) / 주식 자동매매(한국투자증권)
export default function TradeTabs({ departments, agents, flash }) {
  const [view, setView] = useState('stock');
  return (
    <div>
      <div className="seg-mini" style={{ marginBottom: 10 }}>
        <button className={view === 'stock' ? 'on' : ''} onClick={() => setView('stock')}>📊 주식 자동매매 (한국투자증권)</button>
        <button className={view === 'coin' ? 'on' : ''} onClick={() => setView('coin')}>📈 코인 모의투자 (부서 경쟁)</button>
      </div>
      {view === 'stock' ? <StockBot agents={agents} flash={flash} /> : <Trading departments={departments} flash={flash} />}
    </div>
  );
}

function SecretForm({ mode, status, onSaved, busy, setBusy, setErr }) {
  const [f, setF] = useState({ appkey: '', appsecret: '', account: '' });
  const [res, setRes] = useState(null);
  const label = mode === 'real' ? '💰 실전 투자' : '🧪 모의 투자';
  return (
    <div className={`card small sb-secret ${mode}`}>
      <div className="spread"><b>{label} 비밀 정보</b><span>{status?.saved ? `✅ 저장됨 · 계좌 ${status.account}${status.encrypted ? ' · 🔒 암호화' : ''}` : '⬜ 없음'}</span></div>
      <div className="sb-grid">
        <input type="password" autoComplete="off" placeholder={status?.saved ? '앱키 (바꿀 때만)' : '앱키 (APP KEY)'} value={f.appkey} onChange={(e) => setF({ ...f, appkey: e.target.value })} />
        <input type="password" autoComplete="off" placeholder={status?.saved ? '앱시크릿 (바꿀 때만)' : '앱시크릿 (APP SECRET)'} value={f.appsecret} onChange={(e) => setF({ ...f, appsecret: e.target.value })} />
        <input autoComplete="off" placeholder={`${mode === 'real' ? '실전' : '모의'} 계좌번호 12345678-01`} value={f.account} onChange={(e) => setF({ ...f, account: e.target.value })} />
      </div>
      <div className="row" style={{ gap: 4, marginTop: 6 }}>
        <button disabled={!!busy || (!status?.saved && (!f.appkey || !f.appsecret || !f.account))} onClick={async () => {
          setBusy('sec' + mode); setErr('');
          try { await api.autotrade.saveSecrets(mode, f); setF({ appkey: '', appsecret: '', account: '' }); await onSaved(); } catch (e) { setErr(cleanError(e)); } finally { setBusy(''); }
        }}>💾 저장</button>
        <button className="ghost" disabled={!!busy || !status?.saved} onClick={async () => {
          setBusy('test' + mode); setErr(''); setRes(null);
          try { setRes(await api.autotrade.test(mode)); } catch (e) { setRes({ error: cleanError(e) }); } finally { setBusy(''); }
        }}>{busy === 'test' + mode ? '⏳ 확인 중...' : '🔌 연결 확인 (주문 없음)'}</button>
        {status?.saved && <button className="link small" onClick={async () => { if (confirm(`${label} 비밀 정보를 지울까요?`)) { await api.autotrade.clearSecrets(mode); await onSaved(); } }}>지우기</button>}
      </div>
      {res && (res.error ? <div className="sync-error small">⚠️ {res.error}</div>
        : <div className="sync-ok small">✅ 연결됨{res.krError ? ` · 잔고 조회 실패: ${res.krError}` : ` · 예수금 ${fmt(res.cash)} · 총평가 ${fmt(res.total)} · 보유 ${res.positions}종목`}</div>)}
    </div>
  );
}

function StockBot({ agents = [], flash }) {
  const [s, setS] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [confirmTxt, setConfirmTxt] = useState('');
  const [startMode, setStartMode] = useState('mock');
  const [cfg, setCfg] = useState(null);
  const [newSym, setNewSym] = useState({ market: 'KR', code: '', excd: 'NAS', name: '' });
  const [showSetup, setShowSetup] = useState(false);

  async function load() { try { const r = await api.autotrade.summary(); setS(r); setCfg((c) => c || r.settings); } catch (e) { setErr(cleanError(e)); } }
  useEffect(() => {
    load();
    const off1 = api.on('autotrade-changed', load);
    const off2 = api.on('autotrade-notice', (d) => { if (d.level !== 'debug') flash?.(d.text); });
    return () => { off1?.(); off2?.(); };
  }, []);
  async function act(label, fn) {
    setBusy(label); setErr('');
    try { const r = await fn(); if (r?.symbols) setS(r); else await load(); return r; } catch (e) { setErr(cleanError(e)); } finally { setBusy(''); }
  }
  if (!s) return <div className="card small">⏳ 불러오는 중...</div>;
  const needSetup = !s.secrets.mock.saved && !s.secrets.real.saved;

  return (
    <div className="sb-wrap">
      <div className={`card small sb-status ${s.running ? (s.mode === 'real' ? 'live-real' : 'live-mock') : ''}`}>
        <div className="spread" style={{ flexWrap: 'wrap', gap: 6 }}>
          <div>
            <b style={{ fontSize: 15 }}>{s.running ? (s.mode === 'real' ? '💰 실전 자동매매 중' : '🧪 모의 자동매매 중') : '⏸ 꺼짐'}</b>
            <span className="muted"> · 국내 장 {s.open.KR ? '🟢 열림' : '⚪ 닫힘'} · 미국 장 {s.open.US ? '🟢 열림' : '⚪ 닫힘'} · 마지막 확인 {time(s.lastRun)}</span>
            {s.day && <div className="muted">오늘 주문 {s.day.orders}/{s.settings.maxOrdersPerDay}건{s.total ? ` · 국내 총평가 ${fmt(s.total)}` : ''}{s.day.startTotal && s.total ? <span style={{ color: tone(s.total - s.day.startTotal) }}> ({((s.total / s.day.startTotal - 1) * 100).toFixed(2)}%)</span> : ''}</div>}
          </div>
          <span className="row" style={{ gap: 4 }}>
            <button className="ghost small" disabled={!!busy || needSetup} onClick={() => act('run', api.autotrade.run)}>{busy === 'run' ? '⏳' : '🔄 지금 확인'}</button>
            {s.running && <button className="sb-kill" onClick={() => act('stop', api.autotrade.stop)}>🛑 전체 정지</button>}
          </span>
        </div>
        {s.halted && <div className="sync-error small" style={{ marginTop: 6 }}>🛑 {s.halted.reason} <button className="link small" onClick={() => { if (confirm('정지를 풀까요? 손실 한도에 걸린 이유를 먼저 확인하세요.')) act('h', api.autotrade.clearHalt); }}>정지 풀기</button></div>}
        {err && <div className="sync-error small" style={{ marginTop: 6 }}>⚠️ {err}</div>}

        {!s.running && (
          <div className="sb-start">
            <select value={startMode} onChange={(e) => { setStartMode(e.target.value); setConfirmTxt(''); }}>
              <option value="mock">🧪 모의투자로</option>
              <option value="real" disabled={!s.secrets.real.saved}>💰 실전으로{s.secrets.real.saved ? '' : ' (실전 키 없음)'}</option>
            </select>
            {startMode === 'real' && <input className="sb-confirm" placeholder="확인: 실전 시작 이라고 입력" value={confirmTxt} onChange={(e) => setConfirmTxt(e.target.value)} />}
            <button disabled={!!busy || !s.secrets[startMode].saved || (startMode === 'real' && confirmTxt.trim() !== '실전 시작')} onClick={() => act('start', () => api.autotrade.start(startMode, confirmTxt))}>
              {busy === 'start' ? '⏳ 시작 중...' : startMode === 'real' ? '💰 실전 자동매매 시작' : '▶ 모의 자동매매 시작'}
            </button>
            {startMode === 'real' && <div className="hint warn-text">⚠️ 실제 돈으로 주문이 나가요. 손실은 되돌릴 수 없어요. 모의투자로 충분히 확인한 뒤에 켜세요.</div>}
          </div>
        )}
      </div>

      {(needSetup || showSetup) ? (
        <div style={{ marginTop: 10 }}>
          <div className="card small">
            <b>🔑 비밀 정보 넣는 법 (한국투자증권)</b>
            <ol className="small" style={{ margin: '6px 0 0 18px', padding: 0 }}>
              <li>한국투자증권 계좌를 만들고 앱(한국투자)에서 <b>모의투자 신청</b>을 해요.</li>
              <li>KIS Developers(apiportal.koreainvestment.com)에서 <b>API 신청</b> → 모의투자용 <b>앱키·앱시크릿</b>을 받아요.</li>
              <li>아래 🧪 모의 칸에 앱키·시크릿·<b>모의 계좌번호</b>를 넣고 💾 저장 → 🔌 연결 확인.</li>
              <li>실전은 실전용 키가 따로예요. 모의로 충분히 돌려 본 뒤에 💰 실전 칸을 채우세요.</li>
            </ol>
            <p className="hint">🔒 비밀 정보는 이 PC에만 Windows 보안 저장소로 암호화돼요. 화면에 다시 보이지 않고, AI 직원·로그·깃허브 동기화·채팅에 들어가지 않아요. Claude 채팅에도 붙여 넣지 마세요.</p>
          </div>
          <SecretForm mode="mock" status={s.secrets.mock} onSaved={load} busy={busy} setBusy={setBusy} setErr={setErr} />
          <SecretForm mode="real" status={s.secrets.real} onSaved={load} busy={busy} setBusy={setBusy} setErr={setErr} />
          {!needSetup && <button className="link small" onClick={() => setShowSetup(false)}>접기</button>}
        </div>
      ) : <button className="link small" style={{ marginTop: 6 }} onClick={() => setShowSetup(true)}>🔑 비밀 정보 관리</button>}

      <div className="sb-cols">
        <div className="card small">
          <b>📋 종목 · 전략</b>
          <div className="row" style={{ gap: 6, margin: '6px 0', flexWrap: 'wrap' }}>
            <label className="row" style={{ gap: 4 }}><input type="radio" checked={s.strategy === 'rule'} onChange={() => act('c', () => api.autotrade.config({ strategy: 'rule' }))} /> 📏 규칙: <b>{s.rules.find((r) => r.id === s.ruleId)?.name || '-'}</b></label>
            <label className="row" style={{ gap: 4 }}><input type="radio" checked={s.strategy === 'ai'} onChange={() => act('c', () => api.autotrade.config({ strategy: 'ai' }))} /> 🧠 AI 판단</label>
            {s.strategy === 'ai' && (
              <select value={s.agentId} onChange={(e) => act('c', () => api.autotrade.config({ agentId: e.target.value }))}>
                <option value="">판단할 직원</option>
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.title}</option>)}
              </select>
            )}
          </div>
          {s.aiComment && s.strategy === 'ai' && <div className="hint">🧠 {time(s.aiComment.t)}: {s.aiComment.text}</div>}
          <table className="trade-table" style={{ width: '100%' }}>
            <thead><tr><th>종목</th><th>현재가</th><th>등락</th><th>RSI</th><th>신호</th><th></th></tr></thead>
            <tbody>
              {s.symbols.map((x, i) => {
                const p = s.prices[`${x.market}:${x.code}`];
                const sig = p && p.sma20 != null ? (p.sma5 > p.sma20 ? '📈 5일선 위' : '📉 5일선 아래') : '-';
                return (
                  <tr key={i}>
                    <td>{x.market === 'US' ? '🇺🇸' : '🇰🇷'} {x.name || x.code} <span className="muted">{x.code}</span></td>
                    <td>{fmt(p?.price, x.market)}</td>
                    <td style={{ color: tone(p?.change) }}>{p ? `${(p.change * 100).toFixed(2)}%` : '-'}</td>
                    <td>{p?.rsi != null ? p.rsi.toFixed(0) : '-'}</td>
                    <td>{sig}</td>
                    <td><button className="link small" disabled={s.running} onClick={() => act('c', () => api.autotrade.config({ symbols: s.symbols.filter((_, k) => k !== i) }))}>빼기</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!s.running && (
            <div className="row" style={{ gap: 4, marginTop: 6, flexWrap: 'wrap' }}>
              <select value={newSym.market} onChange={(e) => setNewSym({ ...newSym, market: e.target.value })}><option value="KR">🇰🇷 국내</option><option value="US">🇺🇸 미국</option></select>
              <input style={{ width: 110 }} placeholder={newSym.market === 'KR' ? '005930' : 'AAPL'} value={newSym.code} onChange={(e) => setNewSym({ ...newSym, code: e.target.value })} />
              {newSym.market === 'US' && <select value={newSym.excd} onChange={(e) => setNewSym({ ...newSym, excd: e.target.value })}><option value="NAS">나스닥</option><option value="NYS">뉴욕</option><option value="AMS">아멕스</option></select>}
              <input style={{ width: 110 }} placeholder="이름 (선택)" value={newSym.name} onChange={(e) => setNewSym({ ...newSym, name: e.target.value })} />
              <button className="ghost small" disabled={!newSym.code.trim()} onClick={async () => { const r = await act('c', () => api.autotrade.config({ symbols: [...s.symbols, newSym] })); if (r) setNewSym({ ...newSym, code: '', name: '' }); }}>➕ 추가</button>
            </div>
          )}
          {s.running && <p className="hint">종목·한도는 멈춘 뒤에 바꿀 수 있어요.</p>}
        </div>

        <div className="card small">
          <b>🛡️ 안전 한도</b> <span className="muted">(모든 전략에 프로그램이 강제)</span>
          {cfg && (
            <div className="trade-set" style={{ marginTop: 6 }}>
              <label>한 번 주문 최대 (원) <input type="number" disabled={s.running} value={cfg.maxOrderKRW} onChange={(e) => setCfg({ ...cfg, maxOrderKRW: e.target.value })} /></label>
              <label>한 번 주문 최대 ($) <input type="number" disabled={s.running} value={cfg.maxOrderUSD} onChange={(e) => setCfg({ ...cfg, maxOrderUSD: e.target.value })} /></label>
              <label>하루 최대 주문 (건) <input type="number" disabled={s.running} value={cfg.maxOrdersPerDay} onChange={(e) => setCfg({ ...cfg, maxOrdersPerDay: e.target.value })} /></label>
              <label>최대 보유 종목 <input type="number" disabled={s.running} value={cfg.maxPositions} onChange={(e) => setCfg({ ...cfg, maxPositions: e.target.value })} /></label>
              <label>손절 % <input type="number" disabled={s.running} value={Math.round(cfg.stopLoss * 100)} onChange={(e) => setCfg({ ...cfg, stopLoss: e.target.value / 100 })} /></label>
              <label>익절 % (0=안 함) <input type="number" disabled={s.running} value={Math.round(cfg.takeProfit * 100)} onChange={(e) => setCfg({ ...cfg, takeProfit: e.target.value / 100 })} /></label>
              <label>하루 손실 한도 % <input type="number" step="0.5" disabled={s.running} value={+(cfg.dailyLossPct * 100).toFixed(1)} onChange={(e) => setCfg({ ...cfg, dailyLossPct: e.target.value / 100 })} /></label>
              <label>확인 주기 (분) <input type="number" disabled={s.running} value={cfg.intervalMin} onChange={(e) => setCfg({ ...cfg, intervalMin: e.target.value })} /></label>
              <button disabled={s.running || !!busy} onClick={async () => { const r = await act('cfg', () => api.autotrade.config(cfg)); if (r) setCfg(r.settings); }}>저장</button>
            </div>
          )}
          <p className="hint">⏰ 국내 09:00~15:20 · 미국 정규장(뉴욕 09:30~15:55)에만 주문해요. 같은 종목은 30분 안에 다시 주문하지 않아요(손절 제외). 국내는 시장가, 미국은 현재가 ±0.5% 지정가로 주문해요.</p>
        </div>
      </div>

      <RuleLab s={s} agents={agents} onChanged={load} flash={flash} />

      <div className="sb-cols">
        <div className="card small">
          <b>💼 보유</b>
          {s.positions.length === 0 ? <p className="muted">보유 종목이 없어요.</p> : s.positions.map((p) => (
            <div key={p.market + p.code} className="spread" style={{ padding: '3px 0' }}>
              <span>{p.market === 'US' ? '🇺🇸' : '🇰🇷'} {p.name || p.code} {p.qty}주</span>
              <span>평단 {fmt(p.avg, p.market)} → {fmt(p.price, p.market)} <b style={{ color: tone(p.price - p.avg) }}>{(((p.price / p.avg) - 1) * 100).toFixed(2)}%</b></span>
            </div>
          ))}
        </div>
        <div className="card small">
          <b>🧾 주문 기록</b>
          {s.orders.length === 0 && <p className="muted">아직 주문이 없어요. 신호가 오면 주문해요.</p>}
          <div style={{ maxHeight: 220, overflow: 'auto' }}>
            {s.orders.map((o, i) => (
              <div key={i} className="small" style={{ padding: '2px 0' }}>
                {time(o.t)} {o.mode === 'real' ? '💰' : '🧪'} {o.ok ? '' : '❌ '}{o.side === 'buy' ? '🔴 매수' : '🔵 매도'} {o.name || o.code} {o.qty}주 @{fmt(o.limit || o.price, o.market)}
                <span className="muted"> — {o.reason}{!o.ok ? ` · ${o.msg}` : ''}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="card small" style={{ marginTop: 10 }}>
        <b>📜 알림</b>
        <div style={{ maxHeight: 160, overflow: 'auto', marginTop: 4 }}>
          {s.notes.filter((n) => n.level !== 'debug').map((n, i) => <div key={i} className="small" style={{ color: n.level === 'error' ? '#f87171' : n.level === 'warn' ? '#fbbf24' : undefined }}>{time(n.t)} {n.text}</div>)}
        </div>
        <p className="hint">⚠️ 자동매매는 손실이 날 수 있고, 규칙·AI 판단 모두 수익을 보장하지 않아요. 투자 판단과 결과의 책임은 본인에게 있어요. 증권사 공지로 API 규격이 바뀌면 주문이 거부될 수 있어요.</p>
      </div>
    </div>
  );
}
