import React, { useEffect, useRef, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const KIND = {
  static: { label: '🌐 웹 앱', desc: '바로 실행 가능' },
  both: { label: '🌐 웹 앱', desc: '바로 실행 가능 (Node 실행도 가능)' },
  node: { label: '🟩 Node 앱', desc: 'npm install 후 실행 (PC에 Node.js 필요)' },
  python: { label: '🐍 Python', desc: '아직 실행 미지원 · 프로젝트로 가져와서 활용' },
  other: { label: '📦 기타', desc: '실행 방법을 몰라요 · 폴더 열기로 확인' },
};
const VERDICT = { 안전: 'v-safe', 주의: 'v-warn', 위험: 'v-danger' };
const fmtStars = (n) => (n >= 1000 ? (n / 1000).toFixed(1) + 'k' : n);

// 🧰 앱 마켓: GitHub에서 찾기 → 받기 → 내 앱에서 실행
export default function Market({ onImported }) {
  const [view, setView] = useState('browse'); // browse | mine
  const [categories, setCategories] = useState([]);
  const [category, setCategory] = useState('games');
  const [q, setQ] = useState('');
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [apps, setApps] = useState([]);
  const [progress, setProgress] = useState({}); // fullName -> { msg, ratio }
  const [logs, setLogs] = useState({}); // id -> lines
  const [confirm, setConfirm] = useState(null); // { id, script, commands }
  const [reviewing, setReviewing] = useState({});
  const [openLog, setOpenLog] = useState(null);
  const logEnd = useRef(null);

  async function loadApps() {
    setApps(await api.market.list());
  }

  useEffect(() => {
    api.market.categories().then(setCategories);
    loadApps();
    const offs = [
      api.market.on('apps-changed', loadApps),
      api.market.on('install-progress', (p) => setProgress((s) => ({ ...s, [p.fullName]: p }))),
      api.market.on('app-log', ({ id, line }) => setLogs((s) => ({ ...s, [id]: [...(s[id] || []), line].slice(-300) }))),
    ];
    return () => offs.forEach((off) => off());
  }, []);

  useEffect(() => {
    search();
  }, [category]);

  useEffect(() => {
    logEnd.current?.scrollIntoView({ block: 'nearest' });
  }, [logs, openLog]);

  async function search(e) {
    e?.preventDefault();
    setLoading(true);
    setError('');
    try {
      setResult(await api.market.search(q, category, 1));
    } catch (err) {
      setError(cleanError(err));
    } finally {
      setLoading(false);
    }
  }

  async function install(item) {
    setError('');
    try {
      await api.market.install(item.fullName, item);
      setView('mine');
    } catch (err) {
      setError(cleanError(err));
    }
  }

  // 실행 전 확인: 어떤 명령이 실행되는지 보여 준다
  function askRun(app, script) {
    const commands = script === 'static'
      ? [`내 PC 안에서만 열리는 웹 서버로 ${app.html} 열기`]
      : [...(app.hasModules ? [] : ['npm install  (다른 사람이 정한 패키지를 내려받아요)']), `npm run ${script}  →  ${app.scriptCommands?.[script] || ''}`];
    setConfirm({ id: app.id, script, commands, installScripts: script === 'static' ? [] : app.installScripts, review: app.review });
  }

  async function run() {
    const c = confirm;
    setConfirm(null);
    setLogs((s) => ({ ...s, [c.id]: [] }));
    setOpenLog(c.id);
    try {
      await api.market.start(c.id, c.script);
    } catch (err) {
      setError(cleanError(err));
    }
  }

  async function review(app) {
    setReviewing((s) => ({ ...s, [app.id]: true }));
    try {
      await api.market.review(app.id);
    } catch (err) {
      setError(cleanError(err));
    } finally {
      setReviewing((s) => ({ ...s, [app.id]: false }));
      loadApps();
    }
  }

  async function toProject(app) {
    try {
      const p = await api.market.toProject(app.id);
      onImported?.(p.name);
    } catch (err) {
      setError(cleanError(err));
    }
  }

  const installed = new Set(apps.map((a) => a.fullName));

  return (
    <div className="market">
      <div className="market-bar">
        <button className={view === 'browse' ? 'on' : ''} onClick={() => setView('browse')}>🔎 찾아보기</button>
        <button className={view === 'mine' ? 'on' : ''} onClick={() => setView('mine')}>📦 내 앱 {apps.length > 0 && <span className="count">{apps.length}</span>}</button>
        <span className="muted small">GitHub 공개 프로그램</span>
      </div>
      {error && <p className="error">⚠️ {error}</p>}

      {view === 'browse' && (
        <>
          <form className="row" onSubmit={search}>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="검색어 (예: todo app, tetris, markdown editor)" />
            <button>검색</button>
          </form>
          <div className="dept-pick" style={{ margin: '8px 0' }}>
            <button className={!category ? 'on' : ''} onClick={() => setCategory('')}>⭐ 전체 인기</button>
            {categories.map((c) => (
              <button key={c.id} className={category === c.id ? 'on' : ''} onClick={() => setCategory(c.id)}>{c.label}</button>
            ))}
          </div>
          {loading && <p className="tip">검색 중...</p>}
          {result && !loading && (
            <div className="repo-grid">
              {result.items.map((r) => {
                const p = progress[r.fullName];
                const busy = p && p.ratio !== 1 && p.ratio !== null;
                return (
                  <div key={r.fullName} className="repo">
                    <div className="repo-head">
                      <b title={r.fullName}>{r.name}</b>
                      <span className="stars">★ {fmtStars(r.stars)}</span>
                    </div>
                    <div className="repo-owner">{r.owner}{r.archived && ' · 보관됨(업데이트 중단)'}</div>
                    <div className="repo-desc">{r.description || '설명 없음'}</div>
                    <div className="repo-tags">
                      {r.language && <span className="badge">{r.language}</span>}
                      <span className={'badge' + (r.license ? '' : ' warn')}>{r.license ? `📜 ${r.license}` : '📜 라이선스 없음'}</span>
                      <span className="badge">{(r.sizeKb / 1024).toFixed(1)}MB</span>
                    </div>
                    <div className="repo-actions">
                      {installed.has(r.fullName) ? (
                        <button className="ghost" onClick={() => setView('mine')}>✓ 받음</button>
                      ) : busy ? (
                        <span className="muted small">{p.msg}</span>
                      ) : (
                        <button onClick={() => install(r)}>⬇️ 받기</button>
                      )}
                      <button className="ghost" onClick={() => api.market.openExternal(r.url)}>GitHub ↗</button>
                    </div>
                  </div>
                );
              })}
              {result.items.length === 0 && <p className="tip">검색 결과가 없어요.</p>}
            </div>
          )}
          <p className="hint">💡 별(★)이 많고, 최근까지 업데이트되고, 라이선스(MIT 등)가 있는 저장소가 믿을 만해요. 라이선스가 없으면 개인 공부용으로만 쓰세요.</p>
        </>
      )}

      {view === 'mine' && (
        <div className="my-apps">
          <div className="warn-box">
            ⚠️ 다른 사람이 만든 코드예요. 실행 전에 <b>🔍 AI 보안 검토</b>를 먼저 받아 보세요. 받은 앱에는 내 API 키가 전달되지 않고, 웹 앱은 격리된 창에서 열려요.
          </div>
          {apps.length === 0 && <p className="tip">아직 받은 앱이 없어요. 🔎 찾아보기에서 받아 보세요.</p>}
          {apps.map((a) => {
            const k = KIND[a.kind] || KIND.other;
            const canStatic = (a.kind === 'static' || a.kind === 'both') && a.html;
            return (
              <div key={a.id} className="app-card">
                <div className="repo-head">
                  <b>{a.name || a.id}</b>
                  <span className="badge">{k.label}</span>
                  {a.running && <span className="badge run">● 실행 중</span>}
                  {a.review && <span className={'badge ' + (VERDICT[a.review.verdict] || 'v-warn')}>🔍 {a.review.verdict}</span>}
                  {a.stars != null && <span className="stars">★ {fmtStars(a.stars)}</span>}
                </div>
                <div className="repo-desc">{a.description}</div>
                <div className="muted small">{k.desc}{a.license ? ` · 📜 ${a.license}` : ' · 📜 라이선스 없음'}</div>

                <div className="repo-actions">
                  {a.running ? (
                    <>
                      {a.running.url && <button onClick={() => api.market.openUrl(a.running.url, a.name)}>🪟 창 열기</button>}
                      <button className="danger" onClick={() => api.market.stop(a.id)}>⏹ 중지</button>
                    </>
                  ) : (
                    <>
                      {canStatic && <button onClick={() => askRun(a, 'static')}>▶ 실행</button>}
                      {(a.kind === 'node' || a.kind === 'both') && a.scripts.map((s) => (
                        <button key={s} className={canStatic ? 'ghost' : ''} onClick={() => askRun(a, s)}>▶ npm run {s}</button>
                      ))}
                    </>
                  )}
                  <button className="ghost" onClick={() => review(a)} disabled={reviewing[a.id]}>{reviewing[a.id] ? '🔍 검토 중...' : '🔍 AI 보안 검토'}</button>
                  <button className="ghost" onClick={() => toProject(a)} title="직원들이 고치거나 공부할 수 있게 프로젝트로 복사">📂 프로젝트로</button>
                  <button className="ghost" onClick={() => api.market.openFolder(a.id)}>📁</button>
                  <button className="ghost" onClick={() => setOpenLog(openLog === a.id ? null : a.id)}>📜 로그</button>
                  {!a.running && <button className="ghost del" onClick={() => api.market.remove(a.id)} title="삭제">🗑</button>}
                </div>

                {confirm?.id === a.id && (
                  <div className="confirm-run">
                    <b>이 명령을 실행할까요?</b>
                    {confirm.commands.map((c) => <code key={c}>{c}</code>)}
                    {confirm.installScripts.length > 0 && <p className="error">⚠️ 설치할 때 자동 실행되는 스크립트가 있어요: {confirm.installScripts.join(' / ')}</p>}
                    {!confirm.review && <p className="muted small">아직 AI 보안 검토를 안 받았어요.</p>}
                    {confirm.review?.verdict === '위험' && <p className="error">⚠️ AI 보안 검토 결과가 "위험"이에요. 실행하지 않는 걸 추천해요.</p>}
                    <div className="row-btns">
                      <button onClick={run}>실행</button>
                      <button className="ghost" onClick={() => setConfirm(null)}>취소</button>
                    </div>
                  </div>
                )}
                {a.review && <details className="review-box"><summary>🔍 {a.review.reviewer}의 보안 검토 ({a.review.verdict})</summary><div className="op-body">{a.review.text}</div><div className="meta">{a.review.meta}</div></details>}
                {openLog === a.id && (
                  <pre className="app-log">{(logs[a.id] || []).join('\n') || '로그 없음'}<span ref={logEnd} /></pre>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
