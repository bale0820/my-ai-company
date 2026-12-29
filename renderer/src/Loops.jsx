import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';
import EnhanceButton from './PromptEnhancer.jsx';

const api = window.company;
const DAYS = ['일', '월', '화', '수', '목', '금', '토'];
const EXAMPLES = [
  { name: '아침 브리핑', prompt: '오늘 할 일과 진행 중인 프로젝트를 3줄로 정리해 줘', schedule: { type: 'weekdays', time: '08:50' }, stop: { until: '' , maxRuns: 20 } },
  { name: '리눅스마스터 퀴즈', prompt: '리눅스마스터 2급 기출 스타일 문제 3개를 내고, 맨 아래에 정답과 해설을 붙여 줘', schedule: { type: 'daily', time: '21:00' }, stop: { maxRuns: 30 } },
  { name: '테스트 통과까지', prompt: '테스트를 실행해서 실패하는 것을 하나씩 고쳐 줘. 모두 통과하면 알려 줘', schedule: { type: 'interval', everyMin: 30 }, stop: { onDone: true, maxRuns: 6 }, check: '모든 테스트가 통과했다고 보고했는가' },
];

function when(t) {
  if (!t) return '-';
  return new Date(t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

const EMPTY = { name: '', agentId: '', projectName: '', prompt: '', schedule: { type: 'daily', time: '09:00', days: [1], everyMin: 60, at: '' }, check: '', stop: { maxRuns: 10, until: '', onDone: false }, quietIfSame: true };

function Form({ agents, projects, initial, onSave, onCancel }) {
  const [f, setF] = useState(() => ({ ...EMPTY, ...initial, schedule: { ...EMPTY.schedule, ...initial?.schedule }, stop: { ...EMPTY.stop, ...initial?.stop } }));
  const [err, setErr] = useState('');
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const setS = (k, v) => setF((x) => ({ ...x, schedule: { ...x.schedule, [k]: v } }));
  const setStop = (k, v) => setF((x) => ({ ...x, stop: { ...x.stop, [k]: v } }));
  const agent = agents.find((a) => a.id === f.agentId);
  const isLocal = String(agent?.model || '').startsWith('local:');

  async function save(e) {
    e.preventDefault();
    setErr('');
    try {
      await onSave(f);
    } catch (er) {
      setErr(cleanError(er));
    }
  }

  return (
    <form className="loop-form" onSubmit={save}>
      {!initial?.id && (
        <div className="chips">
          <span className="muted small">예시:</span>
          {EXAMPLES.map((x) => (
            <button type="button" key={x.name} className="chip" onClick={() => setF((cur) => ({ ...cur, ...x, schedule: { ...cur.schedule, ...x.schedule }, stop: { ...EMPTY.stop, ...x.stop }, check: x.check || '' }))}>{x.name}</button>
          ))}
        </div>
      )}
      <div className="grid2">
        <label>이름<input value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="예: 아침 브리핑" /></label>
        <label>담당 직원
          <select value={f.agentId} onChange={(e) => set('agentId', e.target.value)}>
            <option value="">고르세요</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.title} ({a.modelLabel})</option>)}
          </select>
        </label>
      </div>
      <label>프로젝트 <span className="muted small">(고르면 그 폴더에서 파일 작업 · 결재 필요 / 비우면 대화로)</span>
        <select value={f.projectName} onChange={(e) => set('projectName', e.target.value)}>
          <option value="">없음 (대화로 답하기)</option>
          {projects.map((p) => <option key={p.name} value={p.name}>📂 {p.name}</option>)}
        </select>
      </label>
      {isLocal && <p className="hint">🏠 사내 AI 직원은 무료예요. 프로젝트를 고르면 💻 파일도 직접 고쳐요 (코딩 모델 추천). 복잡한 일은 Claude·GPT가 더 잘해요.</p>}
      <label>할 일<textarea rows={3} value={f.prompt} onChange={(e) => set('prompt', e.target.value)} placeholder="예: 오늘 할 일을 3줄로 정리해 줘" /></label>
      <div className="row"><EnhanceButton small text={f.prompt} kind="loop" agents={agents} onApply={(t) => set('prompt', t)} /></div>

      <div className="loop-sched">
        <b>⏰ 언제</b>
        <select value={f.schedule.type} onChange={(e) => setS('type', e.target.value)}>
          <option value="daily">매일</option>
          <option value="weekdays">평일 (월~금)</option>
          <option value="weekly">매주 요일 선택</option>
          <option value="interval">N분마다</option>
          <option value="once">한 번만</option>
        </select>
        {['daily', 'weekdays', 'weekly'].includes(f.schedule.type) && <input type="time" value={f.schedule.time} onChange={(e) => setS('time', e.target.value)} />}
        {f.schedule.type === 'interval' && <><input type="number" min={15} step={5} value={f.schedule.everyMin} onChange={(e) => setS('everyMin', e.target.value)} style={{ width: 80 }} /> 분마다 <span className="muted small">(최소 15분)</span></>}
        {f.schedule.type === 'once' && <input type="datetime-local" value={f.schedule.at || ''} onChange={(e) => setS('at', e.target.value)} />}
        {f.schedule.type === 'weekly' && (
          <span className="days">
            {DAYS.map((d, i) => (
              <button type="button" key={d} className={f.schedule.days.includes(i) ? 'on' : ''} onClick={() => setS('days', f.schedule.days.includes(i) ? f.schedule.days.filter((x) => x !== i) : [...f.schedule.days, i])}>{d}</button>
            ))}
          </span>
        )}
      </div>

      {f.schedule.type !== 'once' && (
        <div className="loop-stop">
          <b>🛑 언제 멈출까</b> <span className="muted small">(하나 이상 필수 · 끝없이 돌면 비용이 계속 나가요)</span>
          <label className="inline"><input type="number" min={0} value={f.stop.maxRuns} onChange={(e) => setStop('maxRuns', e.target.value)} style={{ width: 70 }} /> 회 실행하면</label>
          <label className="inline"><input type="date" value={f.stop.until} onChange={(e) => setStop('until', e.target.value)} /> 까지</label>
          <label className="inline"><input type="checkbox" checked={f.stop.onDone} onChange={(e) => setStop('onDone', e.target.checked)} /> 직원이 "[완료]"라고 하면</label>
        </div>
      )}

      <label>✅ 완료 기준 <span className="muted small">(선택 · 매번 결과를 이 기준으로 검사, 사내 AI가 있으면 무료)</span>
        <input value={f.check} onChange={(e) => set('check', e.target.value)} placeholder="예: 할 일이 3개 이상 있고 빈 답이 아닌가" />
      </label>
      <label className="inline"><input type="checkbox" checked={f.quietIfSame} onChange={(e) => set('quietIfSame', e.target.checked)} /> 결과가 지난번과 같으면 알림 생략</label>
      {err && <p className="error">⚠️ {err}</p>}
      <div className="row">
        <button>{initial?.id ? '저장' : '⏰ 예약 만들기'}</button>
        <button type="button" className="ghost" onClick={onCancel}>취소</button>
      </div>
    </form>
  );
}

// ⏰ 예약 탭
export default function Loops({ agents, projects, flash }) {
  const [list, setList] = useState([]);
  const [editing, setEditing] = useState(null); // null | {} (새로) | loop
  const [open, setOpen] = useState(null);

  async function load() {
    setList(await api.loops.list());
  }
  useEffect(() => {
    load();
    const offs = [api.on('loops-changed', load), api.on('loop-report', (r) => flash(`⏰ ${r.name}: ${r.ok ? '완료' : '실패'}${r.stopped ? ' · ' + r.stopped : ''}`))];
    return () => offs.forEach((o) => o());
  }, []);

  async function save(f) {
    if (f.id) await api.loops.update(f.id, f);
    else await api.loops.create(f);
    setEditing(null);
    flash('⏰ 저장했어요');
  }

  return (
    <div className="loops">
      <div className="run-head">
        <b>⏰ 예약·반복 작업</b>
        <span className="badge">{list.filter((l) => l.enabled).length}개 켜짐</span>
        {!editing && <button className="ghost small push" onClick={() => setEditing({})}>＋ 새 예약</button>}
      </div>
      <p className="hint">정해진 때마다 직원이 일하고 → 결과를 기준으로 스스로 검사하고 → 보고해요. 프로그램이 켜져 있어야 돌아가요 (꺼져 있던 동안 놓친 건 켤 때 한 번 실행).</p>

      {editing && <Form agents={agents} projects={projects} initial={editing.id ? editing : null} onSave={save} onCancel={() => setEditing(null)} />}

      {!editing && list.length === 0 && <p className="tip">아직 예약이 없어요. <b>＋ 새 예약</b>에서 예시(아침 브리핑, 퀴즈, 테스트 통과까지)를 눌러 보세요.</p>}

      <div className="loop-list">
        {list.map((l) => (
          <div key={l.id} className={'loop-item' + (l.enabled ? '' : ' off')}>
            <div className="loop-head" onClick={() => setOpen(open === l.id ? null : l.id)}>
              <label className="toggle" onClick={(e) => e.stopPropagation()}>
                <input type="checkbox" checked={l.enabled} onChange={(e) => api.loops.update(l.id, { enabled: e.target.checked }).catch((er) => flash('⚠️ ' + cleanError(er)))} />
              </label>
              <div className="loop-main">
                <div><b>{l.name}</b> <span className="muted small">· {l.agentName}{l.projectName ? ` · 📂 ${l.projectName}` : ''}</span></div>
                <div className="muted small">
                  {l.when} · {l.running ? <span className="ok">● 실행 중...</span> : l.enabled ? `다음 ${when(l.nextAt)}` : l.stoppedReason || '꺼짐'}
                  {' · '}{l.runCount || 0}회 실행{l.stop.maxRuns ? `/${l.stop.maxRuns}` : ''}
                </div>
              </div>
              {l.runs.length > 0 && <span className={'loop-last ' + (l.runs[l.runs.length - 1].ok ? 'ok' : 'no')}>{l.runs[l.runs.length - 1].ok ? '✅' : '❌'}</span>}
            </div>
            {open === l.id && (
              <div className="loop-body">
                <div className="loop-prompt">📝 {l.prompt}</div>
                {l.check && <div className="muted small">✅ 기준: {l.check}</div>}
                <div className="row">
                  <button disabled={l.running} onClick={() => api.loops.runNow(l.id).then(() => flash('▶ 지금 실행해요')).catch((e) => flash('⚠️ ' + cleanError(e)))}>▶ 지금 실행</button>
                  <button className="ghost" onClick={() => setEditing(l)}>✏️ 수정</button>
                  <button className="ghost danger-text" onClick={() => confirm(`"${l.name}" 예약을 지울까요?`) && api.loops.remove(l.id)}>삭제</button>
                </div>
                <div className="loop-runs">
                  {[...l.runs].reverse().slice(0, 10).map((r) => (
                    <div key={r.at} className={'loop-run ' + (r.ok ? 'ok' : 'no')}>
                      <span>{r.ok ? '✅' : '❌'} {when(r.at)} · {r.n}번째{r.manual ? ' (수동)' : ''}{r.quiet ? ' · 🔕 같은 결과' : ''}{r.done ? ' · 🎯 완료' : ''}</span>
                      <div className="muted small">{r.error ? '⚠️ ' + r.error : r.summary}</div>
                      {r.check && <div className="small">{r.check.pass ? '🟢 검사 통과' : '🔴 검사 실패'} ({r.check.by}): {r.check.reason}</div>}
                    </div>
                  ))}
                  {!l.runs.length && <div className="muted small">아직 실행 기록이 없어요.</div>}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
