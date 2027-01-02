import React, { useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const EXAMPLES = ['동네 카페 예약 사이트', '재고 관리 API 서버', '간단한 점프 게임', '월별 매출 보고서', '회원 가입되는 게시판', '폴더 사진 이름 한 번에 바꾸는 도구'];

// 🪄 무엇이든 만들기: 한 줄 요청 → 비서실장이 종류 판단 → 확인 → 틀 + 🤖 자율 모드로 만들기
export default function Anything({ onClose, onOpenAuto, flash }) {
  const [text, setText] = useState('');
  const [plan, setPlan] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [done, setDone] = useState(null);
  const [budget, setBudget] = useState(5);
  const [hours, setHours] = useState(3);

  async function understand() {
    setBusy('understand'); setErr('');
    try { setPlan(await api.make.understand(text)); } catch (e) { setErr(cleanError(e)); } finally { setBusy(''); }
  }
  async function build() {
    setBusy('build'); setErr('');
    try {
      const r = await api.make.build(plan, { budgetUsd: Number(budget), hours: Number(hours) });
      setDone(r);
      flash?.(`🪄 「${r.project}」 만들기 시작!`);
    } catch (e) { setErr(cleanError(e)); } finally { setBusy(''); }
  }
  const k = plan && plan.kinds[plan.kind];

  return (
    <div className="any-back" onClick={onClose}>
      <div className="any-modal" onClick={(e) => e.stopPropagation()}>
        <div className="spread"><b style={{ fontSize: 17 }}>🪄 무엇이든 만들기</b><button className="link" onClick={onClose}>닫기</button></div>

        {!plan && !done && (
          <>
            <p className="muted small" style={{ margin: '6px 0 10px' }}>만들고 싶은 걸 한 줄로 적으면, 종류를 판단해서 틀을 깔고 AI 직원들이 만들어요.</p>
            <textarea rows={3} autoFocus placeholder="예: 동네 카페 예약 사이트 만들어 줘. 메뉴 보기랑 예약 시간 고르기가 있으면 좋겠어" value={text} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && text.trim().length >= 3) understand(); }} />
            <div className="any-chips">{EXAMPLES.map((x) => <button key={x} className="ghost small" onClick={() => setText(x)}>{x}</button>)}</div>
            <button style={{ width: '100%', marginTop: 10 }} disabled={text.trim().length < 3 || !!busy} onClick={understand}>{busy ? '⏳ 비서실장이 살펴보는 중...' : '다음 → 어떻게 만들지 보기'}</button>
          </>
        )}

        {plan && !done && (
          <>
            <div className="any-kind">
              <span style={{ fontSize: 28 }}>{k.icon}</span>
              <div style={{ flex: 1 }}>
                <select value={plan.kind} onChange={(e) => setPlan({ ...plan, kind: e.target.value })}>
                  {Object.entries(plan.kinds).map(([id, v]) => <option key={id} value={id}>{v.icon} {v.label}</option>)}
                </select>
                <div className="muted small">{k.stack}</div>
              </div>
              {!plan.byAI && <span className="muted small">낱말로 추측했어요</span>}
            </div>
            <label className="any-field">제목<input value={plan.title} onChange={(e) => setPlan({ ...plan, title: e.target.value })} /></label>
            <label className="any-field">프로젝트 폴더 이름<input value={plan.name} onChange={(e) => setPlan({ ...plan, name: e.target.value })} /></label>
            {plan.summary && <p className="small" style={{ margin: '8px 0' }}>{plan.summary}</p>}
            {plan.features?.length > 0 && <div className="small"><b>핵심 기능</b><ul style={{ margin: '4px 0 8px 18px', padding: 0 }}>{plan.features.map((f, i) => <li key={i}>{f}</li>)}</ul></div>}
            {plan.steps?.length > 0 && <div className="small"><b>만드는 순서</b><ol style={{ margin: '4px 0 8px 18px', padding: 0 }}>{plan.steps.map((s, i) => <li key={i}>{s}</li>)}</ol></div>}
            <div className="row small" style={{ gap: 10, flexWrap: 'wrap' }}>
              <label className="row" style={{ gap: 4 }}>💵 최대 $<input type="number" min="1" max="50" style={{ width: 60 }} value={budget} onChange={(e) => setBudget(e.target.value)} /></label>
              <label className="row" style={{ gap: 4 }}>⏱️ 최대<input type="number" min="1" max="24" style={{ width: 50 }} value={hours} onChange={(e) => setHours(e.target.value)} />시간</label>
            </div>
            <div className="hint">🤖 자율 모드로 만들어요: 작업마다 🔀 PR로 나눠 검사하고, 한도에 닿으면 멈춰요. 확인 방법: {k.check}</div>
            <div className="row" style={{ gap: 6, marginTop: 10 }}>
              <button className="ghost" onClick={() => setPlan(null)}>← 다시 적기</button>
              <button style={{ flex: 1 }} disabled={!!busy || !plan.name.trim()} onClick={build}>{busy ? '⏳ 틀을 깔고 계획 세우는 중...' : '🚀 만들기 시작'}</button>
            </div>
          </>
        )}

        {done && (
          <div style={{ textAlign: 'center', padding: '10px 0' }}>
            <div style={{ fontSize: 34 }}>🚀</div>
            <b>「{done.project}」 프로젝트를 만들었어요</b>
            <p className="small muted">틀 파일 {done.files.length}개 · {done.runId ? `작업 ${done.tasks}개로 만드는 중` : ''}</p>
            {done.runError && <div className="sync-error small" style={{ textAlign: 'left' }}>⚠️ {done.runError}</div>}
            <div className="row" style={{ gap: 6, justifyContent: 'center', marginTop: 10 }}>
              <button onClick={() => { onOpenAuto?.(); onClose(); }}>🤖 진행 상황 보기</button>
              <button className="ghost" onClick={() => { setDone(null); setPlan(null); setText(''); }}>🪄 하나 더</button>
            </div>
          </div>
        )}
        {err && <div className="sync-error small" style={{ marginTop: 8 }}>⚠️ {err}</div>}
      </div>
    </div>
  );
}
