import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;

// 🧩 Unity 준비: ① Unity CLI 설치 → ② 로그인 → ③ Unity 6 LTS 설치 (프로그램 안에서 진행률)
export default function UnitySetup({ flash, compact }) {
  const [st, setSt] = useState(null);
  const [prog, setProg] = useState(null);
  const [checking, setChecking] = useState(false);
  const [open, setOpen] = useState(false);

  async function load() {
    setChecking(true);
    try {
      setSt(await api.unity.status());
    } finally {
      setChecking(false);
    }
  }
  useEffect(() => {
    load();
    const off = api.on('unity-install', (e) => {
      setProg(e.done ? null : e);
      if (e.done) {
        load();
        flash(e.error ? '⚠️ Unity 설치: ' + e.error : '✅ Unity 에디터 설치 완료!');
      }
    });
    // 로그인은 브라우저에서 하니까 창으로 돌아오면 다시 확인
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => { off(); window.removeEventListener('focus', onFocus); };
  }, []);

  if (!st) return null;
  const ready = st.editors.length > 0 || false;
  const steps = [
    { n: 1, done: !!st.cli, title: 'Unity CLI 설치', desc: 'Unity 공식 설치 도구 (작음, winget)', btn: '⬇️ 설치', act: () => api.unity.installCli().then((r) => (r.opened ? flash('설치 창을 열었어요. 끝나면 돌아오세요') : api.market.openExternal(r.url))) },
    { n: 2, done: st.loggedIn, title: 'Unity 계정 로그인', desc: '브라우저에서 한 번만 (무료 가입, Personal)', btn: '🔑 로그인', act: () => api.unity.login().then(() => flash('브라우저에서 로그인하고 돌아오세요')), disabled: !st.cli },
    { n: 3, done: ready, title: 'Unity 6 LTS 설치', desc: '에디터 약 5~10GB · 20~40분', btn: '⬇️ 설치 시작', act: () => api.unity.installEditor('lts').then(() => setProg({ status: '시작', percent: 0 })), disabled: !st.cli || !st.loggedIn || !!prog },
  ];
  const allDone = steps.every((s) => s.done);

  if (compact && allDone && !open) {
    return (
      <div className="unity-ready" onClick={() => setOpen(true)}>
        ✅ Unity 준비 완료 · 에디터 {st.editors[0]?.version}{st.user ? ` · ${st.user}` : ''}
      </div>
    );
  }

  return (
    <div className="unity-setup">
      <div className="row between">
        <b>🧩 Unity 준비 {allDone && <span className="ok">✅ 완료</span>}</b>
        <button className="link" onClick={load} disabled={checking}>{checking ? '확인 중…' : '다시 확인'}</button>
      </div>
      {steps.map((s) => (
        <div key={s.n} className={'us-step' + (s.done ? ' done' : '')}>
          <span className="us-no">{s.done ? '✅' : s.n}</span>
          <div className="us-main">
            <b>{s.title}</b>
            <div className="muted small">{s.desc}{s.n === 2 && st.user ? ` · ${st.user}` : ''}{s.n === 3 && st.editors[0] ? ` · 설치됨 ${st.editors[0].version}` : ''}</div>
          </div>
          {!s.done && <button disabled={s.disabled} onClick={() => s.act().catch((e) => flash('⚠️ ' + cleanError(e)))}>{s.btn}</button>}
        </div>
      ))}
      {prog && (
        <div className="pull-bar">
          <span>⬇️ Unity 6 · {prog.percent != null ? prog.percent + '%' : ''} {prog.status}</span>
          <div className="bar"><div style={{ width: (prog.percent || 0) + '%' }} /></div>
          <button className="link" onClick={() => api.unity.cancel()}>취소</button>
        </div>
      )}
      <p className="hint">Unity 에디터는 Unity 약관상 이 프로그램에 넣어서 나눠 줄 수 없고, 쓰려면 Unity 계정 인증이 필요해요. 대신 공식 설치 도구로 <b>버튼만 누르면 프로그램 안에서</b> 설치돼요. 이미 Unity Hub로 깔았으면 자동으로 찾아요.</p>
    </div>
  );
}
