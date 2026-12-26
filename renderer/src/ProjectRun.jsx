import React, { useEffect, useRef, useState } from 'react';
import { cleanError } from './util.js';
import ProjectChecks from './ProjectChecks.jsx';

const api = window.company;
const KIND = { static: '🌐 웹', both: '🌐 웹', node: '🟩 Node', python: '🐍 Python', native: '🛠️ 빌드형', other: '📦 기타' };

// ▶ 프로젝트 실행·미리보기: 직원이 만든 결과물을 바로 실행해 보고, 오류는 직원에게 다시 맡긴다
export default function ProjectRun({ project, agents, currentAgent, autoStart, onAutoStarted, onAskFix, onShowAgent, flash }) {
  const id = project ? `p:${project.name}` : null;
  const [info, setInfo] = useState(null);
  const [tools, setTools] = useState([]);
  const [logs, setLogs] = useState([]);
  const [custom, setCustom] = useState('');
  const [error, setError] = useState('');
  const [fixer, setFixer] = useState('');
  const [guiding, setGuiding] = useState(false);
  const logEnd = useRef(null);

  async function load() {
    if (!id) return;
    try {
      const i = await api.market.info(id);
      setInfo(i);
      if (i.needs?.length) setTools(await api.market.requirements(id));
      else setTools([]);
    } catch (err) {
      setError(cleanError(err));
    }
  }

  useEffect(() => {
    setInfo(null);
    setError('');
    setCustom('');
    if (!id) return;
    load();
    api.market.logs(id).then(setLogs);
    const offs = [
      api.market.on('app-log', (e) => e.id === id && setLogs((l) => [...l, e.line].slice(-400))),
      api.market.on('apps-changed', load),
      api.market.on('app-stopped', (e) => e.id === id && load()),
      api.market.on('app-url', (e) => e.id === id && load()),
    ];
    return () => offs.forEach((off) => off());
  }, [id]);

  useEffect(() => {
    logEnd.current?.scrollIntoView({ block: 'nearest' });
  }, [logs]);

  // 프로젝트 목록의 ▶ 버튼으로 들어오면 첫 번째 실행 방법으로 바로 실행
  useEffect(() => {
    if (autoStart && info && !info.running && info.runOptions?.length) {
      onAutoStarted?.();
      start(info.runOptions[0].id);
    } else if (autoStart && info) onAutoStarted?.();
  }, [autoStart, info]);

  useEffect(() => {
    setFixer(currentAgent?.id || agents.find((a) => a.departmentId === 'dev')?.id || agents[0]?.id || '');
  }, [currentAgent?.id, agents.length]);

  async function start(optionId, cmd) {
    setError('');
    setLogs([]);
    try {
      await api.market.start(id, optionId, cmd);
      load();
    } catch (err) {
      setError(cleanError(err));
    }
  }

  async function terminal(optionId, cmd) {
    try {
      const r = await api.market.terminal(id, optionId, cmd);
      if (!r.opened) setError('터미널에서 직접 실행하세요: ' + r.command);
    } catch (err) {
      setError(cleanError(err));
    }
  }

  async function guide() {
    setGuiding(true);
    try {
      const g = await api.market.guide(id);
      if (g.cmd) setCustom([g.setup, g.cmd].filter(Boolean).join(' && '));
      load();
    } catch (err) {
      setError(cleanError(err));
    } finally {
      setGuiding(false);
    }
  }

  // 오류를 직원에게 맡기기
  function askFix() {
    const errs = info.errors.slice(-25).join('\n');
    const tail = logs.slice(-30).join('\n');
    const how = info.running?.option || info.lastRun?.option || '실행';
    onAskFix(
      fixer,
      `프로젝트를 "${how}"로 실행했더니 오류가 났어. 원인을 찾아서 고쳐줘. 고친 다음 무엇이 문제였는지 짧게 알려줘.\n\n[오류로 보이는 줄]\n${errs}\n\n[마지막 로그]\n${tail}`
    );
  }

  if (!project) return <p className="tip">왼쪽에서 프로젝트를 고르거나, 프로젝트 옆 ▶ 버튼을 누르세요.</p>;
  if (!info) return <p className="tip">{error ? `⚠️ ${error}` : '확인 중...'}</p>;

  const missing = tools.filter((t) => !t.ok);
  const running = info.running;

  return (
    <div className="project-run">
      <div className="run-head">
        <b>📂 {project.name}</b>
        <span className="badge">{KIND[info.kind] || KIND.other}</span>
        {running ? <span className="badge run">● 실행 중</span> : info.lastRun && <span className="badge">마지막 실행: 종료 코드 {info.lastRun.exitCode ?? '-'}</span>}
        <button className="ghost small push" onClick={() => api.market.openFolder(id)}>📁 폴더</button>
      </div>
      {error && <p className="error">⚠️ {error}</p>}

      {tools.length > 0 && (
        <div className="reqs">
          <div className="reqs-head"><b>🧾 준비물</b><button className="link" onClick={load}>다시 확인</button></div>
          {tools.map((t) => (
            <div key={t.id} className={'req ' + (t.ok ? 'ok' : 'no')}>
              <span>{t.ok ? '✅' : '❌'} {t.label}</span>
              <span className="muted small">{t.ok ? t.version : '설치 필요'}</span>
              {!t.ok && (
                <span className="req-actions">
                  {t.winget && <button onClick={() => api.market.installTool(t.id)}>자동 설치</button>}
                  <button className="ghost" onClick={() => api.market.openExternal(t.url)}>설치 페이지 ↗</button>
                </span>
              )}
            </div>
          ))}
          {missing.length > 0 && <p className="hint">👉 ❌ 표시된 것을 먼저 설치하고 <b>다시 확인</b>을 누르세요.</p>}
        </div>
      )}
      {info.notes?.map((n) => <div key={n} className="note-line">💬 {n}</div>)}

      <div className="repo-actions">
        {running ? (
          <>
            {running.url && <button onClick={() => api.market.openUrl(running.url, project.name)}>🪟 미리보기 창</button>}
            <button className="danger" onClick={() => api.market.stop(id)}>⏹ 중지</button>
            <span className="muted small">{running.option}{running.url ? ` · ${running.url}` : ' · 주소 기다리는 중...'}</span>
          </>
        ) : (
          <>
            {info.runOptions.map((o, i) => (
              <button key={o.id} className={i === 0 ? '' : 'ghost'} onClick={() => start(o.id)} title={o.detail || o.cmd || ''}>▶ {o.label}</button>
            ))}
            {info.runOptions[0] && info.runOptions[0].id !== 'static' && (
              <button className="ghost" onClick={() => terminal(info.runOptions[0].id)} title="키보드 입력이 필요한 프로그램용">⌨️ 터미널</button>
            )}
          </>
        )}
      </div>

      {!running && !info.runOptions.length && (
        <div className="warn-box">
          아직 실행할 수 있는 파일을 못 찾았어요. 직원에게 <b>"실행할 수 있게 index.html(또는 package.json의 start 스크립트)을 만들어줘"</b>라고 지시하거나, 아래 <b>🧭 실행 방법 안내</b>를 받아 보세요.
        </div>
      )}

      {!running && (
        <div className="row custom-cmd">
          <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="직접 실행할 명령 (예: npm run dev, python app.py)" />
          <button disabled={!custom.trim()} onClick={() => start('custom', custom)}>실행</button>
          <button className="ghost" disabled={guiding} onClick={guide}>{guiding ? '🧭 작성 중...' : '🧭 실행 방법 안내'}</button>
        </div>
      )}

      {info.errors?.length > 0 && (
        <div className="fix-box">
          <b>⚠️ 오류로 보이는 줄 {info.errors.length}개</b>
          <pre className="app-log small-log">{info.errors.slice(-6).join('\n')}</pre>
          <div className="row">
            <select value={fixer} onChange={(e) => setFixer(e.target.value)}>
              {agents.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.title} ({a.modelLabel})</option>)}
            </select>
            <button onClick={askFix} disabled={!fixer}>🛠️ 고쳐달라고 하기</button>
          </div>
          <p className="hint">오류 내용과 로그를 담아서 그 직원에게 이 프로젝트 작업으로 맡겨요. 고친 파일은 결재를 거쳐 저장되고, 실행 중이면 미리보기가 자동으로 새로고침돼요.</p>
        </div>
      )}

      {info.guide && (
        <details className="review-box">
          <summary>🧭 {info.guide.by}의 실행 안내</summary>
          <div className="op-body">{info.guide.text}</div>
        </details>
      )}

      <ProjectChecks project={project} fixer={fixer} onAskFix={onAskFix} onShowAgent={onShowAgent || (() => {})} flash={flash || (() => {})} />

      <pre className="app-log run-log">{logs.length ? logs.join('\n') : '여기에 실행 로그가 나와요.'}<span ref={logEnd} /></pre>
      <p className="hint">🔁 실행 중에 직원이 파일을 고치면 미리보기 창이 자동으로 새로고침돼요.</p>
    </div>
  );
}
