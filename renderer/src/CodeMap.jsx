import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;

// 🗺️ 코드 지도: 직원이 프로젝트에서 일할 때 먼저 보는 "파일 안내도"
export default function CodeMap({ project }) {
  const [info, setInfo] = useState(null);
  const [settings, setSettings] = useState(null);
  useEffect(() => { api.settings.get().then((r) => setSettings(r.settings)); }, []);
  async function onToggle(v) {
    setSettings(await api.settings.set({ codeMap: v }));
  }
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    if (!project) return;
    setBusy(true);
    setError('');
    try {
      setInfo(await api.codemap.info(project.name));
    } catch (err) {
      setError(cleanError(err));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    setInfo(null);
    load();
    return api.on('versions-changed', (e) => e?.projectName === project?.name && load()); // 작업 후 자동 갱신
  }, [project?.name]);

  if (!project) return <p className="tip">왼쪽에서 프로젝트를 고르세요.</p>;
  if (!info) return <p className="tip">{error ? `⚠️ ${error}` : '지도 만드는 중...'}</p>;

  const on = settings?.codeMap !== false;
  const ratio = info.estCodeTokens ? Math.max(1, Math.round(info.estCodeTokens / Math.max(info.estMapTokens, 1))) : 0;

  return (
    <div className="codemap">
      <div className="run-head">
        <b>🗺️ {project.name} 코드 지도</b>
        <span className={'badge' + (on ? ' run' : '')}>{on ? '● 직원 작업에 사용 중' : '○ 꺼짐'}</span>
        <button className="ghost small push" disabled={busy} onClick={load}>{busy ? '만드는 중...' : '🔄 다시 만들기'}</button>
      </div>

      <div className="cm-stats">
        <div><b>{info.files.toLocaleString()}</b><span>파일</span></div>
        <div><b>{info.lines.toLocaleString()}</b><span>줄</span></div>
        <div><b>~{info.estMapTokens.toLocaleString()}</b><span>지도 크기 (토큰)</span></div>
        <div><b>~{info.estCodeTokens.toLocaleString()}</b><span>코드 전체 (토큰)</span></div>
      </div>

      <div className="cm-explain">
        <div>직원이 이 프로젝트에서 일을 시작할 때 이 지도를 먼저 받아요.</div>
        <pre className="cm-flow">{`지도 없이: 폴더 훑기 → 파일 열기 → 아니네 → 다른 파일 열기 → … (매번 입력 토큰)
지도 있음: 지도 보기 (~${info.estMapTokens.toLocaleString()}토큰) → 필요한 파일만 열기`}</pre>
        {ratio > 1 && <div className="hint">지도는 코드 전체의 약 <b>1/{ratio}</b> 크기예요. 실제 절약량은 작업마다 달라요 (💰 사용량에서 확인).</div>}
        <div className="hint">AI 없이 규칙으로 만들어서 <b>지도 만들기는 0원</b>이에요. 바뀐 파일만 다시 읽어요 (이번에 {info.reparsed}개).</div>
      </div>

      <label className="switch">
        <input type="checkbox" checked={on} onChange={(e) => onToggle(e.target.checked)} />
        <span>프로젝트 작업·짝꿍 리뷰 때 직원에게 코드 지도 전달</span>
      </label>

      <details open>
        <summary className="muted small">지도 내용 보기 (직원이 받는 그대로)</summary>
        <pre className="app-log cm-text">{info.text}</pre>
      </details>
      <p className="hint">· 함수·클래스·내보내기·라우트 &nbsp; → 연결된 파일. node_modules, dist, 이미지 같은 파일은 빼요.</p>
    </div>
  );
}
