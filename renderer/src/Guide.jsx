import React, { useEffect, useRef, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const ACTIONS = { installHub: '⬇️ Unity Hub 설치', openHub: '🧭 Unity Hub 열기', createProject: '🆕 프로젝트 만들기 / 열기' };

// 단계 하나 (가이드 창과 🎮 게임 탭이 같이 쓴다)
export function StepCard({ tid, step, index, onChanged, compact }) {
  const [copied, setCopied] = useState(false);
  async function doAction() {
    try {
      const r = await api.game.action(tid, step.action);
      if (r?.opened === false && r.url) api.market.openExternal(r.url);
    } catch (err) {
      alert(cleanError(err));
    }
  }
  return (
    <div className={'step-card' + (step.passed ? ' passed' : '') + (step.current ? ' current' : '')}>
      <div className="step-title">
        <span className="step-no">{step.passed ? '✅' : index + 1}</span>
        <b>{step.title}</b>
      </div>
      {(!compact || step.current) && (
        <>
          <div className="step-goal">🎯 {step.goal}</div>
          <ol className="step-how">{step.how.map((h, i) => <li key={i}>{h}</li>)}</ol>
          {step.tip && <div className="step-tip">💡 {step.tip}</div>}
          {step.code && (
            <div className="step-code">
              <div className="row between">
                <span className="muted small">C# 코드</span>
                <button className="link" onClick={() => { navigator.clipboard.writeText(step.code); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? '✅ 복사됨' : '📋 복사'}</button>
              </div>
              <pre>{step.code}</pre>
            </div>
          )}
          {step.result && !step.result.ok && <div className="step-fail">🔍 {step.result.msg}</div>}
          {step.passed && step.result?.msg && <div className="step-ok">🎉 {step.result.msg}</div>}
          {!step.passed && (
            <div className="row">
              {step.action && <button onClick={doAction}>{ACTIONS[step.action]}</button>}
              {step.manual ? (
                <button onClick={() => api.game.markDone(tid, step.id).then(onChanged)}>✅ 완료</button>
              ) : (
                <button className="ghost" onClick={() => api.game.check(tid).then(onChanged)}>🔍 확인</button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// 항상 위에 떠 있는 가이드 창 (#guide)
export default function Guide() {
  const [list, setList] = useState([]);
  const [view, setView] = useState(null);
  const [cheer, setCheer] = useState('');
  const [q, setQ] = useState('');
  const [withShot, setWithShot] = useState(true);
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const curRef = useRef(null);

  async function load() {
    const l = await api.game.list();
    setList(l);
    const started = l.find((t) => t.started) || l[0];
    if (started) setView(await api.game.start(started.id));
  }
  useEffect(() => {
    document.title = '🎮 따라 하기';
    load();
    return api.on('game-progress', (v) => {
      setView(v);
      if (v.newly?.length) {
        const s = v.steps.find((x) => x.id === v.newly[v.newly.length - 1]);
        setCheer(`🎉 "${s?.title}" 완료!`);
        setTimeout(() => setCheer(''), 4000);
      }
    });
  }, []);
  useEffect(() => { curRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, [view?.steps?.find((s) => s.current)?.id]);

  async function ask(e) {
    e.preventDefault();
    if (!q.trim() || asking) return;
    setAsking(true);
    setAnswer(null);
    try {
      const r = await api.game.ask(view.tutorial.id, q.trim(), withShot);
      setAnswer({ by: r.agentName, text: r.entry.content, meta: r.entry.meta });
      setQ('');
    } catch (err) {
      setAnswer({ by: '⚠️', text: cleanError(err) });
    } finally {
      setAsking(false);
    }
  }

  if (!view) return <div className="guide"><p className="tip">불러오는 중...</p></div>;
  const steps = view.steps;
  const done = steps.filter((s) => s.passed).length;
  const curIdx = steps.findIndex((s) => s.current);

  return (
    <div className="guide">
      <div className="guide-head">
        <b>{view.tutorial.title}</b>
        <span className="muted small">{done}/{steps.length}</span>
      </div>
      <div className="guide-bar"><div style={{ width: (done / steps.length) * 100 + '%' }} /></div>
      {cheer && <div className="guide-cheer">{cheer}</div>}
      {view.finished && <div className="guide-cheer">🏆 실험실 완주! 🎮 게임 탭에서 다음 튜토리얼을 기다려 주세요.</div>}

      <div className="guide-steps">
        {steps.map((s, i) => (
          (showAll || s.current || (i === curIdx - 1 && s.passed)) && (
            <div key={s.id} ref={s.current ? curRef : null}>
              <StepCard tid={view.tutorial.id} step={s} index={i} onChanged={setView} compact={!s.current} />
            </div>
          )
        ))}
        <button className="link" onClick={() => setShowAll(!showAll)}>{showAll ? '지금 단계만 보기' : `전체 단계 보기 (${steps.length})`}</button>
      </div>

      <form className="guide-ask" onSubmit={ask}>
        {answer && (
          <div className="guide-answer">
            <div className="muted small">{answer.by}{answer.meta ? ' · ' + answer.meta : ''}</div>
            <div className="op-body">{answer.text}</div>
          </div>
        )}
        <label className="inline small"><input type="checkbox" checked={withShot} onChange={(e) => setWithShot(e.target.checked)} /> 📸 지금 화면도 같이 보여 주기 (Claude·GPT 직원만 볼 수 있어요)</label>
        <div className="row">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="❓ 막혔어요 / Inspector가 안 보여요 …" />
          <button disabled={asking || !q.trim()}>{asking ? '…' : '질문'}</button>
        </div>
        <div className="muted small">Unity에서 Ctrl+S로 저장하면 자동으로 확인해요.</div>
      </form>
    </div>
  );
}
