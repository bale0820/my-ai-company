import LocalAI from './LocalAI.jsx';
import VoiceSettings from './VoiceSettings.jsx';
import React, { useEffect, useState } from 'react';

const api = window.company;

const SOURCE_LABEL = { app: '앱에 저장됨', pc: 'PC 환경변수', none: '없음' };
const AUTH_OPTIONS = [
  { value: 'auto', label: '자동', desc: 'API 키가 있으면 키, 없으면 Claude 계정' },
  { value: 'subscription', label: 'Claude 계정', desc: '구독 사용량에서 차감' },
  { value: 'apikey', label: 'API 키', desc: '쓴 만큼 종량제 과금' },
];
const GPT_AUTH_OPTIONS = [
  { value: 'auto', label: '자동', desc: 'ChatGPT 로그인 우선, 없으면 API 키' },
  { value: 'subscription', label: 'ChatGPT 계정', desc: '구독(Plus 이상) 사용량에서 차감' },
  { value: 'apikey', label: 'API 키', desc: '쓴 만큼 종량제 과금' },
];

export default function Settings({ onClose, onChanged, agents = [] }) {
  const [data, setData] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [msg, setMsg] = useState('');
  const [checking, setChecking] = useState(false);

  async function load() {
    setData(await api.settings.get());
  }
  useEffect(() => {
    load();
  }, []);

  function flash(text) {
    setMsg(text);
    setTimeout(() => setMsg(''), 2500);
  }

  async function saveField(name) {
    const fields = await api.settings.saveValue(name, drafts[name] || '');
    setData((d) => ({ ...d, fields }));
    setDrafts((d) => ({ ...d, [name]: '' }));
    flash('저장했어요');
    onChanged();
  }

  async function removeField(name) {
    const fields = await api.settings.saveValue(name, '');
    setData((d) => ({ ...d, fields }));
    flash('앱에 저장한 값을 지웠어요');
    onChanged();
  }

  async function reloadEnv() {
    const fields = await api.settings.reloadEnv();
    setData((d) => ({ ...d, fields }));
    flash('PC 환경변수를 다시 불러왔어요');
    onChanged();
  }

  const [remote, setRemote] = useState(null);
  const [port, setPort] = useState('');
  useEffect(() => {
    api.remote.status().then(setRemote);
    return api.on('remote-changed', setRemote);
  }, []);

  // GPT 엔진 · ChatGPT 로그인
  const [gpt, setGpt] = useState({ engine: null, auth: null, checking: false });
  useEffect(() => {
    (async () => {
      const engine = await api.gpt.engine();
      setGpt((g) => ({ ...g, engine }));
      if (engine.installed) setGpt((g) => ({ ...g, auth: null, checking: true }));
      if (engine.installed) {
        const auth = await api.gpt.status();
        setGpt((g) => ({ ...g, auth, checking: false }));
      }
    })();
    return api.on('gpt-engine', (engine) => setGpt((g) => ({ ...g, engine })));
  }, []);

  async function installGpt() {
    try {
      await api.gpt.install();
      const auth = await api.gpt.status();
      setGpt((g) => ({ ...g, auth }));
      flash('GPT 엔진 설치 완료! 이제 ChatGPT로 로그인하세요');
    } catch (err) {
      flash('⚠️ ' + String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  }
  async function gptLogin() {
    const r = await api.gpt.login();
    if (r.opened) flash('로그인 창이 열렸어요. 브라우저에서 ChatGPT로 로그인한 뒤 "상태 확인"을 누르세요');
    else flash('터미널에서 실행: ' + r.command);
  }
  async function gptRefresh() {
    setGpt((g) => ({ ...g, checking: true }));
    const auth = await api.gpt.status();
    setGpt((g) => ({ ...g, auth, checking: false }));
    onChanged();
  }
  async function gptLogout() {
    await api.gpt.logout();
    gptRefresh();
  }

  // 🔄 업데이트
  const [upd, setUpd] = useState(null);
  useEffect(() => {
    api.update.status().then(setUpd);
    return api.on('update-status', setUpd);
  }, []);
  const UPDATE_TEXT = {
    dev: '개발 모드에서는 업데이트를 확인하지 않아요',
    idle: '아직 확인 전이에요',
    checking: '확인 중...',
    latest: '최신 버전이에요 ✅',
    available: '새 버전이 있어요!',
    downloading: '받는 중...',
    downloaded: '받기 완료 · 재시작하면 설치돼요',
    error: '확인 실패',
  };

  async function patch(p) {
    const settings = await api.settings.set(p);
    setData((d) => ({ ...d, settings }));
    return settings;
  }

  async function regenerate() {
    setRemote(await api.remote.regenerateToken());
    flash('새 토큰을 만들었어요. 폰에서 QR을 다시 찍어 주세요');
  }

  async function setAuth(value) {
    const settings = await api.settings.set({ claudeAuth: value });
    setData((d) => ({ ...d, settings }));
    onChanged();
  }

  async function login() {
    const r = await api.claude.login();
    if (r.opened) flash('로그인 창이 열렸어요. 브라우저에서 로그인한 뒤 "상태 확인"을 누르세요');
    else flash('터미널에서 실행: ' + r.command);
  }

  async function refreshClaude() {
    setChecking(true);
    const claude = await api.claude.status();
    setData((d) => ({ ...d, claude }));
    setChecking(false);
    onChanged();
  }

  async function logout() {
    await api.claude.logout();
    await refreshClaude();
  }

  if (!data) return null;
  const { fields, settings, claude } = data;

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>⚙️ 설정</h2>
          <button className="ghost" onClick={onClose}>✕</button>
        </div>

        {/* 1. Claude 계정 */}
        <section>
          <h3>Claude 계정</h3>
          <div className="card">
            {!claude.available ? (
              <>
                <p className="muted">⚠️ {claude.error}</p>
                {claude.searched?.length > 0 && (
                  <details className="hint">
                    <summary>찾아본 위치 (문제 해결용)</summary>
                    {claude.searched.map((p) => <div key={p} className="preview url">{p}</div>)}
                  </details>
                )}
              </>
            ) : claude.loggedIn ? (
              <p>
                ✅ 로그인됨 {claude.email && <b>{claude.email}</b>}{' '}
                {claude.plan && <span className="badge">{claude.plan}</span>}
              </p>
            ) : (
              <p className="muted">로그인되어 있지 않아요</p>
            )}
            <div className="row-btns">
              {!claude.loggedIn && claude.available && <button onClick={login}>Claude로 로그인</button>}
              <button className="ghost" onClick={refreshClaude} disabled={checking}>
                {checking ? '확인 중...' : '상태 확인'}
              </button>
              {claude.loggedIn && <button className="ghost" onClick={logout}>로그아웃</button>}
            </div>
            <p className="hint">개인 용도로 내 Claude 구독을 쓸 때 사용해요. 구독 사용량 한도 안에서 동작해요.</p>
          </div>
        </section>

        {/* 2. 연결 방식 */}
        <section>
          <h3>Claude 연결 방식</h3>
          <div className="seg">
            {AUTH_OPTIONS.map((o) => (
              <button
                key={o.value}
                className={settings.claudeAuth === o.value ? 'on' : ''}
                onClick={() => setAuth(o.value)}
              >
                <b>{o.label}</b>
                <span>{o.desc}</span>
              </button>
            ))}
          </div>
        </section>

        {/* 업데이트 */}
        <section>
          <h3>🔄 업데이트</h3>
          <div className="card">
            {upd && (
              <>
                <p>
                  현재 <b>v{upd.current}</b>
                  {upd.latest && upd.latest !== upd.current && <> → 최신 <b>v{upd.latest}</b></>} · {UPDATE_TEXT[upd.status] || upd.status}
                  {upd.status === 'downloading' && ` ${upd.percent}%`}
                </p>
                {upd.status === 'downloading' && <div className="bar"><div className="fill" style={{ width: upd.percent + '%' }} /></div>}
                {upd.error && <p className="error">⚠️ {upd.error}</p>}
                {upd.notes && (upd.status === 'available' || upd.status === 'downloaded') && <pre className="readme">{upd.notes}</pre>}
                <div className="row-btns">
                  {['idle', 'latest', 'error'].includes(upd.status) && <button className="ghost" onClick={() => api.update.check()}>지금 확인</button>}
                  {upd.status === 'available' && <button onClick={() => api.update.download().catch((e) => flash('⚠️ ' + e.message))}>⬇️ 받기</button>}
                  {upd.status === 'downloaded' && <button onClick={() => api.update.install()}>✨ 재시작해서 설치</button>}
                </div>
              </>
            )}
            <details className="hint">
              <summary>비공개 저장소라서 GitHub 토큰이 필요해요 (처음 한 번)</summary>
              <ol className="steps">
                <li>github.com → 오른쪽 위 프로필 → Settings → Developer settings → Personal access tokens → <b>Fine-grained tokens</b> → Generate new token</li>
                <li>Repository access: <b>Only select repositories</b> → <code>my-ai-company</code></li>
                <li>Permissions → Repository permissions → <b>Contents: Read-only</b> (다른 권한은 주지 마세요)</li>
                <li>만든 토큰을 아래 <b>API 키 · 환경변수</b>의 <b>GitHub 토큰</b> 칸에 넣고 저장 → 위의 <b>지금 확인</b></li>
              </ol>
              <p>토큰은 Windows 보안 저장소로 암호화돼서 이 PC에만 저장돼요. 저장소를 Public으로 바꾸면 토큰 없이도 돼요.</p>
            </details>
          </div>
        </section>

        {/* GPT */}
        <section>
          <h3>🤖 GPT 직원 (ChatGPT 계정)</h3>
          <div className="card">
            {!gpt.engine ? (
              <p className="muted">확인 중...</p>
            ) : !gpt.engine.supported ? (
              <p className="muted">⚠️ 이 컴퓨터는 GPT 엔진을 지원하지 않아요</p>
            ) : !gpt.engine.installed ? (
              <>
                <p>GPT 직원을 쓰려면 <b>GPT 엔진(OpenAI Codex)</b>을 한 번 설치해야 해요. (약 170MB 다운로드)</p>
                {gpt.engine.installing ? (
                  <>
                    <div className="bar"><div className="fill" style={{ width: Math.round(gpt.engine.installing.progress * 100) + '%' }} /></div>
                    <p className="hint">설치 중... {Math.round(gpt.engine.installing.progress * 100)}%</p>
                  </>
                ) : (
                  <button onClick={installGpt}>⬇️ GPT 엔진 설치</button>
                )}
                {gpt.engine.error && <p className="error">⚠️ {gpt.engine.error}</p>}
              </>
            ) : (
              <>
                {gpt.checking ? (
                  <p className="muted">로그인 상태 확인 중...</p>
                ) : gpt.auth?.loggedIn ? (
                  <p>✅ ChatGPT로 로그인됨 <span className="badge">구독 사용</span></p>
                ) : gpt.auth?.method === 'apikey' ? (
                  <p className="muted">GPT 엔진에 API 키로 로그인되어 있어요. 구독으로 쓰려면 로그아웃 후 ChatGPT로 로그인하세요.</p>
                ) : (
                  <p className="muted">ChatGPT 로그인이 안 되어 있어요</p>
                )}
                <div className="row-btns">
                  {!gpt.auth?.loggedIn && <button onClick={gptLogin}>ChatGPT로 로그인</button>}
                  <button className="ghost" onClick={gptRefresh} disabled={gpt.checking}>상태 확인</button>
                  {gpt.auth?.method && <button className="ghost" onClick={gptLogout}>로그아웃</button>}
                </div>
                <p className="hint">엔진 v{gpt.engine.version} · ChatGPT Plus 이상 구독이 필요해요 (Free·Go 제외).</p>
              </>
            )}
          </div>
          <h3 style={{ marginTop: 10 }}>GPT 연결 방식</h3>
          <div className="seg">
            {GPT_AUTH_OPTIONS.map((o) => (
              <button key={o.value} className={settings.openaiAuth === o.value ? 'on' : ''} onClick={async () => { await patch({ openaiAuth: o.value }); onChanged(); }}>
                <b>{o.label}</b>
                <span>{o.desc}</span>
              </button>
            ))}
          </div>
          <p className="hint">
            GPT 직원 채용: 🧑‍💼 직원 채용에서 GPT 모델을 고르면 돼요. 프로젝트 작업은 <b>계획 결재</b> 방식이에요 —
            GPT가 먼저 계획을 세우고, 승인하면 프로젝트 폴더 안에서만 작업해요.
          </p>
        </section>

        {/* 짝꿍 리뷰 */}
        <section>
          <h3>🏠 사내 AI (내 PC · 무료)</h3>
          <LocalAI settings={settings} patch={patch} flash={flash} />
        </section>

        <section>
          <h3>🎙️ 음성 비서</h3>
          <VoiceSettings settings={settings} patch={patch} flash={flash} />
        </section>

        <section>
          <h3>🔁 짝꿍 리뷰</h3>
          <div className="card">
            <label className="switch">
              <input type="checkbox" checked={!!settings.autoReview} onChange={(e) => patch({ autoReview: e.target.checked })} />
              <span>프로젝트 작업으로 파일이 바뀌면 리뷰어가 자동으로 코드 리뷰</span>
            </label>
            <div className="row" style={{ marginTop: 8 }}>
              <span className="prefix">리뷰어</span>
              <select value={settings.reviewerId} onChange={(e) => patch({ reviewerId: e.target.value })}>
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.title} ({a.modelLabel})</option>)}
              </select>
            </div>
            <p className="hint">리뷰어는 파일을 읽기만 하고 고치지 않아요. 리뷰 결과는 작업한 직원의 대화에 보라색으로 표시돼요. 리뷰도 토큰을 쓰니 리뷰어는 Haiku나 Sonnet을 추천해요.</p>
          </div>
        </section>

        {/* 폰 리모컨 */}
        <section>
          <h3>📱 폰 리모컨</h3>
          <div className="card">
            <label className="switch">
              <input type="checkbox" checked={!!settings.remoteEnabled} onChange={(e) => patch({ remoteEnabled: e.target.checked })} />
              <span>같은 Wi-Fi의 폰에서 결재·지시·작업 보드 사용</span>
            </label>
            <div className="row" style={{ marginTop: 8 }}>
              <span className="prefix">포트</span>
              <input type="number" value={port || settings.remotePort} onChange={(e) => setPort(e.target.value)} style={{ maxWidth: 110 }} />
              <button disabled={!port || Number(port) === settings.remotePort} onClick={async () => { await patch({ remotePort: Number(port) }); setPort(''); }}>변경</button>
            </div>
            {remote?.error && <p className="error">⚠️ {remote.error}</p>}
            {remote?.running && (
              <div className="remote">
                {remote.qr && <img src={remote.qr} alt="폰으로 찍을 QR 코드" className="qr" />}
                <div>
                  <p>📷 폰 카메라로 QR을 찍으면 바로 열려요.</p>
                  {remote.urls.map((u) => <p key={u} className="preview url">{u.replace(/#t=.*/, '#t=••••')}</p>)}
                  <p className="muted small">연결된 폰: {remote.clients}대</p>
                  <button className="ghost small" onClick={regenerate}>🔑 토큰 새로 만들기 (기존 폰 접속 끊기)</button>
                </div>
              </div>
            )}
            <p className="hint">
              ⚠️ 집 Wi-Fi처럼 믿을 수 있는 네트워크에서만 켜세요. 처음 켜면 Windows 방화벽 허용 창이 뜨는데 "개인 네트워크"만 허용하면 돼요.
              밖(LTE)에서 접속하려면 별도 터널(예: Tailscale)이 필요해요.
            </p>
          </div>
        </section>

        {/* 3. API 키 / 환경변수 */}
        <section>
          <div className="section-head">
            <h3>API 키 · 환경변수</h3>
            <button className="ghost small" onClick={reloadEnv}>PC 환경변수 다시 불러오기</button>
          </div>
          {fields.map((f) => (
            <div key={f.name} className="card field">
              <div className="field-top">
                <div>
                  <b>{f.label}</b> <code>{f.name}</code>
                </div>
                <span className={'badge src-' + f.source}>{SOURCE_LABEL[f.source]}</span>
              </div>
              {f.preview && <p className="preview">{f.preview}</p>}
              <div className="row">
                <input
                  type={f.secret ? 'password' : 'text'}
                  value={drafts[f.name] || ''}
                  onChange={(e) => setDrafts((d) => ({ ...d, [f.name]: e.target.value }))}
                  placeholder={f.placeholder || '앱에 직접 저장하려면 입력'}
                  autoComplete="off"
                />
                <button onClick={() => saveField(f.name)} disabled={!drafts[f.name]}>저장</button>
                {f.source === 'app' && (
                  <button className="ghost" onClick={() => removeField(f.name)}>삭제</button>
                )}
              </div>
            </div>
          ))}
          <p className="hint">
            우선순위: 앱에 저장한 값 → PC 환경변수. 앱에 저장한 키는 Windows 보안 저장소로 암호화돼요.
          </p>
        </section>

        {msg && <div className="toast">{msg}</div>}
      </div>
    </div>
  );
}
