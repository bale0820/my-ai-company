import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const STATUS = {
  planning: ['🧭 계획 세우는 중', 'run'],
  planned: ['📝 계획 확인 대기', 'meh'],
  running: ['🚀 진행 중', 'run'],
  pausing: ['⏸ 멈추는 중', 'meh'],
  paused: ['⏸ 일시정지', 'meh'],
  waiting: ['⏳ 한도 대기', 'meh'],
  done: ['🏁 완료', 'ok'],
  stopped: ['⏹ 멈춤', 'meh'],
  failed: ['❌ 실패', 'bad'],
};
const TASK = { todo: '⬜', doing: '⏳', done: '✅', failed: '❌', skipped: '⏭' };
const fmtMin = (ms) => { const m = Math.round(ms / 60000); return m < 60 ? `${m}분` : `${Math.floor(m / 60)}시간 ${m % 60}분`; };

export default function AutoPilot({ projects, project, agents, flash, onOpenPR }) {
  const [runs, setRuns] = useState(null);
  const [now, setNow] = useState(Date.now());
  const load = () => api.autopilot.list().then(setRuns).catch((e) => flash?.('⚠️ ' + cleanError(e)));
  useEffect(() => {
    load();
    const off = api.on('autopilot-changed', load);
    const t = setInterval(() => { setNow(Date.now()); load(); }, 20000);
    return () => { off(); clearInterval(t); };
  }, []);
  if (!runs) return <p className="muted">불러오는 중...</p>;
  const current = runs.find((r) => ['planning', 'planned', 'running', 'pausing', 'paused', 'waiting'].includes(r.status));
  const past = runs.filter((r) => r !== current);
  return (
    <div className="ap">
      <div className="ap-flow small">🎯 목표 → 🧭 기획이 작업 카드로 나눔 → 👷 카드마다 직원이 처리 + 🧪 검사 (실패 시 스스로 고침) → 🔁 전체 리뷰 → ✅ 합치기 (선택)</div>
      {current ? <RunView run={current} agents={agents} flash={flash} now={now} onOpenPR={onOpenPR} /> : <NewRun projects={projects} project={project} agents={agents} flash={flash} />}
      {past.length > 0 && (
        <>
          <h3 style={{ margin: '18px 0 6px' }}>지난 자율 작업</h3>
          {past.slice(0, 10).map((r) => <PastRun key={r.id} run={r} flash={flash} onOpenPR={onOpenPR} canResume={!current} />)}
        </>
      )}
    </div>
  );
}

function NewRun({ projects, project, agents, flash }) {
  const [form, setForm] = useState({ project: project?.name || projects[0]?.name || '', goal: '', budgetUsd: 5, hours: 3, maxTasks: 8, autoMerge: false, askOthers: false, startNow: false });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { if (project?.name) setForm((f) => ({ ...f, project: project.name })); }, [project?.name]);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  async function go() {
    setBusy(true);
    setErr('');
    try {
      await api.autopilot.plan({ ...form, budgetUsd: Number(form.budgetUsd), hours: Number(form.hours), maxTasks: Number(form.maxTasks) });
    } catch (e) {
      setErr(cleanError(e));
    } finally {
      setBusy(false);
    }
  }
  if (!projects.length) return <div className="card">먼저 왼쪽에서 프로젝트를 만드세요.</div>;
  return (
    <div className="card ap-new">
      <h3 style={{ marginTop: 0 }}>🤖 새 자율 작업</h3>
      <label className="small">프로젝트</label>
      <select value={form.project} onChange={set('project')}>{projects.map((p) => <option key={p.name} value={p.name}>📂 {p.name}</option>)}</select>
      <label className="small" style={{ marginTop: 8 }}>🎯 목표 (무엇을 끝내 두면 될까요?)</label>
      <textarea rows={4} value={form.goal} onChange={set('goal')} placeholder={'예: 장바구니에 쿠폰 할인과 결제 화면을 만들고, 결제 금액 계산 테스트까지 통과시켜 줘.\n자세히 적을수록 계획이 정확해져요.'} />
      <div className="ap-limits">
        <div><label className="small">💰 예산 (USD)</label><input type="number" min="0.5" max="100" step="0.5" value={form.budgetUsd} onChange={set('budgetUsd')} /></div>
        <div><label className="small">⏱️ 최대 시간</label><input type="number" min="0.25" max="24" step="0.5" value={form.hours} onChange={set('hours')} /></div>
        <div><label className="small">🔢 작업 카드 최대</label><input type="number" min="1" max="20" value={form.maxTasks} onChange={set('maxTasks')} /></div>
      </div>
      <label className="switch"><input type="checkbox" checked={form.autoMerge} onChange={set('autoMerge')} /><span>✅ 검사·리뷰를 모두 통과하면 자동으로 합치기 <span className="muted">(끄면 PR로 남겨 두고 아침에 내가 확인)</span></span></label>
      <label className="switch"><input type="checkbox" checked={form.askOthers} onChange={set('askOthers')} /><span>🙋 안전 목록에 없는 명령은 나에게 물어보기 <span className="muted">(끄면 막고 넘어감 · 자리를 비울 땐 끄기 추천)</span></span></label>
      <label className="switch"><input type="checkbox" checked={form.startNow} onChange={set('startNow')} /><span>🚀 계획 확인 없이 바로 시작</span></label>
      <div className="hint">
        자동으로 허락되는 것: 프로젝트(PR 작업 폴더) 안 파일 만들기·고치기, <code>npm install/test/run …</code>, <code>node 파일.js</code>, <code>pytest</code> 같은 안전한 명령.
        삭제(<code>rm</code>)·다운로드(<code>curl</code>)·배포(<code>publish</code>)·명령 이어붙이기(<code>&amp;&amp; ; |</code>)는 막아요. 도는 동안 PC가 잠들지 않게 해요 (모니터는 꺼져도 괜찮아요).
      </div>
      {err && <div className="sync-error">⚠️ {err}</div>}
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
        <button disabled={busy || form.goal.trim().length < 5 || !form.project} onClick={go}>{busy ? '🧭 계획 세우는 중...' : form.startNow ? '🚀 계획 세우고 바로 시작' : '🧭 계획 세우기'}</button>
      </div>
    </div>
  );
}

function RunView({ run, agents, flash, now, onOpenPR }) {
  const [busy, setBusy] = useState('');
  const [tasks, setTasks] = useState(run.tasks);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { if (!dirty) setTasks(run.tasks); }, [run]);
  const act = async (label, fn) => {
    setBusy(label);
    try { await fn(); } catch (e) { flash?.('⚠️ ' + cleanError(e)); } finally { setBusy(''); }
  };
  const [st, stc] = STATUS[run.status] || [run.status, ''];
  const elapsed = (run.elapsedBefore || 0) + (run.status === 'running' || run.status === 'pausing' ? now - (run.segmentStart || now) : 0);
  const spentPct = Math.min(100, ((run.spentUsd || 0) / run.limits.budgetUsd) * 100);
  const timePct = Math.min(100, (elapsed / (run.limits.hours * 3600000)) * 100);
  const doneN = run.tasks.filter((t) => t.status === 'done').length;
  const editable = run.status === 'planned';
  const move = (i, d) => { const n = [...tasks]; const j = i + d; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j], n[i]]; setTasks(n); setDirty(true); };
  async function startRun() {
    await act('start', async () => {
      if (dirty) { await api.autopilot.edit(run.id, tasks); setDirty(false); }
      await api.autopilot.start(run.id);
    });
  }
  return (
    <div className="card ap-run">
      <div className="spread">
        <h3 style={{ margin: 0 }}>🤖 {run.project}</h3>
        <span className={`pr-chip ap-${stc}`}>{st}</span>
      </div>
      <p className="ap-goal">🎯 {run.goal}</p>
      <div className="ap-bars">
        <Bar label={`💰 $${(run.spentUsd || 0).toFixed(2)} / $${run.limits.budgetUsd}`} pct={spentPct} />
        <Bar label={`⏱️ ${fmtMin(elapsed)} / ${run.limits.hours}시간`} pct={timePct} />
        <Bar label={`🧩 작업 ${doneN} / ${run.tasks.length}`} pct={run.tasks.length ? (doneN / run.tasks.length) * 100 : 0} good />
      </div>
      <div className="small muted">🧭 계획: {run.plannerName} · {run.autoMerge ? '✅ 통과하면 자동 합치기' : '👀 합치기는 내가'} · {run.askOthers ? '🙋 그 밖의 명령은 물어봄' : '🛡️ 그 밖의 명령은 막음'}{run.prN ? <> · <button className="link small" onClick={() => onOpenPR?.(run.project)}>🔀 PR #{run.prN}</button></> : ''}</div>

      <div className="ap-tasks">
        {tasks.map((t, i) => (
          <div key={i} className={`ap-task ${t.status}${run.current === t.i ? ' cur' : ''}`}>
            <span className="ap-ico">{TASK[t.status] || '⬜'}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              {editable ? (
                <input className="ap-title-in" value={t.title} onChange={(e) => { const n = [...tasks]; n[i] = { ...t, title: e.target.value }; setTasks(n); setDirty(true); }} />
              ) : <b>{i + 1}. {t.title}</b>}
              <div className="small muted">
                {editable ? (
                  <select value={t.assigneeId} onChange={(e) => { const n = [...tasks]; n[i] = { ...t, assigneeId: e.target.value }; setTasks(n); setDirty(true); }}>
                    {agents.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.title}</option>)}
                  </select>
                ) : <>{t.dept} {agents.find((a) => a.id === t.assigneeId)?.name || ''}</>}
                {t.done && <> · 완료 조건: {t.done}</>}
                {t.checks && <> · 🧪 {t.checks === 'pass' ? '통과' : '실패'}</>}
              </div>
              {t.result && (t.status === 'done' || t.status === 'failed') && <details className="small"><summary>보고 보기</summary><pre className="pr-out">{t.result}</pre></details>}
            </div>
            {editable && (
              <span className="ap-edit">
                <button className="link small" onClick={() => move(i, -1)}>▲</button>
                <button className="link small" onClick={() => move(i, 1)}>▼</button>
                <button className="link small danger" onClick={() => { setTasks(tasks.filter((_, j) => j !== i)); setDirty(true); }}>✕</button>
              </span>
            )}
          </div>
        ))}
      </div>
      {editable && run.planText && <details className="small"><summary>기획 담당의 원래 계획 보기</summary><pre className="pr-out">{run.planText}</pre></details>}

      {run.status === 'waiting' && (
        <div className="ap-wait">
          <b>⏳ 한도 대기 중</b> · {run.waitUntil > now ? `약 ${Math.max(1, Math.ceil((run.waitUntil - now) / 60000))}분 뒤 (${new Date(run.waitUntil).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}) 자동으로 이어서 해요` : '곧 다시 시도해요'}
          <div className="small muted">Claude·GPT 모두 한도라 기다려요. 끝난 작업은 그대로 두고, 끊어진 작업부터 이어서 해요. 기다리는 시간은 ⏱️ 시간 한도에 안 세요.{run.waitReason ? ` (사유: ${run.waitReason.slice(0, 80)})` : ''}</div>
        </div>
      )}
      <div className="row" style={{ gap: 6, marginTop: 10 }}>
        {run.status === 'waiting' && <button disabled={!!busy} onClick={() => act('try', () => api.autopilot.tryNow(run.id))} title="구독을 올렸거나 GPT를 연결했거나 한도가 풀린 걸 알 때">{busy === 'try' ? '⏳' : '⚡ 지금 바로 시도'}</button>}
        {(run.status === 'planned' || run.status === 'paused') && <button disabled={!!busy || !tasks.length} onClick={startRun}>{busy === 'start' ? '⏳' : run.status === 'planned' ? '🚀 시작' : '▶ 이어하기'}</button>}
        {run.status === 'running' && <button className="ghost" disabled={!!busy} onClick={() => act('pause', () => api.autopilot.pause(run.id))}>⏸ 이 작업 끝나면 멈추기</button>}
        {['running', 'pausing', 'planned', 'paused', 'waiting'].includes(run.status) && <button className="ghost danger" disabled={!!busy} onClick={() => { if (confirm('지금 멈출까요? 하던 작업은 중단되고, 여기까지 한 내용은 PR에 남아요.')) act('stop', () => api.autopilot.stop(run.id)); }}>⏹ 멈추기</button>}
      </div>
      <ul className="pr-log small ap-log">
        {[...(run.log || [])].reverse().slice(0, 12).map((l, i) => <li key={i}><span className="muted">{new Date(l.at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}</span> {l.text}</li>)}
      </ul>
    </div>
  );
}

function PastRun({ run, flash, onOpenPR, canResume }) {
  const [open, setOpen] = useState(false);
  const [lim, setLim] = useState({ budgetUsd: run.limits.budgetUsd, hours: run.limits.hours });
  const [st, stc] = STATUS[run.status] || [run.status, ''];
  const resumable = canResume && ['stopped', 'failed'].includes(run.status) && run.tasks?.some((t) => t.status !== 'done' && t.status !== 'skipped') && !run.merged;
  return (
    <div className="card ap-past">
      <div className="spread" style={{ cursor: 'pointer' }} onClick={() => setOpen(!open)}>
        <span><b>{run.project}</b> · {run.goal.slice(0, 60)}{run.goal.length > 60 ? '…' : ''}</span>
        <span className={`pr-chip ap-${stc}`}>{st}</span>
      </div>
      <div className="small muted">{new Date(run.createdAt).toLocaleString('ko-KR')} · 작업 {run.tasks.filter((t) => t.status === 'done').length}/{run.tasks.length} · ${(run.spentUsd || 0).toFixed(2)}{run.stopReason ? ` · ${run.stopReason}` : ''}</div>
      {open && (
        <>
          <pre className="pr-out">{run.report || ''}</pre>
          <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {run.prN && !run.merged && <button className="ghost small" onClick={() => onOpenPR?.(run.project)}>🔀 PR #{run.prN} 확인</button>}
            {resumable && (
              <>
                <span className="small">💰 $<input type="number" style={{ width: 60 }} value={lim.budgetUsd} onChange={(e) => setLim({ ...lim, budgetUsd: e.target.value })} /> ⏱️ <input type="number" style={{ width: 50 }} value={lim.hours} onChange={(e) => setLim({ ...lim, hours: e.target.value })} />시간</span>
                <button className="small" onClick={async () => { try { await api.autopilot.limits(run.id, { budgetUsd: Number(lim.budgetUsd), hours: Number(lim.hours) }); await api.autopilot.start(run.id); } catch (e) { flash?.('⚠️ ' + cleanError(e)); } }}>▶ 한도 바꿔서 이어하기</button>
              </>
            )}
            <span style={{ flex: 1 }} />
            <button className="link small danger" onClick={() => api.autopilot.remove(run.id).catch((e) => flash?.('⚠️ ' + cleanError(e)))}>기록 지우기</button>
          </div>
        </>
      )}
    </div>
  );
}

function Bar({ label, pct, good }) {
  return (
    <div className="ap-bar">
      <div className="small">{label}</div>
      <div className="ap-track"><div className={`ap-fill${!good && pct > 85 ? ' hot' : ''}${good ? ' good' : ''}`} style={{ width: `${pct}%` }} /></div>
    </div>
  );
}
