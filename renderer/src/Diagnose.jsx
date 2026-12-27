import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const ICON = { ok: '✅', warn: '⚠️', fail: '❌', info: 'ℹ️' };
const ORDER = { fail: 0, warn: 1, info: 2, ok: 3 };
// 고치기 버튼으로 설정을 열 때 스크롤할 칸
const FOCUS = { claude: 'Claude 계정', gpt: 'GPT 직원', local: '사내 AI', remote: '폰 리모컨', voice: '음성 비서', limits: '한도 자동 전환' };

// 🩺 자가 진단: 연결·사내 AI·컴퓨터·데이터·기능을 한 번에 점검
export default function Diagnose({ onClose, onOpenSettings, onAsk, onDone }) {
  const [rep, setRep] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [onlyIssues, setOnlyIssues] = useState(false);

  async function run() {
    setBusy(true);
    setMsg('');
    try {
      const r = await api.diag.run();
      setRep(r);
      onDone?.(r);
    } catch (e) {
      setMsg('⚠️ ' + cleanError(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => { run(); }, []);

  async function doFix(item) {
    const f = item.fix;
    if (f.type === 'open') {
      if (f.target === 'settings') return onOpenSettings(FOCUS[item.id] || '');
      setMsg('🎮 프로젝트를 열고 🎮 게임 탭에서 Unity를 설치할 수 있어요.');
      return;
    }
    if (f.confirm && !window.confirm(f.confirm)) return;
    setBusy(true);
    try {
      setMsg(await api.diag.fix(f.id));
      const r = await api.diag.run();
      setRep(r);
      onDone?.(r);
    } catch (e) {
      setMsg('⚠️ ' + cleanError(e));
    } finally {
      setBusy(false);
    }
  }

  async function ask() {
    setBusy(true);
    try {
      await onAsk();
    } catch (e) {
      setMsg('⚠️ ' + cleanError(e));
      setBusy(false);
    }
  }

  const groups = [];
  for (const r of rep?.results || []) {
    if (onlyIssues && (r.status === 'ok' || r.status === 'info')) continue;
    let g = groups.find((x) => x.name === r.group);
    if (!g) groups.push((g = { name: r.group, items: [] }));
    g.items.push(r);
  }
  for (const g of groups) g.items.sort((a, b) => ORDER[a.status] - ORDER[b.status]);
  const s = rep?.summary;
  const issues = s ? s.fail + s.warn : 0;

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>🩺 자가 진단 {rep && <span className="muted small">{(rep.ms / 1000).toFixed(1)}초 · {new Date(rep.at).toLocaleTimeString('ko-KR')}</span>}</h2>
          <button className="ghost" onClick={onClose}>✕</button>
        </div>

        {s && (
          <div className={`diag-summary ${s.fail ? 'bad' : s.warn ? 'meh' : 'good'}`}>
            <b>{s.fail ? `❌ 문제 ${s.fail}개` : s.warn ? `⚠️ 확인할 것 ${s.warn}개` : '✅ 모두 정상이에요'}</b>
            <span>정상 {s.ok} · 주의 {s.warn} · 문제 {s.fail} · 참고 {s.info}</span>
          </div>
        )}

        <div className="row" style={{ gap: 8, margin: '8px 0' }}>
          <button disabled={busy} onClick={run}>{busy ? '⏳ 점검 중...' : '🔄 다시 점검'}</button>
          {issues > 0 && <button className="ghost" disabled={busy} onClick={ask} title="결과를 비서실장에게 보내서 고치는 순서를 물어봐요">🏛️ 비서실장에게 고치는 법 묻기</button>}
          <label className="switch" style={{ marginLeft: 'auto' }}>
            <input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} />
            <span>문제만 보기</span>
          </label>
        </div>
        {msg && <div className="hint">{msg}</div>}

        {!rep && busy && <p className="muted">연결, 사내 AI, 저장 공간, 기록 파일 등을 확인하고 있어요...</p>}
        {groups.map((g) => (
          <div key={g.name} className="diag-group">
            <h4>{g.name}</h4>
            {g.items.map((r) => (
              <div key={r.id} className={`diag-item ${r.status}`}>
                <span className="diag-icon">{ICON[r.status]}</span>
                <div className="diag-body">
                  <b>{r.label}</b>
                  <div className="small">{r.detail}</div>
                </div>
                {r.fix && <button className="small-btn" disabled={busy} onClick={() => doFix(r)}>{r.fix.label}</button>}
              </div>
            ))}
          </div>
        ))}
        {onlyIssues && rep && !groups.length && <p className="muted">문제가 없어요 🎉</p>}
        <p className="hint">진단은 내 PC 안에서만 확인해요 (AI를 쓰지 않아서 토큰 0). "비서실장에게 묻기"를 누를 때만 결과 글이 AI에게 가요 (이메일 같은 개인 정보는 빼고 보내요).</p>
      </div>
    </div>
  );
}
