import React, { useEffect, useRef, useState } from 'react';
import { cleanError } from './util.js';
import EnhanceButton from './PromptEnhancer.jsx';
import { TunePanel, CodePanel } from './GameTune.jsx';

const api = window.company;
const STATUS = { waiting: '⏳ 대기', creating: '🆕 프로젝트 생성', coding: '✍️ 코드 작성', assembling: '🧱 씬 조립', fixing: '🛠️ 오류 수정', building: '📦 실행 파일 빌드', playtesting: '🎮 자동 플레이 테스트', done: '✅ 완성', failed: '❌ 실패', 'needs-close': '⏸ Unity를 닫아 주세요' };
const GENRE_LABEL = { physics: '🧪 물리', tycoon: '💰 경영', ecosystem: '🐜 생태계', city: '🏭 도시·공장', free: '✨ 자유' };
const IDEAS = {
  physics: '도미노와 공, 경사면을 마우스 버튼으로 배치하고 ▶를 누르면 연쇄 반응이 일어나는 물리 샌드박스',
  tycoon: '작은 카페를 운영하는 게임. 손님이 시간마다 오고, 메뉴 가격·직원 수·인테리어를 업그레이드해서 하루 매출을 올린다',
  ecosystem: '풀, 토끼, 여우가 사는 섬. 토끼는 풀을 먹고 번식하고, 여우는 토끼를 잡아먹는다. 개체 수 그래프를 실시간으로 보여 준다',
  city: '광산 → 제련소 → 공장으로 이어지는 자원 생산 라인을 버튼으로 짓고, 컨베이어 속도와 생산량 균형을 맞추는 시뮬레이션',
  free: '',
};

const images = new Map(); // 작업별 참고 그림 (기획서 쓸 때 다시 보여 주기)

function readImage(file) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return reject(new Error('PNG/JPG/WEBP 그림만 넣을 수 있어요'));
    if (file.size > 4 * 1024 * 1024) return reject(new Error('그림은 4MB 이하로 넣어 주세요'));
    const r = new FileReader();
    r.onload = () => resolve({ mediaType: file.type, base64: String(r.result).split(',')[1], name: file.name });
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

function NewForm({ agents, onCreated, flash }) {
  const builders = agents.filter((a) => a.provider === 'claude' || a.provider === 'openai');
  const firstGpt = builders.find((a) => a.provider === 'openai');
  const defClaude = builders.find((a) => a.departmentId === 'game') || builders.find((a) => a.provider === 'claude');
  const [f, setF] = useState({ name: '', idea: '', genre: 'ecosystem', dim: '3d', materials: '', b1: defClaude?.id || '', b2: firstGpt?.id || '', compare: !!firstGpt });
  const [image, setImage] = useState(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));

  async function addFiles(e) {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    for (const file of files) {
      try {
        if (file.type.startsWith('image/')) setImage(await readImage(file));
        else if (file.size <= 512 * 1024) set('materials', (f.materials ? f.materials + '\n\n' : '') + `[${file.name}]\n` + (await file.text()));
        else flash('⚠️ 글 자료는 512KB 이하만 넣을 수 있어요');
      } catch (err) {
        flash('⚠️ ' + cleanError(err));
      }
    }
  }

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const job = await api.maker.create({ name: f.name, idea: f.idea, genre: f.genre, dim: f.dim, materials: f.materials, builders: [f.b1, f.b2], compare: f.compare });
      onCreated(job.id);
      if (image) images.set(job.id, image);
      flash('❓ 기획 전에 물어볼 것을 정리하고 있어요');
      await api.maker.interview(job.id, image);
    } catch (err) {
      flash('⚠️ ' + cleanError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="loop-form" onSubmit={submit}>
      <div className="chips">
        {Object.entries(GENRE_LABEL).map(([k, l]) => (
          <button type="button" key={k} className={'chip' + (f.genre === k ? ' rec' : '')} onClick={() => setF((x) => ({ ...x, genre: k, idea: x.idea && !Object.values(IDEAS).includes(x.idea) ? x.idea : IDEAS[k] }))}>{l}</button>
        ))}
        <span className="push" />
        <select value={f.dim} onChange={(e) => set('dim', e.target.value)}>
          <option value="3d">3D</option>
          <option value="2d">2D</option>
        </select>
      </div>
      <label>게임 이름<input value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="예: 토끼와여우섬" /></label>
      <label>어떤 게임? (프롬프트)<textarea rows={f.idea.length > 300 ? 12 : 4} value={f.idea} onChange={(e) => set('idea', e.target.value)} placeholder="대충 써도 돼요. ✨ 자세하게 다듬기를 누르면 AI가 규칙·수치·화면·완성 기준을 채워 줘요." /></label>
      <div className="row"><EnhanceButton text={f.idea} kind="game" agents={agents} context={`장르: ${GENRE_LABEL[f.genre]} / ${f.dim.toUpperCase()}${f.materials ? `\n자료: ${f.materials.slice(0, 1500)}` : ''}`} onApply={(t) => set('idea', t)} /></div>
      <label>참고 자료 <span className="muted small">(수치·규칙·설정 문서 등 · 텍스트 파일이나 그림 1장 첨부 가능)</span>
        <textarea rows={3} value={f.materials} onChange={(e) => set('materials', e.target.value)} placeholder="예: 토끼 수명 20초, 번식 확률 30%, 여우는 5초마다 배고픔 +1 …" />
      </label>
      <div className="row">
        <button type="button" className="ghost" onClick={() => fileRef.current?.click()}>📎 자료 첨부</button>
        <input ref={fileRef} type="file" multiple accept=".txt,.md,.csv,.json,image/*" hidden onChange={addFiles} />
        {image && <span className="muted small">🖼️ {image.name} <button type="button" className="link" onClick={() => setImage(null)}>빼기</button></span>}
      </div>

      <div className="loop-sched">
        <b>👷 만들 직원</b>
        <select value={f.b1} onChange={(e) => set('b1', e.target.value)}>
          {builders.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.modelLabel}</option>)}
        </select>
        <label className="inline"><input type="checkbox" checked={f.compare} onChange={(e) => set('compare', e.target.checked)} /> 다른 직원도 따로 만들어서 비교</label>
        {f.compare && (
          <select value={f.b2} onChange={(e) => set('b2', e.target.value)}>
            <option value="">고르세요</option>
            {builders.filter((a) => a.id !== f.b1).map((a) => <option key={a.id} value={a.id}>{a.name} · {a.modelLabel}</option>)}
          </select>
        )}
      </div>
      {!firstGpt && <p className="hint">💡 GPT-6.3 Astra로 만들어 보려면 사무실의 <b>🧑‍💼 채용</b>에서 모델을 GPT-6.3 Astra로 골라 직원을 뽑으세요 (ChatGPT 구독 로그인 시 구독으로 사용).</p>}
      <p className="hint">흐름: ❓ AI가 빠진 정보 질문 → 📝 기획서(확인·수정) → ✍️ 코드 작성(파일 쓰기 자동 승인) → 🧱 Unity가 뒤에서 씬 조립 → 📦 .exe 빌드 → 🎮 자동 플레이 테스트(창 캡처 + 오류) → 🛠️ 오류는 직원이 고침(최대 3번) → 🎮 실행</p>
      <div className="row"><button disabled={busy}>{busy ? '❓ 질문 정리 중…' : '📝 기획 시작 (먼저 몇 가지 물어봐요)'}</button></div>
    </form>
  );
}

// 🎮 자동 플레이 테스트 결과 (캡처 + 오류)
function Playtest({ job, b, flash, busy }) {
  const [img, setImg] = useState(null);
  const pt = b.playtest;
  useEffect(() => { if (pt?.hasShot) api.maker.shot(job.id, b.projectName).then(setImg); else setImg(null); }, [pt?.at]);
  if (!pt) return null;
  return (
    <div className="playtest">
      <div className="small"><b>🎮 플레이 테스트</b> <span className="muted">{new Date(pt.at).toLocaleTimeString('ko-KR')} · {pt.windowFound ? `창 "${pt.title}" 확인` : pt.exited ? '창이 뜨기 전에 꺼짐' : '창 못 찾음'} · 오류 {pt.errors.length}개</span></div>
      {img && <img className="eye-shot" src={`data:${img.mediaType};base64,${img.base64}`} alt="게임 화면" />}
      {pt.errors.slice(0, 4).map((e, i) => <div key={i} className="mono small sev-text">{e}</div>)}
      <div className="row wrap">
        <button className="ghost" disabled={busy} onClick={() => api.maker.playtest(job.id, b.projectName).then(() => flash('🎮 테스트 완료')).catch((e) => flash('⚠️ ' + cleanError(e)))}>🎮 다시 플레이 테스트</button>
        {img && <button className="ghost" onClick={() => api.maker.askScreen(job.id, b.projectName).then(() => flash(`💬 ${b.agentName}에게 물어봤어요. 사무실에서 답을 확인하세요`)).catch((e) => flash('⚠️ ' + cleanError(e)))}>💬 화면 보여 주고 묻기</button>}
      </div>
    </div>
  );
}

function Job({ job, flash, agents }) {
  const [design, setDesign] = useState(job.design);
  const [edit, setEdit] = useState(false);
  const [req, setReq] = useState({});
  const [answers, setAnswers] = useState([]);
  const [panel, setPanel] = useState({}); // projectName -> 'tune' | 'code' | null
  useEffect(() => { if (!edit) setDesign(job.design); }, [job.design]);
  const busy = ['building', 'planning', 'interviewing'].includes(job.status);
  const run = (p, ok) => p.then(() => ok && flash(ok)).catch((e) => flash('⚠️ ' + cleanError(e)));

  return (
    <div className="maker-job">
      <div className="run-head">
        <b>🪄 {job.name}</b>
        <span className="badge">{GENRE_LABEL[job.genre]} · {job.dim.toUpperCase()}</span>
        <span className={'badge' + (job.status === 'done' ? ' run' : '')}>{{ draft: '초안', interviewing: '❓ 질문 정리 중', interview: '❓ 답을 기다려요', planning: '📝 기획 중', planned: '📝 기획 완료', building: '🛠️ 만드는 중', done: '✅ 완성', partial: '⚠️ 일부 완성' }[job.status]}</span>
        <button className="ghost small push" onClick={() => confirm('이 제작 기록을 지울까요? (Unity 프로젝트 폴더는 남아요)') && api.maker.remove(job.id)}>삭제</button>
      </div>

      {job.status === 'interview' && job.questions?.length > 0 && (
        <div className="interview">
          <b>❓ 기획서를 쓰기 전에 몇 가지만 물어볼게요</b>
          <p className="hint">비워 두면 추천 답(흐린 글씨)을 그대로 써요.</p>
          {job.questions.map((q, i) => (
            <label key={i}>
              {i + 1}. {q.q}
              <input value={answers[i] || ''} onChange={(e) => setAnswers((a) => { const n = [...a]; n[i] = e.target.value; return n; })} placeholder={q.suggest} />
            </label>
          ))}
          <div className="row">
            <button className="big-go" onClick={() => run(api.maker.answer(job.id, answers, images.get(job.id) || null), '📝 기획서를 쓰는 중이에요')}>📝 답하고 기획서 쓰기</button>
            <button className="ghost" onClick={() => run(api.maker.answer(job.id, [], images.get(job.id) || null), '추천 답으로 기획서를 써요')}>추천 답 그대로</button>
          </div>
        </div>
      )}

      {job.design && (
        <details open={job.status === 'planned'} className="review-box">
          <summary>📝 기획서 {job.status === 'planned' && '— 확인하고 고친 뒤 만들기 시작'}</summary>
          {edit ? (
            <>
              <textarea className="design-edit" rows={14} value={design} onChange={(e) => setDesign(e.target.value)} />
              <div className="row">
                <button onClick={() => run(api.maker.updateDesign(job.id, design), '저장했어요').then(() => setEdit(false))}>저장</button>
                <button className="ghost" onClick={() => { setDesign(job.design); setEdit(false); }}>취소</button>
              </div>
            </>
          ) : (
            <div className="op-body">{job.design}</div>
          )}
          {!edit && !busy && <button className="link" onClick={() => setEdit(true)}>✏️ 기획서 고치기</button>}
        </details>
      )}

      {job.status === 'planned' && (
        <div className="row">
          <button className="big-go" onClick={() => run(api.maker.build(job.id), '🛠️ 만들기 시작! 완성되면 알려 드려요')}>🛠️ 만들기 시작 ({job.builds.length === 2 ? '두 직원이 각각' : '1개'})</button>
          <button className="ghost" onClick={() => run(api.maker.plan(job.id), '📝 기획서를 다시 써요')}>📝 기획서 다시 쓰기</button>
        </div>
      )}

      {!['draft', 'planning', 'planned', 'interview', 'interviewing'].includes(job.status) && (
        <div className={'maker-builds' + (job.builds.length === 2 ? ' two' : '')}>
          {job.builds.map((b) => (
            <div key={b.projectName} className="maker-build">
              <div><b>{b.agentName}</b> <span className="muted small">📂 {b.projectName}</span></div>
              <div className="maker-status">{STATUS[b.status] || b.status}{b.fixes ? ` · 수정 ${b.fixes}번` : ''}</div>
              {b.error && <div className="step-fail">{b.error}</div>}
              <Playtest job={job} b={b} flash={flash} busy={busy} />
              {(b.status === 'done' || b.status === 'failed' || b.exe) && (
                <div className="seg two small-seg">
                  <button className={panel[b.projectName] === 'tune' ? 'on' : ''} onClick={() => setPanel((p) => ({ ...p, [b.projectName]: p[b.projectName] === 'tune' ? null : 'tune' }))}>🎛️ 조정<small>값만 바꾸기 · 0원</small></button>
                  <button className={panel[b.projectName] === 'code' ? 'on' : ''} onClick={() => setPanel((p) => ({ ...p, [b.projectName]: p[b.projectName] === 'code' ? null : 'code' }))}>📝 코드<small>직접 고치기 · 부분만 AI</small></button>
                </div>
              )}
              {panel[b.projectName] === 'tune' && <TunePanel job={job} b={b} flash={flash} onAskAI={(t) => run(api.maker.revise(job.id, b.projectName, t), '✏️ 조정 값을 만드는 중이에요')} />}
              {panel[b.projectName] === 'code' && <CodePanel job={job} b={b} flash={flash} busy={busy} />}
              <div className="row wrap">
                {b.exe && <button onClick={() => run(api.maker.play(job.id, b.projectName))}>🎮 실행</button>}
                <button className="ghost" disabled={busy} onClick={() => run(api.maker.open(job.id, b.projectName), 'Unity를 여는 중이에요')}>Unity로 열기</button>
                {(b.status === 'needs-close' || b.status === 'failed') && <button className="ghost" disabled={busy} onClick={() => run(api.maker.rebuild(job.id, b.projectName))}>🧱 다시 조립</button>}
              </div>
              {(b.status === 'done' || b.status === 'failed') && !busy && (
                <div className="row">
                  <input value={req[b.projectName] || ''} onChange={(e) => setReq((r) => ({ ...r, [b.projectName]: e.target.value }))} placeholder="✏️ 고쳐 줘: 여우를 더 빠르게, 그래프 추가 …" />
                  <EnhanceButton small label={false} text={req[b.projectName]} kind="game" agents={agents} context={`게임 "${job.name}" 수정 요청이다. 다듬은 결과는 짧은 수정 지시(무엇을·얼마나·어디서·확인 방법)로.\n[기획서]\n${job.design.slice(0, 1500)}`} onApply={(t) => setReq((r) => ({ ...r, [b.projectName]: t }))} />
                  <button disabled={!req[b.projectName]?.trim()} onClick={() => run(api.maker.revise(job.id, b.projectName, req[b.projectName]), '✏️ 고치는 중이에요').then(() => setReq((r) => ({ ...r, [b.projectName]: '' })))}>보내기</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {busy && <button className="link" onClick={() => api.maker.cancel(job.id)}>⏹ 지금 돌고 있는 Unity 멈추기</button>}

      <details className="maker-log">
        <summary className="muted small">진행 기록 ({job.log.length})</summary>
        {job.log.slice(-40).map((l) => <div key={l.t + l.text} className="small">{new Date(l.t).toLocaleTimeString('ko-KR')} {l.text}</div>)}
      </details>
    </div>
  );
}

// 🪄 프롬프트로 게임 만들기
export default function GameMaker({ agents, flash }) {
  const [jobs, setJobs] = useState([]);
  const [showForm, setShowForm] = useState(false);
  async function load() { setJobs(await api.maker.list()); }
  useEffect(() => { load(); return api.on('maker-changed', load); }, []);

  return (
    <div className="game-maker">
      <div className="run-head">
        <b>🪄 프롬프트로 게임 만들기</b>
        {!showForm && <button className="ghost small push" onClick={() => setShowForm(true)}>＋ 새 게임</button>}
      </div>
      <p className="hint">아이디어와 자료를 주면 직원이 기획서를 쓰고, Unity 코드를 짜고, 프로그램이 Unity를 뒤에서 돌려 <b>실행 파일까지</b> 만들어요. 만든 코드에는 한국어 설명 주석이 달려 있어서 공부용으로도 좋아요.</p>
      {showForm && <NewForm agents={agents} flash={flash} onCreated={() => setShowForm(false)} />}
      {!showForm && !jobs.length && <p className="tip"><b>＋ 새 게임</b>을 눌러 장르를 고르면 예시 프롬프트가 채워져요.</p>}
      {jobs.map((j) => <Job key={j.id} job={j} flash={flash} agents={agents} />)}
    </div>
  );
}
