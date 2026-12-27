import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const KIND_LABEL = { game: '🎮 게임 제작 프롬프트', work: '🛠️ 개발 지시', chat: '💬 질문', loop: '⏰ 반복 작업' };

// ✨ 프롬프트 다듬기 창: 원래 글 → AI가 자세하게 → 내가 고쳐서 적용
export function PromptEnhancer({ text, kind = 'chat', context = '', agents = [], onApply, onClose }) {
  const [who, setWho] = useState('local'); // local | agentId
  const [res, setRes] = useState(null);
  const [draft, setDraft] = useState('');
  const [req, setReq] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const smart = agents.filter((a) => a.provider === 'claude' || a.provider === 'openai');

  async function run(extra = '') {
    setBusy(true);
    setErr('');
    try {
      const r = await api.prompt.enhance({ text: extra ? draft : text, kind, context, request: extra, agentId: who === 'local' ? null : who, useLocal: who === 'local' });
      setRes(r);
      setDraft(r.text);
      setReq('');
    } catch (e) {
      setErr(cleanError(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => { run(); }, []);

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>✨ 프롬프트 다듬기 <span className="muted small">{KIND_LABEL[kind]}</span></h2>
          <button className="ghost" onClick={onClose}>✕</button>
        </div>
        <details className="pe-orig"><summary className="muted small">내가 쓴 원래 글</summary><div className="op-body">{text}</div></details>
        <div className="row">
          <span className="prefix">다듬을 AI</span>
          <select value={who} onChange={(e) => setWho(e.target.value)} disabled={busy}>
            <option value="local">🏠 사내 AI (무료 · 사내 AI가 있을 때)</option>
            {smart.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.modelLabel}</option>)}
          </select>
          <button className="ghost" disabled={busy} onClick={() => run()}>{busy ? '…' : '↻ 처음부터 다시'}</button>
        </div>
        {err && <p className="error">⚠️ {err}</p>}
        {busy && !res && <p className="tip">✨ 다듬는 중… (빠진 목표·수치·조건·완성 기준을 채우고 있어요)</p>}
        {res && (
          <>
            <div className="muted small">{res.by}{res.assumptions ? ` · [가정] ${res.assumptions}곳 — AI가 임의로 채운 부분이니 확인하고 고치세요` : ''}</div>
            <textarea className="pe-text" rows={16} value={draft} onChange={(e) => setDraft(e.target.value)} />
            {res.changes?.length > 0 && (
              <div className="pe-changes">
                <b className="small">바뀐 점</b>
                {res.changes.map((c, i) => <div key={i} className="small">✓ {c}</div>)}
              </div>
            )}
            <div className="row">
              <input value={req} onChange={(e) => setReq(e.target.value)} placeholder="더 다듬기 요청: 더 짧게 / 수치 더 구체적으로 / 2D로 바꿔 줘 …" />
              <button className="ghost" disabled={busy || !req.trim()} onClick={() => run(req)}>{busy ? '…' : '✨ 이대로 더 다듬기'}</button>
            </div>
            <div className="row">
              <button className="big-go" onClick={() => { onApply(draft.replace(/\s*\[가정\]/g, '')); onClose(); }}>✅ 이걸로 쓰기</button>
              <button className="ghost" onClick={() => { onApply(draft); onClose(); }}>[가정] 표시 남긴 채 쓰기</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// 입력칸 옆에 붙이는 ✨ 버튼
export default function EnhanceButton({ text, kind, context, agents, onApply, small, label }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={'enhance-btn' + (small ? ' small' : '')} disabled={!String(text || '').trim()} title="AI가 프롬프트를 자세하게 다듬어 줘요" onClick={() => setOpen(true)}>
        ✨{label === false ? '' : ' ' + (label || '자세하게 다듬기')}
      </button>
      {open && <PromptEnhancer text={text} kind={kind} context={context} agents={agents} onApply={onApply} onClose={() => setOpen(false)} />}
    </>
  );
}
