import React, { useEffect, useState } from 'react';
import { StepCard } from './Guide.jsx';
import GameMaker from './GameMaker.jsx';
import UnitySetup from './UnitySetup.jsx';

const api = window.company;

// 🎮 게임 탭: Unity 상태 + 따라 하기 튜토리얼
export default function GameStudio({ flash, agents }) {
  const [mode, setMode] = useState('make'); // make | learn
  const [list, setList] = useState([]);
  const [view, setView] = useState(null);

  async function load() {
    const l = await api.game.list();
    setList(l);
    const t = l.find((x) => x.started);
    if (t) setView(await api.game.check(t.id));
  }
  useEffect(() => {
    load();
    return api.on('game-progress', (v) => { setView(v); api.game.list().then(setList); });
  }, []);

  async function start(id) {
    setView(await api.game.start(id));
    setList(await api.game.list());
    api.game.openGuide();
    flash('📌 가이드 창을 띄웠어요. Unity 옆에 두고 따라 하세요');
  }

  const unity = view?.unity;
  const modeBar = (
    <div className="seg two">
      <button className={mode === 'make' ? 'on' : ''} onClick={() => setMode('make')}>🪄 프롬프트로 만들기<small>AI가 게임을 만들어 줌</small></button>
      <button className={mode === 'learn' ? 'on' : ''} onClick={() => setMode('learn')}>📚 따라 하기<small>내가 직접 조작하며 배움</small></button>
    </div>
  );
  if (mode === 'make') return <div className="game-studio">{modeBar}<UnitySetup flash={flash} compact /><GameMaker agents={agents} flash={flash} /></div>;
  return (
    <div className="game-studio">
      {modeBar}
      <UnitySetup flash={flash} compact />
      <div className="run-head">
        <b>🎮 게임 스튜디오</b>
        <span className="badge">Unity</span>
        {view && <button className="ghost small push" onClick={() => api.game.openGuide()}>📌 가이드 창 띄우기</button>}
      </div>
      <p className="hint">
        단계마다 <b>무엇을 · 어느 창에서 · 어떻게</b> 누르는지 알려 주고, Unity에서 <b>Ctrl+S</b>로 저장하면 프로젝트 파일을 읽어서 <b>제대로 했는지 자동으로 확인</b>해요.
        막히면 가이드 창의 ❓에 물어보세요. 📸를 켜면 🎮 게임개발팀 도유니가 지금 화면을 보고 알려 줘요.
      </p>

      {unity && (
        <div className="unity-status">
          <span>{unity.hub ? '✅' : '❌'} Unity Hub</span>
          <span>{unity.editors.length ? `✅ 에디터 ${unity.editors[0].version}` : '❌ 에디터 없음'}</span>
        </div>
      )}

      <div className="tut-list">
        {list.map((t) => (
          <div key={t.id} className="tut-card">
            <div>
              <b>{t.title}</b>
              <div className="muted small">{t.desc}</div>
              <div className="guide-bar"><div style={{ width: (t.done / t.total) * 100 + '%' }} /></div>
              <div className="muted small">{t.done}/{t.total} 단계 · 📂 {t.projectName}</div>
            </div>
            <div className="col">
              <button onClick={() => start(t.id)}>{t.started ? (t.done === t.total ? '🏆 다시 보기' : '▶ 이어서') : '▶ 시작'}</button>
              {t.started && <button className="ghost small" onClick={() => api.game.openFolder(t.id)}>📁 폴더</button>}
              {t.started && <button className="ghost small" onClick={() => confirm('진행 기록을 처음부터 다시 할까요? (Unity 프로젝트 파일은 그대로)') && api.game.reset(t.id).then(setView).then(() => api.game.list().then(setList))}>↺ 처음부터</button>}
            </div>
          </div>
        ))}
        <div className="tut-card soon">
          <div><b>🔜 다음 튜토리얼</b><div className="muted small">경영 시뮬레이션 · 2D 플랫포머 · 생태계 시뮬 — 만들어 달라고 하면 추가해요.</div></div>
        </div>
      </div>

      {view && (
        <div className="steps-all">
          {view.steps.map((s, i) => <StepCard key={s.id} tid={view.tutorial.id} step={s} index={i} onChanged={setView} compact />)}
        </div>
      )}
    </div>
  );
}
