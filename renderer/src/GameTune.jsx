import React, { useEffect, useRef, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;

// 🎛️ 조정 패널: AI가 만든 게임의 값(속도·개수·확률·색)을 내가 직접 바꾼다 — 토큰 0원, 다시 빌드 필요 없음
export function TunePanel({ job, b, flash, onAskAI }) {
  const [cfg, setCfg] = useState(null);
  const timer = useRef(null);
  const pending = useRef({});

  async function load() {
    try { setCfg(await api.maker.getConfig(job.id, b.projectName)); } catch (e) { setCfg({ items: [], error: cleanError(e) }); }
  }
  useEffect(() => { load(); }, [b.projectName, b.status]);

  function change(key, value) {
    setCfg((c) => ({ ...c, items: c.items.map((i) => (i.key === key ? (i.type === 'color' || i.type === 'text' ? { ...i, text: value } : { ...i, value }) : i)) }));
    pending.current[key] = value;
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      const values = pending.current;
      pending.current = {};
      try {
        const r = await api.maker.setConfig(job.id, b.projectName, values);
        if (r.live) flash('🎛️ 저장! 실행 중인 게임에는 1초 안에 반영돼요');
        else flash('🎛️ 저장! 다음 빌드부터 반영돼요');
      } catch (e) { flash('⚠️ ' + cleanError(e)); }
    }, 350);
  }

  if (!cfg) return <div className="muted small">불러오는 중…</div>;
  if (cfg.missing || !cfg.items.length) {
    return (
      <div className="tune-empty">
        <div className="small">이 게임에는 🎛️ 조정 값 파일이 없어요 (이번 버전 전에 만든 게임).</div>
        <button className="ghost" onClick={() => onAskAI('속도·개수·확률·시간·크기·색처럼 내가 직접 바꿀 만한 값을 모두 MycoConfig로 읽게 바꾸고 Assets/StreamingAssets/myco-config.json을 만들어 줘. 규칙 9번대로.')}>✏️ 조정 값 만들어 달라고 하기</button>
      </div>
    );
  }
  const groups = [...new Set(cfg.items.map((i) => i.group || '기본'))];
  return (
    <div className="tune">
      <div className="row between">
        <span className="muted small">값을 바꾸면 바로 저장돼요 · {cfg.live ? '🎮 실행 중인 게임에 1초 안에 반영' : '빌드 후 반영'} · 토큰 0원</span>
        <span className="row">
          {b.exe && <button className="ghost" onClick={() => api.maker.play(job.id, b.projectName)}>🎮 실행해서 보기</button>}
          <button className="ghost" onClick={() => confirm('처음 값으로 되돌릴까요?') && api.maker.resetConfig(job.id, b.projectName).then((r) => { setCfg((c) => ({ ...c, items: r.items })); flash('↺ 처음 값으로'); })}>↺ 처음 값</button>
        </span>
      </div>
      {groups.map((g) => (
        <div key={g} className="tune-group">
          <b className="small">{g}</b>
          {cfg.items.filter((i) => (i.group || '기본') === g).map((i) => (
            <div key={i.key} className="tune-row" title={i.desc || i.key}>
              <span className="tune-label">{i.label || i.key}</span>
              {i.type === 'bool' ? (
                <input type="checkbox" checked={i.value >= 0.5} onChange={(e) => change(i.key, e.target.checked ? 1 : 0)} />
              ) : i.type === 'color' ? (
                <input type="color" value={(i.text || '#ffffff').slice(0, 7)} onChange={(e) => change(i.key, e.target.value)} />
              ) : i.type === 'text' ? (
                <input value={i.text || ''} onChange={(e) => change(i.key, e.target.value)} />
              ) : (
                <>
                  <input type="range" min={i.min ?? 0} max={i.max > i.min ? i.max : (i.value || 1) * 4} step={i.step || 0.1} value={i.value} onChange={(e) => change(i.key, Number(e.target.value))} />
                  <input className="tune-num" type="number" step={i.step || 0.1} value={i.value} onChange={(e) => change(i.key, Number(e.target.value))} />
                </>
              )}
              {i.desc && <span className="muted small tune-desc">{i.desc}</span>}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// 📝 코드 보기·편집 + 🧩 고른 부분만 AI로 고치기
export function CodePanel({ job, b, flash, busy }) {
  const [files, setFiles] = useState([]);
  const [cur, setCur] = useState(null); // { path, text, locked }
  const [text, setText] = useState('');
  const [sel, setSel] = useState({ start: 0, end: 0 });
  const [inst, setInst] = useState('');
  const [proposal, setProposal] = useState(null);
  const [aiBusy, setAiBusy] = useState(false);
  const ta = useRef(null);
  const dirty = cur && text !== cur.text;

  useEffect(() => { api.maker.listFiles(job.id, b.projectName).then(setFiles).catch(() => setFiles([])); }, [b.projectName, b.status]);

  async function open(p) {
    if (dirty && !confirm('저장하지 않은 수정이 있어요. 버릴까요?')) return;
    const f = await api.maker.readFile(job.id, b.projectName, p);
    setCur(f); setText(f.text); setProposal(null); setSel({ start: 0, end: 0 });
  }
  function track() {
    const el = ta.current;
    if (el) setSel({ start: el.selectionStart, end: el.selectionEnd });
  }
  async function askAI() {
    setAiBusy(true);
    try {
      setProposal(await api.prompt.editSnippet({ code: text, selection: sel, instruction: inst, file: cur.path, agentId: b.agentId }));
    } catch (e) { flash('⚠️ ' + cleanError(e)); } finally { setAiBusy(false); }
  }
  function applyProposal() {
    setText(text.slice(0, proposal.start) + proposal.replacement + text.slice(proposal.end));
    setProposal(null); setInst('');
    flash('🧩 적용했어요. 확인하고 💾 저장하세요');
  }
  async function save(rebuild) {
    try {
      await api.maker.writeFile(job.id, b.projectName, cur.path, text);
      setCur({ ...cur, text });
      flash('💾 저장했어요');
      if (rebuild) { await api.maker.rebuild(job.id, b.projectName); flash('🧱 다시 조립·빌드 중 (AI 없이, 토큰 0원)'); }
    } catch (e) { flash('⚠️ ' + cleanError(e)); }
  }

  const selLen = sel.end - sel.start;
  return (
    <div className="code-panel">
      <div className="code-files">
        {files.map((f) => (
          <button key={f.path} className={'code-file' + (cur?.path === f.path ? ' on' : '')} onClick={() => open(f.path)} title={f.path}>
            {f.locked ? '🔒' : f.path.endsWith('.json') ? '🎛️' : '📄'} {f.path.split('/').pop()}
          </button>
        ))}
        {!files.length && <span className="muted small">파일이 아직 없어요</span>}
      </div>
      {cur && (
        <>
          <textarea ref={ta} className="code-edit" spellCheck={false} readOnly={cur.locked} value={text} onChange={(e) => setText(e.target.value)} onSelect={track} onKeyUp={track} onMouseUp={track} rows={18} />
          {cur.locked ? (
            <div className="muted small">🔒 프로그램이 관리하는 파일이라 읽기만 할 수 있어요.</div>
          ) : (
            <>
              <div className="row">
                <input value={inst} onChange={(e) => setInst(e.target.value)} placeholder={selLen > 0 ? `🧩 고른 ${selLen}글자만: 어떻게 고칠까요? (예: 여우가 토끼를 피하게)` : '먼저 고칠 코드를 드래그해서 고르세요'} disabled={!selLen} />
                <button disabled={!selLen || !inst.trim() || aiBusy} onClick={askAI}>{aiBusy ? '…' : '🧩 이 부분만 AI로'}</button>
              </div>
              {proposal && (
                <div className="snippet-diff">
                  <div className="small muted">{proposal.by} · {proposal.summary}</div>
                  <div className="diff-cols">
                    <pre className="diff-old">{proposal.original}</pre>
                    <pre className="diff-new">{proposal.replacement}</pre>
                  </div>
                  <div className="row">
                    <button onClick={applyProposal}>✅ 적용</button>
                    <button className="ghost" onClick={() => setProposal(null)}>버리기</button>
                  </div>
                </div>
              )}
              <div className="row">
                <button disabled={!dirty} onClick={() => save(false)}>💾 저장</button>
                <button className="ghost" disabled={!dirty || busy} onClick={() => save(true)}>💾 저장하고 다시 빌드</button>
                {dirty && <span className="muted small">● 저장 안 됨</span>}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
