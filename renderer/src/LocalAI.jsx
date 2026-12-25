import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;

// ⚙️ 설정 → 🏠 사내 AI: Ollama 엔진 설치·켜기, 모델 받기, 기본 모델, 노트북 공유, 지식 창고 옵션
export default function LocalAI({ settings, patch, flash }) {
  const [st, setSt] = useState(null);
  const [checking, setChecking] = useState(false);
  const [custom, setCustom] = useState('');
  const [progress, setProgress] = useState({}); // model -> { percent, status, error }
  const [url, setUrl] = useState(settings.ollamaUrl || '');
  const [share, setShare] = useState(null);

  async function load() {
    setChecking(true);
    try {
      setSt(await api.local.status());
    } finally {
      setChecking(false);
    }
  }
  useEffect(() => {
    load();
    const off = api.on('local-pull', (e) => {
      setProgress((p) => ({ ...p, [e.model]: e }));
      if (e.done) {
        load();
        if (e.error) flash('⚠️ ' + e.error);
        else flash(`✅ ${e.model} 받기 완료`);
      }
    });
    return off;
  }, []);

  async function pull(name) {
    if (!name) return;
    setProgress((p) => ({ ...p, [name]: { percent: 0, status: '시작' } }));
    api.local.pull(name).catch(() => {}); // 결과는 local-pull 이벤트로
  }

  async function run(fn, ok) {
    try {
      const r = await fn();
      if (ok) flash(ok);
      return r;
    } catch (err) {
      flash('⚠️ ' + cleanError(err));
    }
  }

  if (!st) return <div className="card"><p className="hint">사내 AI 상태 확인 중...</p></div>;

  const chatModels = st.models.filter((m) => !m.embed);
  const pulling = Object.values(progress).filter((p) => !p.done);
  const rec = st.gpu?.recommended;

  return (
    <div className="card local-ai">
      {/* 1. 엔진 */}
      <div className="row between">
        <span>
          <b>엔진 (Ollama)</b>{' '}
          {st.running ? <span className="ok">● 켜짐 v{st.version}</span> : st.installed ? <span className="warn">○ 설치됨 · 꺼짐</span> : <span className="no">✕ 설치 안 됨</span>}
          {st.remote && <span className="badge">다른 PC 사용 중</span>}
        </span>
        <button className="link" onClick={load} disabled={checking}>{checking ? '확인 중...' : '다시 확인'}</button>
      </div>
      {!st.installed && !st.remote && (
        <div className="row">
          <button onClick={() => run(api.local.install, '설치 창을 열었어요. 끝나면 [다시 확인]을 누르세요')}>⬇️ 엔진 자동 설치 (winget)</button>
          <button className="ghost" onClick={() => api.market.openExternal('https://ollama.com/download')}>설치 페이지 ↗</button>
        </div>
      )}
      {st.installed && !st.running && !st.remote && <button onClick={() => run(api.local.start, '사내 AI 엔진을 켰어요').then(load)}>▶ 엔진 켜기</button>}

      {/* 2. 그래픽카드 + 추천 */}
      <div className="gpu-line">
        🖥️ {st.gpu?.name || '그래픽카드 확인 불가'}{st.gpu?.vramGb ? ` · VRAM ${st.gpu.vramGb}GB` : ''}
        <div className="hint">👉 추천: <b>{rec}</b> — {st.gpu?.why}</div>
      </div>

      {/* 3. 모델 받기 */}
      {st.running && (
        <>
          <div className="chips">
            {st.suggested.map((m) => {
              const have = st.models.some((x) => x.name === m.name || x.name === m.name + ':latest');
              return (
                <button key={m.name} className={'chip' + (m.name === rec ? ' rec' : '')} disabled={have || !!progress[m.name] && !progress[m.name].done} onClick={() => pull(m.name)} title={m.note}>
                  {have ? '✅' : '⬇️'} {m.name} <span className="muted">{m.size}</span>
                </button>
              );
            })}
          </div>
          <div className="row">
            <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="다른 모델 이름 (ollama.com/library, 예: gemma3:12b)" />
            <button disabled={!custom.trim()} onClick={() => { pull(custom.trim()); setCustom(''); }}>받기</button>
          </div>
          {pulling.map((p) => (
            <div key={p.model} className="pull-bar">
              <span>⬇️ {p.model} · {p.percent != null ? p.percent + '%' : p.status}{p.totalGb ? ` / ${p.totalGb}GB` : ''}</span>
              <div className="bar"><div style={{ width: (p.percent || 0) + '%' }} /></div>
              <button className="link" onClick={() => api.local.cancelPull(p.model)}>취소</button>
            </div>
          ))}

          {/* 4. 받아 둔 모델 */}
          {chatModels.length > 0 ? (
            <div className="model-list">
              {chatModels.map((m) => (
                <div key={m.name} className="model-row">
                  <span>{m.name === st.defaultModel ? '⭐' : '🧠'} {m.name} <span className="muted">{m.sizeGb}GB</span></span>
                  {m.name !== st.defaultModel && <button className="link" onClick={() => run(() => patch({ localModel: m.name }), `기본 모델: ${m.name}`).then(load)}>기본으로</button>}
                  <button className="link danger" onClick={() => confirm(`${m.name} 모델을 지울까요?`) && run(() => api.local.remove(m.name), '지웠어요').then(load)}>삭제</button>
                </div>
              ))}
              <p className="hint">⭐ 기본 모델은 🏠 사내 AI실 <b>나로컬</b>과 모델이 "🏠 사내 AI (기본 모델)"인 직원이 써요. 채용할 때 🏠 모델을 고르면 그 모델 전용 직원이 돼요.</p>
            </div>
          ) : (
            <p className="hint">👆 먼저 추천 모델(<b>{rec}</b>)을 받아 주세요. 처음 한 번만 받으면 돼요.</p>
          )}

          {/* 5. 지식 창고 검색용 임베딩 모델 */}
          <div className="model-row">
            <span>📚 지식 창고 의미 검색 ({st.embedModel}) {st.hasEmbed ? <span className="ok">✅ 있음</span> : <span className="muted">없음 · 글자 검색만</span>}</span>
            {!st.hasEmbed && <button className="link" onClick={() => pull(st.embedModel)}>받기 (1.2GB)</button>}
            {st.hasEmbed && <button className="link" onClick={() => run(api.knowledge.reindex, '메모 검색 정보를 갱신했어요')}>메모 다시 색인</button>}
          </div>
        </>
      )}

      <label className="switch" style={{ marginTop: 8 }}>
        <input type="checkbox" checked={!!settings.autoRoute} onChange={(e) => patch({ autoRoute: e.target.checked })} />
        <span>🔀 <b>자동 분배</b>: 쉬운 질문(용어 뜻·요약·설명·인사)은 사내 AI가 그 직원 역할로 대신 답하기 (0원)</span>
      </label>
      {settings.autoRoute && <p className="hint" style={{ marginTop: -4 }}>답이 부족하면 답변 아래 <b>☁️ 원래 모델로 다시 묻기</b>를 누르세요. 프로젝트 작업은 항상 원래 모델이 해요.</p>}
      <label className="switch">
        <input type="checkbox" checked={!!settings.knowledgeForAll} onChange={(e) => patch({ knowledgeForAll: e.target.checked })} />
        <span>📚 지식 창고를 Claude·GPT 직원에게도 사용 (관련 메모만큼 입력 토큰이 조금 늘어요)</span>
      </label>

      {/* 6. 다른 PC의 사내 AI 쓰기 (노트북 → 데스크톱) */}
      <details className="review-box" style={{ marginTop: 8 }}>
        <summary>💻 노트북에서 PC의 사내 AI 쓰기</summary>
        <div className="op-body">
          <p className="hint">노트북은 내장 그래픽이라 느려요. 같은 공유기에 있는 PC(그래픽카드 있는 쪽)의 사내 AI를 빌려 쓸 수 있어요.</p>
          <b>① PC에서</b>
          <div className="row">
            <button className="ghost" onClick={() => run(() => api.local.share(true)).then((r) => r && setShare(r))}>📡 이 PC의 사내 AI 공유 켜기</button>
            <button className="ghost" onClick={() => run(() => api.local.share(false), '공유를 껐어요. Ollama를 다시 시작하세요').then(() => setShare(null))}>끄기</button>
          </div>
          {share?.on && (
            <p className="hint">
              ✅ 켰어요. <b>작업 표시줄의 Ollama 아이콘 → Quit</b> 후 다시 실행하세요. Windows 방화벽 창이 뜨면 <b>개인 네트워크 허용</b>.<br />
              노트북에 넣을 주소: {share.addresses.map((a) => <code key={a}>{a} </code>)}
            </p>
          )}
          <p className="hint">⚠️ 비밀번호가 없어서 같은 와이파이의 누구나 쓸 수 있어요. 집 공유기에서만 켜고, 카페 같은 공용 와이파이에서는 끄세요.</p>
          <b>② 노트북에서</b>
          <div className="row">
            <span className="prefix">사내 AI 주소</span>
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="비우면 이 컴퓨터 (http://127.0.0.1:11434)" />
            <button onClick={() => run(() => patch({ ollamaUrl: url }), url ? '주소를 저장했어요' : '이 컴퓨터를 쓰도록 바꿨어요').then(load)}>저장</button>
          </div>
        </div>
      </details>
      <p className="hint">🏠 사내 AI는 토큰 비용이 0원이에요. 대화·요약·설명·초안에 쓰고, 프로젝트 파일 작업은 Claude·GPT 직원에게 맡기세요.</p>
    </div>
  );
}
