import React, { useEffect, useRef, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const KIND = {
  static: '🌐 웹 앱',
  both: '🌐 웹 앱',
  node: '🟩 Node 앱',
  python: '🐍 Python',
  native: '🛠️ 빌드형',
  release: '🪟 설치 파일',
  other: '📦 기타',
};
const VERDICT = { 안전: 'v-safe', 주의: 'v-warn', 위험: 'v-danger' };
const fmtStars = (n) => (n >= 1000 ? (n / 1000).toFixed(1) + 'k' : n);
const fmtSize = (b) => (b >= 1073741824 ? (b / 1073741824).toFixed(1) + 'GB' : (b / 1048576).toFixed(1) + 'MB');

// 🧰 앱 마켓: GitHub에서 찾기 → 받기(소스 또는 설치 파일) → 준비물 확인 → 실행
export default function Market({ onImported }) {
  const [view, setView] = useState('browse');
  const [categories, setCategories] = useState([]);
  const [category, setCategory] = useState('games');
  const [q, setQ] = useState('');
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [apps, setApps] = useState([]);
  const [progress, setProgress] = useState({});
  const [logs, setLogs] = useState({});
  const [releases, setReleases] = useState({}); // fullName -> { loading, data, error }
  const [reqs, setReqs] = useState({}); // appId -> tool status[]
  const [busy, setBusy] = useState({}); // `${id}:${what}` -> true
  const [confirm, setConfirm] = useState(null);
  const [custom, setCustom] = useState({}); // appId -> command
  const [openLog, setOpenLog] = useState(null);
  const logEnd = useRef(null);

  const loadApps = async () => setApps(await api.market.list());
  const setBusyKey = (k, v) => setBusy((s) => ({ ...s, [k]: v }));
  const fail = (err) => setError(cleanError(err));

  useEffect(() => {
    api.market.categories().then(setCategories);
    loadApps();
    const offs = [
      api.market.on('apps-changed', loadApps),
      api.market.on('install-progress', (p) => setProgress((s) => ({ ...s, [p.fullName]: p }))),
      api.market.on('app-log', ({ id, line }) => setLogs((s) => ({ ...s, [id]: [...(s[id] || []), line].slice(-400) }))),
    ];
    return () => offs.forEach((off) => off());
  }, []);
  useEffect(() => {
    search();
  }, [category]);
  useEffect(() => {
    logEnd.current?.scrollIntoView({ block: 'nearest' });
  }, [logs, openLog]);
  // 내 앱 화면에 들어오면 준비물(필요한 도구) 확인
  useEffect(() => {
    if (view === 'mine') apps.filter((a) => a.needs?.length && !reqs[a.id]).forEach((a) => checkReqs(a.id));
  }, [view, apps]);

  async function search(e) {
    e?.preventDefault();
    setLoading(true);
    setError('');
    try {
      setResult(await api.market.search(q, category, 1));
    } catch (err) {
      fail(err);
    } finally {
      setLoading(false);
    }
  }

  async function checkReqs(id) {
    try {
      const list = await api.market.requirements(id);
      setReqs((s) => ({ ...s, [id]: list }));
    } catch {
      /* 확인 실패는 무시 */
    }
  }

  async function install(item) {
    setError('');
    try {
      await api.market.install(item.fullName, item);
      setView('mine');
    } catch (err) {
      fail(err);
    }
  }

  async function loadReleases(fullName) {
    setReleases((s) => ({ ...s, [fullName]: { loading: true } }));
    try {
      const data = await api.market.releases(fullName);
      setReleases((s) => ({ ...s, [fullName]: { data } }));
    } catch (err) {
      setReleases((s) => ({ ...s, [fullName]: { error: cleanError(err) } }));
    }
  }

  async function downloadAsset(fullName, asset, hint) {
    setError('');
    try {
      await api.market.downloadRelease(fullName, asset, hint);
      setView('mine');
    } catch (err) {
      fail(err);
    }
  }

  function askRun(app, opt) {
    const commands = opt.id === 'static' ? [`내 PC 안에서만 열리는 웹 서버로 ${app.html} 열기`] : [opt.setup && `준비: ${opt.setup}`, `실행: ${opt.cmd}`].filter(Boolean);
    const missing = (reqs[app.id] || []).filter((t) => (opt.needs || []).includes(t.id) && !t.ok);
    setConfirm({ id: app.id, opt, commands, missing, installScripts: opt.id.startsWith('node') ? app.installScripts : [], review: app.review });
  }

  async function run(terminal = false) {
    const c = confirm;
    setConfirm(null);
    try {
      if (terminal) {
        const r = await api.market.terminal(c.id, c.opt.id, c.opt.custom);
        if (!r.opened) setError('터미널에서 직접 실행하세요: ' + r.command);
        return;
      }
      setLogs((s) => ({ ...s, [c.id]: [] }));
      setOpenLog(c.id);
      await api.market.start(c.id, c.opt.id, c.opt.custom);
    } catch (err) {
      fail(err);
    }
  }

  async function withBusy(id, what, fn) {
    setBusyKey(`${id}:${what}`, true);
    try {
      await fn();
    } catch (err) {
      fail(err);
    } finally {
      setBusyKey(`${id}:${what}`, false);
      loadApps();
    }
  }

  const installed = new Set(apps.map((a) => a.fullName));

  // 릴리스(설치 파일) 목록 — 찾아보기 카드와 내 앱 카드에서 같이 쓴다
  const ReleaseList = ({ fullName, hint }) => {
    const r = releases[fullName];
    if (!r) return null;
    if (r.loading) return <p className="muted small">설치 파일 확인 중...</p>;
    if (r.error) return <p className="error">⚠️ {r.error}</p>;
    const { data } = r;
    return (
      <div className="release-list">
        {data.tag && <div className="muted small">최신 버전 {data.tag}</div>}
        {data.message && <div className="muted small">{data.message}</div>}
        {data.assets.slice(0, 8).map((a) => {
          const p = progress[fullName];
          const downloading = p && p.asset === a.name && p.ratio !== 1 && p.ratio !== null;
          return (
            <div key={a.name} className={'asset' + (a.windows ? '' : ' dim')}>
              <span title={a.name}>{a.windows ? '🪟' : '⛔'} {a.name}</span>
              <span className="muted small">{fmtSize(a.size)}</span>
              {downloading ? <span className="muted small">{Math.round((p.ratio || 0) * 100)}%</span> : a.windows && <button onClick={() => downloadAsset(fullName, a, hint)}>받기</button>}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="market">
      <div className="market-bar">
        <button className={view === 'browse' ? 'on' : ''} onClick={() => setView('browse')}>🔎 찾아보기</button>
        <button className={view === 'mine' ? 'on' : ''} onClick={() => setView('mine')}>📦 내 앱 {apps.length > 0 && <span className="count">{apps.length}</span>}</button>
        <span className="muted small">GitHub 공개 프로그램 · Node.js·Python 내장</span>
      </div>
      {error && <p className="error" onClick={() => setError('')}>⚠️ {error}</p>}

      {view === 'browse' && (
        <>
          <form className="row" onSubmit={search}>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="검색어 (예: todo app, tetris, markdown editor, screen recorder)" />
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
                const downloading = p && !p.asset && p.ratio !== 1 && p.ratio !== null;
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
                      <span className="badge">{fmtSize(r.sizeKb * 1024)}</span>
                    </div>
                    <div className="repo-actions">
                      {installed.has(r.fullName) ? (
                        <button className="ghost" onClick={() => setView('mine')}>✓ 받음</button>
                      ) : downloading ? (
                        <span className="muted small">{p.msg}</span>
                      ) : (
                        <button onClick={() => install(r)} title="소스 코드를 받아서 내장 Node·Python으로 실행">⬇️ 소스 받기</button>
                      )}
                      <button className="ghost" onClick={() => loadReleases(r.fullName)} title="완성된 설치 파일(.exe 등)이 있는지 확인">🪟 설치 파일</button>
                      <button className="ghost" onClick={() => api.market.openExternal(r.url)}>↗</button>
                    </div>
                    <ReleaseList fullName={r.fullName} hint={r} />
                  </div>
                );
              })}
              {result.items.length === 0 && <p className="tip">검색 결과가 없어요.</p>}
            </div>
          )}
          <p className="hint">💡 <b>소스 받기</b>는 코드를 받아서 실행하고, <b>🪟 설치 파일</b>은 개발자가 미리 만들어 둔 .exe·.msi·.zip을 받아요. 일반 프로그램이라면 설치 파일 쪽이 더 쉬워요.</p>
        </>
      )}

      {view === 'mine' && (
        <div className="my-apps">
          <div className="warn-box">
            ⚠️ 다른 사람이 만든 코드예요. 실행 전에 <b>🔍 AI 보안 검토</b>를 먼저 받아 보세요. 받은 앱에는 내 API 키가 전달되지 않아요.
          </div>
          {apps.length === 0 && <p className="tip">아직 받은 앱이 없어요. 🔎 찾아보기에서 받아 보세요.</p>}
          {apps.map((a) => {
            const tools = reqs[a.id] || [];
            const missing = tools.filter((t) => !t.ok);
            return (
              <div key={a.id} className="app-card">
                <div className="repo-head">
                  <b>{a.name || a.id}</b>
                  <span className="badge">{KIND[a.kind] || KIND.other}</span>
                  {a.running && <span className="badge run">● 실행 중</span>}
                  {a.review && <span className={'badge ' + (VERDICT[a.review.verdict] || 'v-warn')}>🔍 {a.review.verdict}</span>}
                  {a.stars != null && <span className="stars">★ {fmtStars(a.stars)}</span>}
                </div>
                {a.description && <div className="repo-desc">{a.description}</div>}

                {/* 🧾 준비물 */}
                {a.needs?.length > 0 && (
                  <div className="reqs">
                    <div className="reqs-head">
                      <b>🧾 준비물</b>
                      <button className="link" onClick={() => checkReqs(a.id)}>다시 확인</button>
                    </div>
                    {tools.length === 0 && <span className="muted small">확인 중...</span>}
                    {tools.map((t) => (
                      <div key={t.id} className={'req ' + (t.ok ? 'ok' : 'no')}>
                        <span>{t.ok ? '✅' : '❌'} {t.label}</span>
                        <span className="muted small">{t.ok ? t.version : '설치 필요'}</span>
                        {!t.ok && (
                          <span className="req-actions">
                            {t.winget && <button onClick={() => api.market.installTool(t.id)} title={`winget install ${t.winget}`}>자동 설치</button>}
                            <button className="ghost" onClick={() => api.market.openExternal(t.url)}>설치 페이지 ↗</button>
                          </span>
                        )}
                      </div>
                    ))}
                    {missing.length > 0 && <p className="hint">👉 ❌ 표시된 것을 먼저 설치하세요. <b>자동 설치</b>를 누르면 설치 창이 뜨고, 끝나면 <b>다시 확인</b>을 누르면 돼요.</p>}
                    {tools.length > 0 && missing.length === 0 && <p className="hint">👍 준비물이 다 있어요. 바로 실행할 수 있어요.</p>}
                  </div>
                )}
                {a.notes?.map((n) => <div key={n} className="note-line">💬 {n}</div>)}

                {/* ▶ 실행 방법 */}
                <div className="repo-actions">
                  {a.running ? (
                    <>
                      {a.running.url && <button onClick={() => api.market.openUrl(a.running.url, a.name)}>🪟 창 열기</button>}
                      <button className="danger" onClick={() => api.market.stop(a.id)}>⏹ 중지</button>
                      <span className="muted small">{a.running.option}</span>
                    </>
                  ) : (
                    a.runOptions?.map((o, i) => (
                      <button key={o.id} className={i === 0 ? '' : 'ghost'} onClick={() => askRun(a, o)} title={o.detail || o.cmd || ''}>▶ {o.label}</button>
                    ))
                  )}
                  {!a.running && !a.runOptions?.length && a.kind !== 'release' && <span className="muted small">자동으로 찾은 실행 방법이 없어요 → 🧭 AI 설치 안내를 받아 보세요</span>}
                </div>

                {/* 🪟 받은 설치 파일 */}
                {a.downloads?.length > 0 && (
                  <div className="release-list">
                    <div className="muted small">받은 설치 파일 · 실행하면 Windows가 직접 열어요 (처음엔 파란 경고창 → 추가 정보 → 실행)</div>
                    {a.downloads.map((f) => (
                      <div key={f} className="asset">
                        <span title={f}>🪟 {f.split(/[\\/]/).slice(-2).join('/')}</span>
                        <button onClick={() => api.market.launch(a.id, f).catch(fail)}>▶ 실행</button>
                      </div>
                    ))}
                  </div>
                )}

                {/* 직접 명령 */}
                {a.kind !== 'release' && (
                  <div className="row custom-cmd">
                    <input value={custom[a.id] ?? (a.guide?.cmd || '')} onChange={(e) => setCustom((s) => ({ ...s, [a.id]: e.target.value }))} placeholder="직접 실행할 명령 (예: npm run dev, python app.py)" />
                    <button disabled={!!a.running || !(custom[a.id] ?? a.guide?.cmd)} onClick={() => askRun(a, { id: 'custom', cmd: custom[a.id] ?? a.guide?.cmd, setup: custom[a.id] ? null : a.guide?.setup, custom: [custom[a.id] ? null : a.guide?.setup, custom[a.id] ?? a.guide?.cmd].filter(Boolean).join(' && '), needs: a.needs })}>실행</button>
                  </div>
                )}

                <div className="repo-actions">
                  {a.kind !== 'release' && <button className="ghost" onClick={() => withBusy(a.id, 'guide', () => api.market.guide(a.id))} disabled={busy[`${a.id}:guide`]}>{busy[`${a.id}:guide`] ? '🧭 안내 작성 중...' : '🧭 AI 설치 안내'}</button>}
                  {a.kind !== 'release' && <button className="ghost" onClick={() => withBusy(a.id, 'review', () => api.market.review(a.id))} disabled={busy[`${a.id}:review`]}>{busy[`${a.id}:review`] ? '🔍 검토 중...' : '🔍 AI 보안 검토'}</button>}
                  <button className="ghost" onClick={() => loadReleases(a.fullName)}>🪟 설치 파일</button>
                  {a.kind !== 'release' && <button className="ghost" onClick={() => api.market.toProject(a.id).then((p) => onImported?.(p.name)).catch(fail)} title="직원들이 고치거나 공부할 수 있게 프로젝트로 복사">📂 프로젝트로</button>}
                  <button className="ghost" onClick={() => api.market.openFolder(a.id)}>📁</button>
                  <button className="ghost" onClick={() => setOpenLog(openLog === a.id ? null : a.id)}>📜 로그</button>
                  {!a.running && <button className="ghost del" onClick={() => api.market.remove(a.id)} title="삭제">🗑</button>}
                </div>
                <ReleaseList fullName={a.fullName} hint={a} />

                {confirm?.id === a.id && (
                  <div className="confirm-run">
                    <b>이 명령을 실행할까요?</b>
                    {confirm.commands.map((c) => <code key={c}>{c}</code>)}
                    {confirm.missing.length > 0 && <p className="error">⚠️ 준비물이 없어요: {confirm.missing.map((t) => t.label).join(', ')} — 먼저 설치하세요.</p>}
                    {confirm.installScripts?.length > 0 && <p className="error">⚠️ 설치할 때 자동 실행되는 스크립트가 있어요: {confirm.installScripts.join(' / ')}</p>}
                    {!confirm.review && <p className="muted small">아직 AI 보안 검토를 안 받았어요.</p>}
                    {confirm.review?.verdict === '위험' && <p className="error">⚠️ AI 보안 검토 결과가 "위험"이에요. 실행하지 않는 걸 추천해요.</p>}
                    <div className="row-btns">
                      <button onClick={() => run(false)}>실행</button>
                      {confirm.opt.id !== 'static' && <button className="ghost" onClick={() => run(true)} title="키보드 입력이 필요한 프로그램은 터미널 창에서 실행하세요">⌨️ 터미널 창에서 실행</button>}
                      <button className="ghost" onClick={() => setConfirm(null)}>취소</button>
                    </div>
                  </div>
                )}

                {a.guide && (
                  <details className="review-box" open>
                    <summary>🧭 {a.guide.by}의 설치·실행 안내</summary>
                    <div className="op-body">{a.guide.text}</div>
                    {a.guide.cmd && <p className="muted small">↑ 안내된 명령이 "직접 실행할 명령" 칸에 들어가 있어요. 실행을 누르면 돼요.</p>}
                    <div className="meta">{a.guide.meta}</div>
                  </details>
                )}
                {a.readme?.text && (
                  <details className="review-box">
                    <summary>📖 README의 설치·사용 방법 ({a.readme.file})</summary>
                    <pre className="readme">{a.readme.text}</pre>
                  </details>
                )}
                {a.review && (
                  <details className="review-box">
                    <summary>🔍 {a.review.reviewer}의 보안 검토 ({a.review.verdict})</summary>
                    <div className="op-body">{a.review.text}</div>
                    <div className="meta">{a.review.meta}</div>
                  </details>
                )}
                {openLog === a.id && <pre className="app-log">{(logs[a.id] || []).join('\n') || '로그 없음'}<span ref={logEnd} /></pre>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
