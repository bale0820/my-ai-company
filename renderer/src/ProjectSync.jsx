import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const fmt = (ms) => (ms ? new Date(ms).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '없음');
const KIND = { node: '🌐 웹·Node.js', python: '🐍 Python', unity: '🎮 Unity 게임', other: '📄 일반' };
// 영문 저장소 이름 추천 (한국어 이름이면 비워 두고 직접 쓰게)
const suggest = (name) => {
  const a = String(name).normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').replace(/^[-.]+|[-.]+$/g, '').toLowerCase();
  return a.length >= 3 ? a : '';
};

// ☁️ 토큰 저장 (처음 한 번)
export function SyncToken({ onSaved }) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  async function save() {
    setBusy(true);
    setMsg('');
    try {
      await api.settings.saveValue('MYCO_GITHUB_SYNC_TOKEN', token.trim());
      const me = await api.sync.me();
      setMsg(`✅ ${me.login} 계정으로 연결됐어요`);
      setToken('');
      onSaved?.();
    } catch (e) {
      setMsg('⚠️ ' + cleanError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="card">
      <b>🔑 GitHub 동기화 토큰 (처음 한 번)</b>
      <ol className="small steps-list">
        <li>GitHub → 오른쪽 위 프로필 → <b>Settings</b> → 맨 아래 <b>Developer settings</b></li>
        <li><b>Personal access tokens → Fine-grained tokens → Generate new token</b></li>
        <li>Repository access: <b>All repositories</b> (새 저장소를 만들어야 해서)</li>
        <li>Permissions → Repository: <b>Administration: Read and write</b>, <b>Contents: Read and write</b></li>
        <li>만료일은 90일 정도로 → <b>Generate token</b> → 복사해서 아래에 붙여 넣기</li>
      </ol>
      <div className="row" style={{ gap: 6 }}>
        <input type="password" style={{ flex: 1 }} value={token} placeholder="github_pat_..." onChange={(e) => setToken(e.target.value)} />
        <button disabled={busy || token.trim().length < 20} onClick={save}>{busy ? '확인 중...' : '저장 + 확인'}</button>
      </div>
      {msg && <div className="hint">{msg}</div>}
      <p className="hint">토큰은 Windows 보안 저장소에 암호화해 저장해요. 채팅·메신저에 붙여 넣지 마세요. 앱 업데이트용 읽기 전용 토큰과는 따로예요.</p>
    </div>
  );
}

// ☁️ 프로젝트 탭: 올리기 · 받기 · 충돌 해결
export default function ProjectSync({ project, flash }) {
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState(null);
  const [repoName, setRepoName] = useState('');
  const [existing, setExisting] = useState('');
  const [message, setMessage] = useState('');
  const [result, setResult] = useState(null);

  async function load() {
    try {
      const s = await api.sync.status(project.name);
      setSt(s);
    } catch (e) {
      setErr({ error: cleanError(e) });
    }
  }
  useEffect(() => {
    setSt(null);
    setErr(null);
    setResult(null);
    setRepoName(suggest(project.name));
    load();
    const off = api.on('sync-changed', (d) => { if (!d || d.project === project.name) load(); });
    return off;
  }, [project.name]);

  async function run(label, fn) {
    setBusy(label);
    setErr(null);
    setResult(null);
    try {
      const r = await fn();
      if (r && r.ok === false && r.error) setErr(r);
      else setResult(r);
      await load();
      return r;
    } catch (e) {
      setErr({ error: cleanError(e) });
    } finally {
      setBusy('');
    }
  }

  if (!st) return <p className="muted">불러오는 중...</p>;
  if (!st.tokenSet) return <div className="sync"><Intro /><SyncToken onSaved={load} /></div>;

  const link = st.link;
  const conflict = link?.conflict;
  return (
    <div className="sync">
      <div className="spread">
        <h3 style={{ margin: 0 }}>☁️ GitHub 동기화 · {project.name}</h3>
        <span className="small muted">{KIND[st.kind]}</span>
      </div>

      {!st.linked ? (
        <>
          <Intro />
          <div className="card">
            <b>☁️ 처음 올리기</b>
            <p className="small" style={{ margin: '6px 0' }}>내 GitHub에 <b>비공개 저장소</b>를 만들고 이 프로젝트를 올려요. 프로젝트 종류에 맞게 올리지 않을 파일(.gitignore)을 자동으로 정해요.</p>
            <label className="small">저장소 이름 (영문·숫자·-)</label>
            <div className="row" style={{ gap: 6 }}>
              <input style={{ flex: 1 }} value={repoName} placeholder="예: shop-renewal" onChange={(e) => setRepoName(e.target.value.replace(/[^\w.-]/g, '-'))} />
              <button disabled={!!busy || repoName.length < 2} onClick={() => run('push', () => api.sync.push(project.name, { repoName }))}>{busy === 'push' ? '⏳ 올리는 중...' : '☁️ 만들고 올리기'}</button>
            </div>
            <details style={{ marginTop: 8 }}>
              <summary className="small">이미 만들어 둔 저장소에 연결</summary>
              <div className="row" style={{ gap: 6, marginTop: 6 }}>
                <input style={{ flex: 1 }} value={existing} placeholder="아이디/저장소이름" onChange={(e) => setExisting(e.target.value)} />
                <button className="ghost" disabled={!!busy || !existing.includes('/')} onClick={() => run('link', async () => {
                  const r = await api.sync.link(project.name, existing.trim());
                  if (r.isPublic) flash?.('⚠️ 공개 저장소예요. 누구나 코드를 볼 수 있어요');
                  return r;
                })}>연결</button>
              </div>
            </details>
          </div>
        </>
      ) : (
        <>
          {link.remoteNewer && !conflict && (
            <div className="sync-alert">⬇️ <b>다른 PC에서 올린 새 변경이 있어요</b>{link.remoteMessage ? ` — ${link.remoteMessage}` : ''}. 이어서 하기 전에 받으세요.</div>
          )}
          {conflict && (
            <div className="sync-conflict">
              <b>⚠️ 같은 부분을 양쪽에서 고쳐서 자동으로 합칠 수 없어요</b>
              {conflict.files?.length > 0 && <div className="small">겹친 파일: {conflict.files.join(', ')}</div>}
              <div className="row" style={{ gap: 8, marginTop: 8 }}>
                <button disabled={!!busy} onClick={() => { if (confirm('이 PC의 내용으로 GitHub를 덮어쓸까요?\nGitHub에 있던 내용은 backup 브랜치에 남겨 둬요.')) run('mine', () => api.sync.resolve(project.name, 'mine')); }}>🖥️ 이 PC 것으로 (올리기)</button>
                <button className="ghost" disabled={!!busy} onClick={() => { if (confirm('GitHub(다른 PC) 내용으로 이 PC를 맞출까요?\n이 PC의 지금 내용은 🕰️ 기록에 저장해 둬서 되돌릴 수 있어요.')) run('theirs', () => api.sync.resolve(project.name, 'theirs')); }}>☁️ GitHub 것으로 (받기)</button>
              </div>
              <p className="hint">어느 쪽을 골라도 다른 쪽 내용은 사라지지 않아요 (backup 브랜치 / 🕰️ 기록).</p>
            </div>
          )}

          <div className="card sync-status">
            <div className="spread">
              <div>
                <b>📦 {link.owner}/{link.repo}</b> <span className="badge-lock">🔒 비공개</span>
                <div className="small muted">마지막 올리기 {fmt(link.lastPush)} · 마지막 받기 {fmt(link.lastPull)}</div>
              </div>
              <button className="link" onClick={() => api.sync.openRepo(project.name)}>GitHub에서 보기</button>
            </div>
            <div className="sync-row">
              <span>{st.changes ? `✏️ 이 PC에서 바뀐 파일 ${st.changes}개 (아직 안 올림)` : '✅ 이 PC 변경 없음'}</span>
            </div>
            <div className="row" style={{ gap: 6, marginTop: 8 }}>
              <input style={{ flex: 1 }} value={message} placeholder="무엇을 했는지 메모 (선택) — 예: 결제 화면 추가" onChange={(e) => setMessage(e.target.value)} />
              <button disabled={!!busy || !!conflict} onClick={() => run('push', async () => { const r = await api.sync.push(project.name, { message: message.trim() || undefined }); if (r?.ok) setMessage(''); return r; })}>{busy === 'push' ? '⏳ 올리는 중...' : '☁️ 올리기'}</button>
              <button className={link.remoteNewer ? '' : 'ghost'} disabled={!!busy || !!conflict} onClick={() => run('pull', () => api.sync.pull(project.name))}>{busy === 'pull' ? '⏳ 받는 중...' : '⬇️ 받기'}</button>
            </div>
          </div>
        </>
      )}

      {err && (
        <div className="sync-error">
          ⚠️ {err.error}
          {err.code === 'BEHIND' && <div><button className="small" style={{ marginTop: 6 }} onClick={() => run('pull', () => api.sync.pull(project.name))}>⬇️ 지금 받기</button></div>}
          {err.code === 'SECRETS' && <ul className="small">{err.secrets.map((x) => <li key={x.file}><code>{x.file}</code> — {x.title}</li>)}</ul>}
        </div>
      )}
      {result && (
        <div className="sync-ok">
          {result.conflict ? '⚠️ 충돌이 생겼어요. 위에서 어느 쪽으로 할지 골라 주세요.'
            : result.message || (result.pushed ? `☁️ 올렸어요${result.files ? ` (파일 ${result.files}개)` : ''}` : result.changed ? '⬇️ 받았어요. 다른 PC의 변경이 반영됐어요' : '완료')}
          {result.pushedMerge && ' · 합친 결과도 올려 뒀어요'}
          {result.big?.length > 0 && <div className="small">📦 100MB가 넘어서 올리지 않은 파일: {result.big.join(', ')} (GitHub 한도)</div>}
        </div>
      )}

      <div className="card small sync-tips">
        <b>💡 이렇게 쓰세요</b>
        <ul>
          <li>자리를 옮기기 <b>전에 ☁️ 올리기</b>, 새 자리에서 시작할 때 <b>⬇️ 받기</b></li>
          <li>프로그램을 끌 때 안 올린 변경이 있으면 물어봐요 (⚙️ 설정 → 🛠️ 작업 방식에서 끄기 가능)</li>
          <li>다른 PC에서 올린 게 있으면 10분 안에 알림이 와요</li>
          <li>올라가지 않는 것: {st.kind === 'unity' ? 'Library·Temp·Logs·Builds (Unity가 다시 만듦)' : 'node_modules·dist (받은 뒤 npm install)'}, .env, 100MB 넘는 파일</li>
          <li>대화 기록·작업 보드·📚 지식 창고는 PC마다 따로예요 (프로젝트 파일만 옮겨져요)</li>
        </ul>
        {st.linked && <button className="link danger" onClick={() => { if (confirm('이 프로젝트의 GitHub 연결만 끊을까요? (GitHub 저장소와 파일은 그대로)')) api.sync.unlink(project.name).then(load); }}>연결 끊기</button>}
      </div>
    </div>
  );
}

function Intro() {
  return (
    <div className="sync-intro small">
      🖥️ 데스크탑 ──☁️ 올리기──▶ <b>GitHub (비공개)</b> ◀──⬇️ 받기── 💻 노트북
    </div>
  );
}

// 📥 GitHub에서 가져오기 (이 PC에 아직 없는 프로젝트)
export function CloneModal({ onClose, onCloned }) {
  const [repos, setRepos] = useState(null);
  const [tokenSet, setTokenSet] = useState(true);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [all, setAll] = useState(false);
  async function load() {
    const s = await api.sync.summary();
    setTokenSet(s.tokenSet);
    if (!s.tokenSet) return;
    try { setRepos(await api.sync.repos()); } catch (e) { setMsg('⚠️ ' + cleanError(e)); }
  }
  useEffect(() => { load(); }, []);
  const shown = (repos || []).filter((r) => all || r.isMyco);
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>📥 GitHub에서 가져오기</h2>
          <button className="ghost" onClick={onClose}>✕</button>
        </div>
        {!tokenSet ? <SyncToken onSaved={load} /> : (
          <>
            <p className="small muted">다른 PC에서 ☁️ 올린 프로젝트를 이 PC로 받아요. 받은 뒤부터는 프로젝트의 ☁️ GitHub 탭에서 올리기·받기를 하면 돼요.</p>
            <label className="switch small"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /><span>My AI Company에서 만든 것 말고 다른 저장소도 보기</span></label>
            {!repos && !msg && <p className="muted">불러오는 중...</p>}
            {repos && !shown.length && <p className="muted">가져올 저장소가 없어요. 다른 PC에서 먼저 ☁️ 올리기를 하세요.</p>}
            <div className="repo-list">
              {shown.map((r) => (
                <div key={r.fullName} className="doc-row">
                  <div>
                    <b>{r.fullName}</b> {r.private ? <span className="badge-lock">🔒</span> : <span className="warn-text small">공개</span>}
                    <div className="small muted">{r.description.replace(/^My AI Company 프로젝트: /, '📁 ')} · {new Date(r.updatedAt).toLocaleDateString('ko-KR')}</div>
                  </div>
                  {r.linked ? <span className="small muted">이 PC에 있음</span> : (
                    <button className="small" disabled={!!busy} onClick={async () => {
                      setBusy(r.fullName);
                      setMsg('');
                      try {
                        let res = await api.sync.clone(r.fullName);
                        if (res.code === 'EXISTS') {
                          const other = prompt(`${res.error}\n\n다른 이름으로 가져오려면 이름을 적어 주세요:`, `${res.name}-노트북`);
                          if (!other) return;
                          res = await api.sync.clone(r.fullName, other);
                        }
                        if (res.ok) { onCloned?.(res); setMsg(`✅ 「${res.name}」을 가져왔어요${res.needsInstall ? ' · 웹 프로젝트라 ▶ 미리보기에서 실행하면 필요한 패키지를 설치해요' : ''}`); load(); }
                        else setMsg('⚠️ ' + res.error);
                      } catch (e) {
                        setMsg('⚠️ ' + cleanError(e));
                      } finally {
                        setBusy('');
                      }
                    }}>{busy === r.fullName ? '⏳ 받는 중...' : '📥 가져오기'}</button>
                  )}
                </div>
              ))}
            </div>
            {msg && <div className="hint">{msg}</div>}
          </>
        )}
      </div>
    </div>
  );
}
