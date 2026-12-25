import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;

const ENGINES = [
  { id: 'builtin', label: '🧩 내장 엔진', desc: '추천 · 설치할 것 없음' },
  { id: 'remote', label: '💻 다른 PC', desc: '노트북 → PC 빌려 쓰기' },
  { id: 'ollama', label: '🦙 Ollama', desc: '이미 설치한 경우' },
];

function PullBars({ progress }) {
  const list = Object.values(progress).filter((p) => !p.done);
  return list.map((p) => (
    <div key={p.model} className="pull-bar">
      <span>⬇️ {p.model === 'engine' ? '엔진' : p.model} · {p.percent != null ? p.percent + '%' : p.status}{p.totalGb ? ` / ${p.totalGb}GB` : ''}</span>
      <div className="bar"><div style={{ width: (p.percent || 0) + '%' }} /></div>
      <button className="link" onClick={() => api.local.cancelPull(p.model)}>취소</button>
    </div>
  ));
}

function ModelList({ models, defaultModel, onDefault, onRemove }) {
  const chat = models.filter((m) => !m.embed);
  if (!chat.length) return null;
  return (
    <div className="model-list">
      {chat.map((m) => (
        <div key={m.id} className="model-row">
          <span>{m.id === defaultModel ? '⭐' : '🧠'} {m.label || m.id} <span className="muted">{m.sizeGb}GB{m.verified ? ' · ✓검증' : ''}</span></span>
          {m.id !== defaultModel && <button className="link" onClick={() => onDefault(m.id)}>기본으로</button>}
          <button className="link danger" onClick={() => confirm(`${m.id} 모델을 지울까요?`) && onRemove(m.id)}>삭제</button>
        </div>
      ))}
      <p className="hint">⭐ 기본 모델은 🏠 사내 AI실 <b>나로컬</b>, 🔀 자동 분배, 모델이 "🏠 사내 AI (기본 모델)"인 직원이 써요.</p>
    </div>
  );
}

// ⚙️ 설정 → 🏠 사내 AI
export default function LocalAI({ settings, patch, flash }) {
  const [st, setSt] = useState(null);
  const [checking, setChecking] = useState(false);
  const [custom, setCustom] = useState('');
  const [progress, setProgress] = useState({});
  const [remoteUrl, setRemoteUrl] = useState(settings.remoteUrl || '');
  const [remoteKey, setRemoteKey] = useState(settings.remoteKey || '');
  const [share, setShare] = useState(null);
  const [ollamaUrl, setOllamaUrl] = useState(settings.ollamaUrl || '');

  async function load() {
    setChecking(true);
    try {
      setSt(await api.local.status());
    } catch (err) {
      flash('⚠️ ' + cleanError(err));
    } finally {
      setChecking(false);
    }
  }
  useEffect(() => {
    load();
    const offs = [
      api.on('local-pull', (e) => {
        setProgress((p) => ({ ...p, [e.model]: e }));
        if (e.done) {
          load();
          if (e.error) flash('⚠️ ' + e.error);
          else if (e.model !== 'engine') flash(`✅ ${e.model} 받기 완료`);
        }
      }),
      api.on('local-engine', () => load()),
    ];
    return () => offs.forEach((o) => o());
  }, []);

  async function run(fn, ok) {
    try {
      const r = await fn();
      if (ok) flash(ok);
      return r;
    } catch (err) {
      const msg = cleanError(err);
      flash('⚠️ ' + msg);
      if (/Visual C\+\+/.test(msg) && confirm('Visual C++ 런타임을 지금 설치할까요? (winget 창이 열려요)')) api.local.vcredist();
    }
  }
  function pull(name) {
    if (!name) return;
    setProgress((p) => ({ ...p, [name]: { model: name, percent: 0, status: '시작' } }));
    api.local.pull(name).catch(() => {}); // 결과는 local-pull 이벤트로
  }
  async function setEngine(id) {
    await run(() => patch({ localEngine: id }));
    setSt(null);
    load();
  }

  if (!st) return <div className="card"><p className="hint">사내 AI 상태 확인 중...</p></div>;
  const engine = st.engine;

  return (
    <div className="card local-ai">
      <div className="seg">
        {ENGINES.map((e) => (
          <button key={e.id} className={engine === e.id ? 'on' : ''} onClick={() => engine !== e.id && setEngine(e.id)}>
            {e.label}<small>{e.desc}</small>
          </button>
        ))}
      </div>

      <div className="row between">
        <span>
          {st.ready ? <span className="ok">● 사용 가능 · 기본 모델 {st.defaultModel === 'remote' ? '(다른 PC)' : st.defaultModel}</span> : <span className="warn">○ 아직 준비 안 됨</span>}
        </span>
        <button className="link" onClick={load} disabled={checking}>{checking ? '확인 중...' : '다시 확인'}</button>
      </div>

      {engine !== 'remote' && (
        <div className="gpu-line">
          🖥️ {st.gpu?.name || '그래픽카드 확인 불가'}{st.gpu?.vramGb ? ` · VRAM ${st.gpu.vramGb}GB` : ''}
          <div className="hint">👉 추천: <b>{engine === 'builtin' ? st.gpu?.builtin : st.gpu?.recommended}</b> — {st.gpu?.why}</div>
        </div>
      )}

      {/* ── 🧩 내장 엔진 ── */}
      {engine === 'builtin' && (
        <>
          <div className="model-row">
            <span>
              엔진 (llama.cpp · Vulkan): {st.builtin.engine ? <span className="ok">✅ {st.builtin.engine.tag}{st.builtin.engine.verified ? ' · 검증됨' : ''}</span> : <span className="muted">없음 · 모델을 받으면 자동으로 같이 받아요 (약 40MB)</span>}
              {st.builtin.running.chat && <span className="badge run">● 실행 중 {st.builtin.running.chat.modelId} · {st.builtin.running.chat.gpu ? '그래픽카드' : 'CPU'}</span>}
            </span>
          </div>
          <div className="chips">
            {st.builtin.catalog.map((m) => {
              const have = st.builtin.models.some((x) => x.id === m.id);
              const busy = progress[m.id] && !progress[m.id].done;
              return (
                <button key={m.id} className={'chip' + (m.id === st.gpu?.builtin ? ' rec' : '')} disabled={have || busy} onClick={() => pull(m.id)} title={m.note}>
                  {have ? '✅' : '⬇️'} {m.label} <span className="muted">{m.size}</span>
                </button>
              );
            })}
          </div>
          <div className="row">
            <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="다른 모델: 작성자/저장소/파일.gguf 또는 Hugging Face 주소" />
            <button disabled={!custom.trim()} onClick={() => { pull(custom.trim()); setCustom(''); }}>받기</button>
          </div>
          <PullBars progress={progress} />
          <ModelList models={st.builtin.models} defaultModel={st.defaultModel} onDefault={(id) => run(() => patch({ localModel: id }), `기본 모델: ${id}`).then(load)} onRemove={(id) => run(() => api.local.remove(id), '지웠어요').then(load)} />
          {!st.builtin.models.some((m) => !m.embed) && <p className="hint">👆 초록 테두리 <b>{st.gpu?.builtin}</b>을 눌러 받으세요. 엔진도 같이 받아요. 처음 한 번만 받으면 돼요.</p>}
          <div className="model-row">
            <span>📚 지식 창고 의미 검색 ({st.builtin.embedSpec.label}) {st.hasEmbed ? <span className="ok">✅ 있음</span> : <span className="muted">없음 · 글자 검색만</span>}</span>
            {!st.hasEmbed && <button className="link" onClick={() => pull('bge-m3')}>받기 ({st.builtin.embedSpec.size})</button>}
            {st.hasEmbed && <button className="link" onClick={() => run(api.knowledge.reindex, '메모 검색 정보를 갱신했어요')}>메모 다시 색인</button>}
          </div>

          <details className="review-box">
            <summary>📡 노트북에서 이 PC의 사내 AI 쓰게 하기 {st.share.on && <span className="ok">● 공유 중</span>}</summary>
            <div className="op-body">
              <label className="switch">
                <input type="checkbox" checked={st.share.on} onChange={(e) => run(() => api.local.share(e.target.checked), e.target.checked ? '공유를 켰어요' : '공유를 껐어요').then((r) => { setShare(r); load(); })} />
                <span>같은 공유기(와이파이)의 다른 PC에서 이 PC의 사내 AI 쓰기</span>
              </label>
              {st.share.on && (
                <div className="share-box">
                  <div>노트북 ⚙️ 설정 → 🏠 사내 AI → <b>💻 다른 PC</b>에 아래 두 가지를 넣으세요.</div>
                  <div>주소: {st.share.addresses.map((a) => <code key={a}>{a}</code>)}</div>
                  <div>공유 키: <code>{share?.key || st.share.key}</code></div>
                  <p className="hint">Windows 방화벽 창이 뜨면 <b>개인 네트워크 허용</b>. 공유 키를 아는 사람만 쓸 수 있어요. 이 PC가 켜져 있고 프로그램이 실행 중이어야 해요.</p>
                </div>
              )}
            </div>
          </details>
        </>
      )}

      {/* ── 💻 다른 PC ── */}
      {engine === 'remote' && (
        <>
          <p className="hint">그래픽카드가 있는 PC에서 <b>🧩 내장 엔진 → 📡 공유</b>를 켜고, 거기 나온 주소와 공유 키를 넣으세요.</p>
          <div className="row"><span className="prefix">주소</span><input value={remoteUrl} onChange={(e) => setRemoteUrl(e.target.value)} placeholder="http://192.168.0.10:11435" /></div>
          <div className="row"><span className="prefix">공유 키</span><input value={remoteKey} onChange={(e) => setRemoteKey(e.target.value)} placeholder="PC 화면에 나온 공유 키" /></div>
          <div className="row">
            <button onClick={() => run(() => patch({ remoteUrl, remoteKey }), '저장했어요').then(load)}>저장하고 연결 확인</button>
            {st.remote.configured && (st.remote.running ? <span className="ok">✅ 연결됨</span> : <span className="no">✕ {st.remote.error}</span>)}
          </div>
          <p className="hint">원격 모드에서는 지식 창고가 글자 검색만 해요.</p>
        </>
      )}

      {/* ── 🦙 Ollama ── */}
      {engine === 'ollama' && (
        <>
          <div className="model-row">
            <span>Ollama {st.ollama.running ? <span className="ok">● 켜짐 v{st.ollama.version}</span> : st.ollama.installed ? <span className="warn">○ 설치됨 · 꺼짐</span> : <span className="no">✕ 설치 안 됨</span>}</span>
            {!st.ollama.installed && <button className="link" onClick={() => run(api.local.install, '설치 창을 열었어요. 끝나면 [다시 확인]')}>자동 설치</button>}
            {st.ollama.installed && !st.ollama.running && <button className="link" onClick={() => run(api.local.start, '켰어요').then(load)}>켜기</button>}
          </div>
          {st.ollama.running && (
            <>
              <div className="chips">
                {st.ollama.suggested.map((m) => {
                  const have = st.ollama.models.some((x) => x.id === m.name || x.id === m.name + ':latest');
                  return (
                    <button key={m.name} className={'chip' + (m.name === st.gpu?.recommended ? ' rec' : '')} disabled={have || (progress[m.name] && !progress[m.name].done)} onClick={() => pull(m.name)} title={m.note}>
                      {have ? '✅' : '⬇️'} {m.name} <span className="muted">{m.size}</span>
                    </button>
                  );
                })}
              </div>
              <div className="row">
                <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="다른 모델 이름 (예: gemma3:12b)" />
                <button disabled={!custom.trim()} onClick={() => { pull(custom.trim()); setCustom(''); }}>받기</button>
              </div>
              <PullBars progress={progress} />
              <ModelList models={st.ollama.models} defaultModel={st.defaultModel} onDefault={(id) => run(() => patch({ localModel: id }), `기본 모델: ${id}`).then(load)} onRemove={(id) => run(() => api.local.remove(id), '지웠어요').then(load)} />
              <div className="model-row">
                <span>📚 의미 검색 (bge-m3) {st.hasEmbed ? <span className="ok">✅ 있음</span> : <span className="muted">없음</span>}</span>
                {!st.hasEmbed && <button className="link" onClick={() => pull('bge-m3')}>받기 (1.2GB)</button>}
              </div>
            </>
          )}
          <div className="row">
            <span className="prefix">Ollama 주소</span>
            <input value={ollamaUrl} onChange={(e) => setOllamaUrl(e.target.value)} placeholder="비우면 이 PC (http://127.0.0.1:11434)" />
            <button onClick={() => run(() => patch({ ollamaUrl }), '저장했어요').then(load)}>저장</button>
          </div>
        </>
      )}

      <label className="switch" style={{ marginTop: 6 }}>
        <input type="checkbox" checked={!!settings.autoRoute} onChange={(e) => patch({ autoRoute: e.target.checked })} />
        <span>🔀 <b>자동 분배</b>: 쉬운 질문(용어 뜻·요약·설명·인사)은 사내 AI가 그 직원 역할로 대신 답하기 (0원)</span>
      </label>
      <label className="switch">
        <input type="checkbox" checked={!!settings.knowledgeForAll} onChange={(e) => patch({ knowledgeForAll: e.target.checked })} />
        <span>📚 지식 창고를 Claude·GPT 직원에게도 사용 (관련 메모만큼 입력 토큰이 조금 늘어요)</span>
      </label>
      <p className="hint">🏠 사내 AI는 토큰 비용이 0원이에요. 대화·요약·설명·초안에 쓰고, 프로젝트 파일 작업은 Claude·GPT 직원에게 맡기세요.</p>
    </div>
  );
}
