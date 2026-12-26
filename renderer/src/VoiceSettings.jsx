import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';
import { speak, koreanVoices } from './voice.js';

const api = window.company;

// ⚙️ 설정 → 🎙️ 음성 비서
export default function VoiceSettings({ settings, patch, flash }) {
  const [st, setSt] = useState(null);
  const [progress, setProgress] = useState({});
  const [voices, setVoices] = useState([]);

  async function load() {
    setSt(await api.voice.status());
  }
  useEffect(() => {
    load();
    const loadVoices = () => setVoices(window.speechSynthesis?.getVoices() || []);
    loadVoices();
    window.speechSynthesis?.addEventListener('voiceschanged', loadVoices);
    const off = api.on('voice-pull', (e) => {
      setProgress((p) => ({ ...p, [e.model]: e }));
      if (e.done) {
        load();
        if (e.error) flash('⚠️ ' + e.error);
        else if (e.model !== 'engine') flash(`✅ 받아쓰기 모델 ${e.model} 준비 완료`);
      }
    });
    return () => { off(); window.speechSynthesis?.removeEventListener('voiceschanged', loadVoices); };
  }, []);

  if (!st) return <div className="card"><p className="hint">확인 중...</p></div>;
  const ko = koreanVoices();
  const active = settings.voiceModel && st.installed.includes(settings.voiceModel) ? settings.voiceModel : ['small', 'turbo', 'base'].find((x) => st.installed.includes(x));
  const pulling = Object.values(progress).filter((p) => !p.done);

  return (
    <div className="card local-ai">
      <div className="row between">
        <span>
          <b>🎙️ 받아쓰기 (내 PC · 무료)</b>{' '}
          {active ? <span className="ok">● 사용 가능 · {active}</span> : <span className="warn">○ 모델을 받아 주세요</span>}
        </span>
        <span className="muted small">엔진 {st.engine ? `✅ ${st.engine.tag}` : '없음 (모델과 같이 받아요)'}</span>
      </div>
      <div className="chips">
        {st.models.map((m) => {
          const have = st.installed.includes(m.id);
          return (
            <button key={m.id} className={'chip' + (m.id === 'small' ? ' rec' : '')} disabled={have || (progress[m.id] && !progress[m.id].done)} onClick={() => { setProgress((p) => ({ ...p, [m.id]: { model: m.id, percent: 0, status: '시작' } })); api.voice.pull(m.id).catch(() => {}); }} title={m.note}>
              {have ? '✅' : '⬇️'} {m.id} <span className="muted">{m.size}</span>
            </button>
          );
        })}
      </div>
      {pulling.map((p) => (
        <div key={p.model} className="pull-bar">
          <span>⬇️ {p.model === 'engine' ? '받아쓰기 엔진' : p.model} · {p.percent != null ? p.percent + '%' : p.status}</span>
          <div className="bar"><div style={{ width: (p.percent || 0) + '%' }} /></div>
          <button className="link" onClick={() => api.voice.cancel(p.model)}>취소</button>
        </div>
      ))}
      {st.installed.length > 0 && (
        <div className="model-list">
          {st.installed.map((id) => (
            <div key={id} className="model-row">
              <span>{id === active ? '⭐' : '🎧'} {id} <span className="muted">{st.models.find((m) => m.id === id)?.note}</span></span>
              {id !== active && <button className="link" onClick={() => patch({ voiceModel: id })}>기본으로</button>}
              <button className="link danger" onClick={() => api.voice.remove(id).then(load)}>삭제</button>
            </div>
          ))}
        </div>
      )}
      <p className="hint">👆 초록 테두리 <b>small</b> 추천 (한국어 정확도 좋음). 노트북은 <b>base</b>가 빨라요. 녹음은 받아쓰기 후 바로 지워지고 인터넷으로 보내지 않아요.</p>

      <label className="switch">
        <input type="checkbox" checked={settings.voiceAutoSend !== false} onChange={(e) => patch({ voiceAutoSend: e.target.checked })} />
        <span>받아쓴 말을 바로 보내기 (끄면 입력칸에 넣어서 고친 뒤 보내기)</span>
      </label>
      <label className="switch">
        <input type="checkbox" checked={settings.voiceHotkey !== false} onChange={(e) => patch({ voiceHotkey: e.target.checked })} />
        <span><code>Ctrl + Shift + Space</code>: 다른 프로그램을 쓰다가도 눌러서 한비서에게 말하기</span>
      </label>

      <div className="row between" style={{ marginTop: 6 }}>
        <b>🔊 답변 읽어 주기 (Windows 음성)</b>
        <button className="link" onClick={() => speak('안녕하세요, 비서실 한비서입니다. 무엇을 도와드릴까요?', settings.voiceName) || flash('⚠️ 이 PC에서 음성 읽기를 쓸 수 없어요')}>▶ 들어보기</button>
      </div>
      <label className="switch">
        <input type="checkbox" checked={!!settings.voiceReadAloud} onChange={(e) => patch({ voiceReadAloud: e.target.checked })} />
        <span>새 답변을 자동으로 소리 내서 읽기 (답변 옆 🔊로 하나씩 들을 수도 있어요)</span>
      </label>
      <div className="row">
        <span className="prefix">목소리</span>
        <select value={settings.voiceName || ''} onChange={(e) => patch({ voiceName: e.target.value })}>
          <option value="">자동 (한국어 음성)</option>
          {(ko.length ? ko : voices).map((v) => <option key={v.name} value={v.name}>{v.name} ({v.lang})</option>)}
        </select>
      </div>
      {voices.length > 0 && !ko.length && <p className="hint">⚠️ 한국어 음성이 없어요. Windows 설정 → 시간 및 언어 → 음성 → <b>음성 추가</b>에서 한국어를 설치하세요.</p>}
    </div>
  );
}
