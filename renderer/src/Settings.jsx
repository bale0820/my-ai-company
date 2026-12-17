import React, { useEffect, useState } from 'react';

const api = window.company;

const SOURCE_LABEL = { app: '앱에 저장됨', pc: 'PC 환경변수', none: '없음' };
const AUTH_OPTIONS = [
  { value: 'auto', label: '자동', desc: 'API 키가 있으면 키, 없으면 Claude 계정' },
  { value: 'subscription', label: 'Claude 계정', desc: '구독 사용량에서 차감' },
  { value: 'apikey', label: 'API 키', desc: '쓴 만큼 종량제 과금' },
];

export default function Settings({ onClose, onChanged }) {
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
              <p className="muted">⚠️ {claude.error}</p>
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
