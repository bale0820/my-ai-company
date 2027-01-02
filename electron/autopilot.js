// 🤖 자율 모드: 목표만 주면 CEO가 없어도 계속 일한다.
//   1) 🧭 기획 담당이 목표를 작업 카드로 나눈다 (CEO가 확인하고 시작, 또는 바로 시작)
//   2) 카드를 하나씩 담당 직원이 처리 — 목표 전체가 PR 하나(작업 폴더 하나)에 쌓인다
//   3) 카드마다 🧪 자동 검사 → 실패하면 같은 직원에게 고치게 함 (최대 2번) → 그래도 실패면 멈춤
//   4) 다 끝나면 🔁 리뷰 → 지적이 있으면 한 번 고침 → (선택) 검사·리뷰 통과 시 ✅ 자동 합치기
// 안전장치: 💰 예산 · ⏱️ 시간 · 🔢 카드 수 한도, 파일 쓰기만 자동 승인 (명령은 안전한 것만),
//          ⏸ 일시정지 · ⏹ 멈추기, 프로그램이 꺼지면 멈춤 상태로 저장 → ▶ 이어하기
// ⏳ 한도 대기: Claude·GPT 모두 한도면 실패 대신 기다렸다가, 풀리면 끊어진 작업부터 자동으로 이어서 (기다린 시간은 시간 한도에 안 셈)
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const failover = require('../src/failover');

let deps = {}; // { companyDir, company, prs, usage, versions, bus, getSettings, getDepartments }
let runs = [];
let loopPromise = null;
const ctl = { pause: false, stop: false };

const FIX_TRIES = 2;
const WAIT = { defaultMs: 30 * 60000, minMs: 5 * 60000, maxMs: 24 * 3600000, busyRetryMs: 10 * 60000 };
let waitTimer = null;
const LIMITS = { budgetUsd: [0.5, 100], hours: [0.25, 24], maxTasks: [1, 20] };
const clamp = (v, [lo, hi], d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(hi, Math.max(lo, n)) : d; };

// ── 저장 ─────────────────────────────────────────────────────────
const file = () => path.join(deps.companyDir, 'autopilot.json');
function save() {
  const tmp = file() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(runs.slice(-30), null, 2));
  fs.renameSync(tmp, file());
}
function emit(run) {
  save();
  deps.bus?.emit('autopilot-changed', { id: run?.id });
}
function log(run, text) {
  run.log = [...(run.log || []), { at: Date.now(), text }].slice(-120);
  emit(run);
}

function init(d) {
  deps = d;
  try { runs = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { runs = []; }
  // 프로그램이 꺼질 때 돌고 있던 건 "멈춤"으로 (▶ 이어하기 가능)
  let dirty = false;
  for (const r of runs) {
    if (['planning', 'running', 'pausing'].includes(r.status)) {
      // 꺼지기 전까지 쓴 시간·비용을 마지막 기록 시각 기준으로 정산
      if (r.segmentStart) {
        const lastAt = Math.max(r.segmentStart, ...(r.log || []).map((l) => l.at || 0));
        r.elapsedBefore = (r.elapsedBefore || 0) + (lastAt - r.segmentStart);
        try { r.spentBefore = (r.spentBefore || 0) + d.usage.spendSince(r.segmentStart); } catch {}
        r.segmentStart = null;
      }
      for (const t of r.tasks || []) if (t.status === 'doing') t.status = 'todo';
      r.current = null;
      r.status = r.tasks?.length ? 'paused' : 'stopped';
      r.stopReason = '프로그램이 꺼져서 멈췄어요';
      r.log = [...(r.log || []), { at: Date.now(), text: '⏸ 프로그램이 꺼져서 멈춤 — ▶ 이어하기로 계속할 수 있어요' }];
      dirty = true;
    }
  }
  if (dirty) save();
  clearInterval(waitTimer);
  waitTimer = setInterval(checkWaiting, 60000);
  waitTimer.unref?.();
  if (runs.some((r) => r.status === 'waiting')) deps.bus?.emit('autopilot-power', { on: true });
}

const active = () => runs.find((r) => ['planned', 'planning', 'running', 'pausing', 'paused', 'waiting'].includes(r.status)) || null;
function get(id) {
  const r = runs.find((x) => x.id === id);
  if (!r) throw new Error('없는 자율 작업이에요');
  return r;
}
function list() {
  return [...runs].reverse().map((r) => ({ ...r, spentUsd: liveSpent(r) }));
}
function liveSpent(r) {
  const extra = r.status === 'running' || r.status === 'pausing' ? deps.usage.spendSince(r.segmentStart || Date.now()) : 0;
  return (r.spentBefore || 0) + extra;
}
const elapsedMs = (r) => (r.elapsedBefore || 0) + (r.status === 'running' || r.status === 'pausing' ? Date.now() - (r.segmentStart || Date.now()) : 0);

// ── 허락 범위 ────────────────────────────────────────────────────
const SAFE_CMD = [
  /^npm (ci|install|i|test|t)\b/, /^npm run [\w:.-]+$/, /^npx (tsc|vitest|jest|eslint|prettier|vite build)\b/,
  /^node [\w./-]+\.(c|m)?js\b/, /^(python|python3|py) -m (pytest|unittest)\b/, /^pytest\b/,
  /^(ls|dir|pwd|cat|type|head|tail|wc|echo|mkdir|tree)\b/, /^git (status|diff|log|show)\b/,
];
function isSafeCommand(cmd) {
  const c = String(cmd || '').trim();
  if (!c || c.length > 300) return false;
  // 프로젝트 밖 경로(.., 절대 경로, ~) 금지 — 사내 데이터 폴더 등을 읽지 못하게
  if (/(^|[\s'"=])(\.\.|\/|~|[A-Za-z]:[\\/])/.test(c.replace(/^\S+/, ''))) return false;
  if (/[;&|`<>]|\$\(|\brm\b|\bdel\b|\bsudo\b|\bcurl\b|\bwget\b|\bshutdown\b|--force|\bpublish\b/.test(c)) return false;
  return SAFE_CMD.some((re) => re.test(c));
}
function makePolicy(run) {
  return (req) => {
    if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Plan'].includes(req.toolName)) return 'allow';
    if (req.toolName === 'Bash') {
      const cmd = String(req.detail || '').split('\n\n# ')[0];
      if (isSafeCommand(cmd)) return 'allow';
    }
    return run.askOthers ? 'ask' : 'deny';
  };
}

// ── 계획 ─────────────────────────────────────────────────────────
function projectOverview(dir) {
  const out = [];
  const walk = (rel, depth) => {
    if (out.length >= 80 || depth > 3) return;
    let ents = [];
    try { ents = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (deps.versions.skipped(p, dir) || e.name.startsWith('.')) continue;
      if (e.isDirectory()) { out.push(p + '/'); walk(p, depth + 1); } else out.push(p);
      if (out.length >= 80) return;
    }
  };
  walk('', 0);
  return out.length ? out.join('\n') : '(빈 프로젝트)';
}
function plannerOf(id) {
  const depts = deps.getDepartments();
  const lead = (dId) => depts.find((d) => d.id === dId)?.members?.[0]?.id;
  return deps.company.findAgent(id) || deps.company.findAgent(lead('planning')) || deps.company.findAgent(lead('chief')) || deps.company.findAgent(depts[0]?.members?.[0]?.id);
}
// "- [개발팀] 제목 :: 완료 조건" → 카드
function parsePlan(text, depts, max) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*(?:\d+[.)]|[-*•])\s*\[([^\]]+)\]\s*(.+)$/);
    if (!m) continue;
    const d = depts.find((x) => m[1].includes(x.name) || x.name.includes(m[1].trim()));
    if (!d || !d.members?.length) continue;
    const [title, done] = m[2].split(/\s*::\s*/);
    out.push({ departmentId: d.id, dept: `${d.icon} ${d.name}`, assigneeId: d.members[0].id, title: title.trim().slice(0, 120), done: (done || '').trim().slice(0, 300) });
    if (out.length >= max) break;
  }
  return out;
}

async function plan({ project, goal, budgetUsd, hours, maxTasks, autoMerge = false, askOthers = false, plannerId, startNow = false }) {
  if (active()) throw new Error('이미 진행 중인 자율 작업이 있어요. 끝나거나 멈춘 뒤에 새로 시작하세요');
  const g = String(goal || '').trim().slice(0, 4000);
  if (g.length < 5) throw new Error('목표를 조금 더 자세히 적어 주세요');
  const proj = deps.company.findProject(project);
  const planner = plannerOf(plannerId);
  if (!planner) throw new Error('계획을 세울 직원이 없어요');
  const run = {
    id: randomUUID().slice(0, 8), project: proj.name, goal: g, status: 'planning', createdAt: Date.now(),
    limits: { budgetUsd: clamp(budgetUsd, LIMITS.budgetUsd, 5), hours: clamp(hours, LIMITS.hours, 3), maxTasks: Math.round(clamp(maxTasks, LIMITS.maxTasks, 8)) },
    autoMerge: !!autoMerge, askOthers: !!askOthers, plannerId: planner.id, plannerName: planner.name,
    tasks: [], spentBefore: 0, elapsedBefore: 0, log: [],
  };
  runs.push(run);
  log(run, `🧭 ${planner.name}이(가) 계획을 세우는 중`);
  const depts = deps.getDepartments().filter((d) => d.members?.length && !['chief', 'customer'].includes(d.id));
  const t0 = Date.now();
  try {
    const r = await deps.company.ask(planner,
      `[🤖 자율 모드 계획] CEO가 자리를 비운 동안 AI 직원들이 순서대로 처리할 작업 목록을 만들어줘.\n\n` +
      `목표: ${g}\n프로젝트: ${proj.name}\n현재 파일:\n${projectOverview(proj.path)}\n\n` +
      `쓸 수 있는 부서: ${depts.map((d) => `${d.name}(${d.members[0].role || d.members[0].title})`).join(', ')}\n\n` +
      `규칙:\n- 작업은 최대 ${run.limits.maxTasks}개, 실행할 순서대로\n- 한 작업은 한 직원이 30분 안에 끝낼 수 있는 크기\n- 실제로 파일을 만들거나 고치는 작업 위주 (회의·검토만 하는 작업은 빼기)\n- 마지막 작업은 QA팀이 테스트를 만들거나 돌려서 확인 (QA팀이 있으면)\n- 한 줄에 하나씩 정확히 이 형식: "- [부서명] 할 일 :: 완료 조건"\n- 목록 앞에 한 줄로 전체 방향을 적어줘`, 1500);
    run.plannerMeta = r.meta;
    run.planText = r.text.slice(0, 4000);
    run.tasks = parsePlan(r.text, depts, run.limits.maxTasks).map((t, i) => ({ ...t, i, status: 'todo' }));
    if (!run.tasks.length) throw new Error('계획에서 작업을 찾지 못했어요. 목표를 더 구체적으로 적어 보세요');
    run.spentBefore = deps.usage.spendSince(t0);
    run.status = 'planned';
    log(run, `🧭 계획 완료: 작업 ${run.tasks.length}개`);
  } catch (err) {
    run.status = 'failed';
    run.stopReason = '계획 실패: ' + err.message;
    log(run, '⚠️ ' + run.stopReason);
    throw err;
  }
  if (startNow) start(run.id);
  return run;
}

// CEO가 계획을 손봄 (시작 전): 작업 빼기·담당 바꾸기·순서
function editPlan(id, tasks) {
  const run = get(id);
  if (run.status !== 'planned') throw new Error('시작 전에만 고칠 수 있어요');
  const depts = deps.getDepartments();
  run.tasks = (tasks || []).slice(0, run.limits.maxTasks).map((t, i) => {
    const agent = deps.company.findAgent(t.assigneeId);
    if (!agent) throw new Error('없는 직원이 있어요');
    const d = depts.find((x) => x.members?.some((m) => m.id === agent.id));
    return { departmentId: d?.id || null, dept: d ? `${d.icon} ${d.name}` : '', assigneeId: agent.id, title: String(t.title || '').trim().slice(0, 120) || '작업', done: String(t.done || '').slice(0, 300), i, status: 'todo' };
  });
  if (!run.tasks.length) throw new Error('작업이 하나는 있어야 해요');
  emit(run);
  return run;
}

// ── 실행 ─────────────────────────────────────────────────────────
function start(id) {
  const run = get(id);
  if (loopPromise) throw new Error('이미 실행 중이에요');
  if (!['planned', 'paused', 'stopped', 'failed', 'waiting'].includes(run.status) || !run.tasks?.length) throw new Error('시작할 수 없는 상태예요');
  const fromWait = run.status === 'waiting';
  const other = active();
  if (other && other.id !== run.id) throw new Error('다른 자율 작업이 진행 중이에요');
  if (run.prId) {
    try { if (!deps.prs.isOpen(deps.prs.get(run.prId))) throw new Error(); } catch { throw new Error('이 작업의 PR이 이미 합쳐졌거나 닫혀서 이어갈 수 없어요'); }
  }
  for (const t of run.tasks) if (t.status === 'failed' || t.status === 'doing') t.status = 'todo';
  ctl.pause = false;
  ctl.stop = false;
  run.status = 'running';
  run.startedAt = run.startedAt || Date.now();
  run.segmentStart = Date.now();
  run.stopReason = '';
  run.waitUntil = null;
  log(run, fromWait ? '⏳→▶ 한도 대기 끝, 끊어진 작업부터 이어서' : run.resumed ? '▶ 이어서 시작' : '🚀 시작');
  run.resumed = true;
  deps.bus?.emit('autopilot-power', { on: true });
  loopPromise = loop(run)
    .catch((err) => finish(run, 'failed', '⚠️ ' + err.message))
    .finally(() => { loopPromise = null; if (run.status !== 'waiting') deps.bus?.emit('autopilot-power', { on: false }); });
  return run;
}

function overLimit(run) {
  if (liveSpent(run) >= run.limits.budgetUsd) return `💰 예산 $${run.limits.budgetUsd} 도달`;
  if (elapsedMs(run) >= run.limits.hours * 3600000) return `⏱️ 시간 ${run.limits.hours}시간 도달`;
  return null;
}
function closeSegment(run) {
  if (run.segmentStart) {
    run.spentBefore = liveSpent(run);
    run.elapsedBefore = elapsedMs(run);
    run.segmentStart = null;
  }
}
function finish(run, status, reason) {
  closeSegment(run);
  run.status = status;
  run.stopReason = reason || '';
  run.endedAt = Date.now();
  run.report = report(run);
  log(run, status === 'done' ? '🏁 끝났어요' : status === 'paused' ? `⏸ 멈춤: ${reason}` : `⏹ ${reason}`);
  deps.bus?.emit('autopilot-report', { id: run.id, status, title: `🤖 자율 모드 ${status === 'done' ? '완료' : status === 'paused' ? '일시정지' : '멈춤'} · ${run.project}`, text: run.report.split('\n').slice(0, 3).join(' · ') });
}

// ── ⏳ 한도 대기 ──────────────────────────────────────────────────
// 오류 문장에서 한도가 풀리는 시각을 찾는다 (못 찾으면 30분 뒤)
function parseResetAt(text, now = Date.now()) {
  const t = String(text || '');
  let at = null;
  const epoch = /\|(\d{10})(?!\d)/.exec(t) || /reset[^0-9]{0,20}(\d{10})(?!\d)/i.exec(t); // Claude Code: "usage limit reached|1767331200"
  if (epoch) at = Number(epoch[1]) * 1000;
  const rel = /(?:in|after)\s+(\d+(?:\.\d+)?)\s*(second|sec|minute|min|hour|hr)s?/i.exec(t) || /(\d+)\s*(초|분|시간)\s*(?:후|뒤)/.exec(t);
  if (!at && rel) {
    const n = Number(rel[1]);
    const unit = rel[2].toLowerCase();
    const mult = /^(second|sec|초)/.test(unit) ? 1000 : /^(minute|min|분)/.test(unit) ? 60000 : 3600000;
    at = now + n * mult;
  }
  const retry = /retry[-_ ]after["':\s]+(\d+)/i.exec(t);
  if (!at && retry) at = now + Number(retry[1]) * 1000;
  const clock = /resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i.exec(t);
  if (!at && clock) {
    let h = Number(clock[1]) % 12 + (clock[3].toLowerCase() === 'pm' ? 12 : 0);
    const d = new Date(now);
    d.setHours(h, Number(clock[2] || 0), 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    at = d.getTime();
  }
  if (!at || !Number.isFinite(at)) return now + WAIT.defaultMs;
  return Math.min(now + WAIT.maxMs, Math.max(now + WAIT.minMs, at + 60000)); // 풀린 뒤 1분 여유
}
function waitForLimit(run, task, why) {
  closeSegment(run);
  task.status = 'todo';
  task.result = '';
  if (task.boardId) try { deps.company.updateTask(task.boardId, { status: 'todo' }); } catch {}
  run.current = null;
  run.status = 'waiting';
  run.waitUntil = parseResetAt(why);
  run.waitReason = String(why || '').slice(0, 200);
  run.waits = (run.waits || 0) + 1;
  run.stopReason = '';
  const mins = Math.round((run.waitUntil - Date.now()) / 60000);
  log(run, `⏳ 한도에 걸렸어요 (다른 구독으로도 안 됨) → 약 ${mins}분 뒤 「${task.title}」부터 자동으로 이어서 해요`);
  deps.bus?.emit('autopilot-report', { id: run.id, status: 'waiting', title: `⏳ 자율 모드 한도 대기 · ${run.project}`, text: `약 ${mins}분 뒤 자동으로 이어서 해요` });
}
function checkWaiting(now = Date.now()) {
  for (const run of runs) {
    if (run.status !== 'waiting' || !run.waitUntil || run.waitUntil > now || loopPromise) continue;
    try {
      failover.clearLimits(); // 한도 휴식 기록을 지워야 원래 구독부터 다시 시도한다
      start(run.id);
    } catch (err) {
      run.waitUntil = now + WAIT.busyRetryMs;
      log(run, `⏳ 아직 이어갈 수 없어요 (${err.message}) → 10분 뒤 다시`);
    }
  }
}
// ⚡ 기다리지 않고 지금 바로 시도
function tryNow(id) {
  const run = get(id);
  if (run.status !== 'waiting') throw new Error('한도 대기 중인 작업이 아니에요');
  failover.clearLimits();
  log(run, '⚡ CEO가 지금 바로 시도');
  return start(id);
}

// 진행 중 한도를 넘으면 지금 일하는 직원을 멈춘다
function watchdog(run, agentId) {
  return setInterval(() => {
    const over = overLimit(run);
    if (over || ctl.stop) {
      run.abortReason = over || '⏹ CEO가 멈춤';
      try { deps.company.stop(agentId, run.project); } catch {}
    }
  }, 15000);
}

async function runOne(run, agentId, message, taskId) {
  const dog = watchdog(run, agentId);
  try {
    return await deps.company.work(agentId, run.project, message, {
      prId: run.prId || null, direct: !run.prId, policy: makePolicy(run), noAutoPost: true,
      extraSystem: SYSTEM, taskId: taskId || undefined,
    });
  } finally {
    clearInterval(dog);
  }
}

const SYSTEM = `[🤖 자율 모드] CEO는 자리에 없다. 질문하지 말고 합리적으로 판단해서 끝까지 해라.
- 파일 만들기·고치기는 자동으로 허락된다. 명령은 테스트·빌드·설치 같은 안전한 것만 실행된다.
- 막힌 부분은 건너뛰고 보고에 적어라. 다른 작업 카드 범위까지 손대지 마라.
- 끝나면 한 일, 남은 문제를 3~5줄로 보고해라.`;

async function loop(run) {
  const proj = deps.company.findProject(run.project);
  // PR 하나에 목표 전체를 쌓는다 (Unity 등 PR이 안 되는 프로젝트는 본 프로젝트에서 바로 + 🕰️ 저장 지점)
  if (!run.prId && deps.prs.eligible(proj.name)) {
    const first = run.tasks.find((t) => t.status !== 'done') || run.tasks[0];
    const pr = await deps.prs.start(proj.name, { agentId: first.assigneeId, title: `🤖 ${run.goal.replace(/\s+/g, ' ').slice(0, 60)}` });
    run.prId = pr.id;
    run.prN = pr.n;
    log(run, `🔀 PR #${pr.n}에 모든 작업을 모아요 (합치기 전까지 본 프로젝트는 그대로)`);
  } else if (!run.prId) {
    log(run, 'ℹ️ 이 프로젝트는 PR 방식이 안 돼서 본 프로젝트에서 바로 작업해요 (작업마다 🕰️ 저장 지점)');
  }

  for (const task of run.tasks) {
    if (task.status === 'done' || task.status === 'skipped') continue;
    if (ctl.stop) return finish(run, 'stopped', 'CEO가 멈췄어요');
    if (ctl.pause) return finish(run, 'paused', 'CEO가 일시정지했어요');
    const over = overLimit(run);
    if (over) return finish(run, 'stopped', over);

    const agent = deps.company.findAgent(task.assigneeId);
    if (!agent) { task.status = 'skipped'; log(run, `⏭ ${task.title}: 담당 직원이 없어서 건너뜀`); continue; }
    task.status = 'doing';
    task.startedAt = Date.now();
    run.current = task.i;
    if (!task.boardId) {
      try {
        task.boardId = deps.company.createTask({ project: run.project, title: task.title, desc: `🤖 자율 모드: ${run.goal.slice(0, 200)}${task.done ? `\n완료 조건: ${task.done}` : ''}`, assigneeId: agent.id, source: `autopilot:${run.id}` }).id;
      } catch {}
    }
    if (task.boardId) try { deps.company.updateTask(task.boardId, { status: 'doing' }); } catch {}
    log(run, `▶ ${task.i + 1}/${run.tasks.length} ${task.dept} ${agent.name}: ${task.title}`);

    const msg = `[자율 모드 작업 ${task.i + 1}/${run.tasks.length}] ${task.title}\n` +
      (task.done ? `완료 조건: ${task.done}\n` : '') +
      `\n전체 목표: ${run.goal}\n앞선 작업: ${run.tasks.filter((t) => t.i < task.i).map((t) => `${t.title}(${t.status === 'done' ? '완료' : '건너뜀'})`).join(', ') || '없음'}`;
    let r;
    try {
      r = await runOne(run, agent.id, msg, task.boardId);
    } catch (err) {
      if (failover.isLimitError(err) && !run.abortReason && !ctl.stop) return waitForLimit(run, task, err.message);
      task.status = 'failed';
      task.result = '⚠️ ' + err.message;
      return finish(run, 'failed', `${task.title}: ${err.message}`);
    }
    if (run.abortReason || ctl.stop) {
      task.status = 'todo';
      const reason = run.abortReason || 'CEO가 멈췄어요';
      run.abortReason = null;
      if (task.boardId) try { deps.company.updateTask(task.boardId, { status: 'todo' }); } catch {}
      return finish(run, 'stopped', reason);
    }
    task.result = String(r.entry?.content || '').slice(0, 1500);
    if (!r.ok && failover.isLimitError(task.result)) return waitForLimit(run, task, task.result);
    if (!r.ok) {
      task.status = 'failed';
      return finish(run, 'failed', `${task.title}: 직원이 작업을 끝내지 못했어요`);
    }

    // 🧪 카드마다 검사 → 실패하면 고치게 (최대 2번)
    if (run.prId) {
      let checks = await deps.prs.runChecks(run.prId);
      let tries = 0;
      while (checks.checks.state === 'fail' && tries < FIX_TRIES) {
        if (ctl.stop || overLimit(run)) break;
        tries++;
        const fails = checks.checks.items.filter((i) => i.ok === false).map((i) => `■ ${i.name}\n${i.output}`).join('\n\n');
        log(run, `🛠️ 검사 실패 → ${agent.name}에게 고치게 함 (${tries}/${FIX_TRIES})`);
        await runOne(run, agent.id, `[자율 모드] 방금 작업 후 🧪 자동 검사가 실패했어. 원인을 고치고 같은 검사를 직접 돌려서 통과하는지 확인해줘.\n\n${fails.slice(0, 6000)}`, task.boardId).catch(() => null);
        checks = await deps.prs.runChecks(run.prId);
      }
      task.checks = checks.checks.state;
      if (checks.checks.state === 'fail') {
        task.status = 'failed';
        return finish(run, 'failed', `${task.title}: 🧪 검사를 ${FIX_TRIES}번 고쳐도 통과하지 못했어요`);
      }
    }
    task.status = 'done';
    task.finishedAt = Date.now();
    if (task.boardId) try { deps.company.updateTask(task.boardId, { status: 'review', result: task.result.slice(0, 1000), prId: run.prId || undefined }); } catch {}
    log(run, `✅ ${task.title}`);
  }

  // 🔁 마지막 리뷰 → 지적 있으면 한 번 고침 → 자동 합치기(선택)
  run.current = null;
  if (run.prId) {
    const pr = deps.prs.get(run.prId);
    if (!pr.files.length) return finish(run, 'done', '바뀐 파일이 없어요');
    log(run, '🔁 전체 리뷰 요청');
    let rv = await deps.company.reviewPR(run.prId).catch((err) => ({ review: { state: 'error', text: err.message } }));
    if (rv.review?.state === 'changes' && !ctl.stop && !overLimit(run)) {
      log(run, `🛠️ 리뷰 지적 → ${deps.company.findAgent(pr.agentId)?.name || '담당'}이(가) 고침`);
      await runOne(run, pr.agentId, `[자율 모드] 리뷰어의 지적이야. ⚠️ 문제를 모두 고치고 테스트를 다시 돌려줘.\n\n${String(rv.review.text || '').slice(0, 6000)}`).catch(() => null);
      await deps.prs.runChecks(run.prId).catch(() => null);
      rv = await deps.company.reviewPR(run.prId).catch((err) => ({ review: { state: 'error', text: err.message } }));
    }
    const now = deps.prs.get(run.prId);
    run.review = now.review?.state;
    run.checks = now.checks?.state;
    if (run.autoMerge && now.checks?.state === 'pass' && ['pass', 'comment'].includes(now.review?.state)) {
      const m = await deps.prs.merge(run.prId);
      if (m.ok) {
        run.merged = true;
        for (const t of run.tasks) if (t.boardId && t.status === 'done') try { deps.company.updateTask(t.boardId, { status: 'done' }); } catch {}
        log(run, `✅ 자동으로 합쳤어요 (파일 ${m.files}개)`);
        deps.bus?.emit('versions-changed', { projectName: run.project });
      } else log(run, `⚠️ 자동 합치기 실패: ${m.error} — 🔀 PR 탭에서 확인하세요`);
    } else {
      log(run, run.autoMerge ? '👀 검사·리뷰를 다 통과하지 못해서 합치지 않았어요 — 🔀 PR 탭에서 확인' : '👀 PR을 합치지 않고 남겨 뒀어요 — 🔀 PR 탭에서 확인 후 ✅ 합치기');
    }
  }
  return finish(run, 'done', '');
}

function report(run) {
  const done = run.tasks.filter((t) => t.status === 'done').length;
  const mins = Math.round((run.elapsedBefore || 0) / 60000);
  const lines = [
    `${run.status === 'done' ? '🏁 완료' : run.status === 'paused' ? '⏸ 일시정지' : run.status === 'waiting' ? '⏳ 한도 대기' : '⏹ 멈춤'} · 작업 ${done}/${run.tasks.length}개 · ${mins}분 · 예상 비용 $${(run.spentBefore || 0).toFixed(2)}`,
    run.stopReason ? `이유: ${run.stopReason}` : null,
    run.prId ? `🔀 PR #${run.prN}: ${run.merged ? '✅ 본 프로젝트에 합침' : '합치기 전 (🔀 PR 탭에서 확인)'} · 🧪 ${run.checks || '-'} · 🔁 ${run.review || '-'}` : null,
    '',
    ...run.tasks.map((t) => `${{ done: '✅', failed: '❌', skipped: '⏭', doing: '⏳' }[t.status] || '⬜'} ${t.i + 1}. ${t.dept} ${t.title}`),
  ];
  return lines.filter((l) => l !== null).join('\n');
}

// ▶ 이어하기 전에 한도 늘리기
function setLimits(id, { budgetUsd, hours, autoMerge, askOthers } = {}) {
  const run = get(id);
  if (['running', 'pausing', 'planning'].includes(run.status)) throw new Error('진행 중에는 바꿀 수 없어요');
  run.limits.budgetUsd = clamp(budgetUsd, LIMITS.budgetUsd, run.limits.budgetUsd);
  run.limits.hours = clamp(hours, LIMITS.hours, run.limits.hours);
  if (autoMerge !== undefined) run.autoMerge = !!autoMerge;
  if (askOthers !== undefined) run.askOthers = !!askOthers;
  emit(run);
  return run;
}

function pause(id) {
  const run = get(id);
  if (run.status === 'running') {
    ctl.pause = true;
    run.status = 'pausing';
    log(run, '⏸ 지금 작업이 끝나면 멈춰요');
  }
  return run;
}
async function stop(id) {
  const run = get(id);
  if (run.status === 'running' || run.status === 'pausing') {
    ctl.stop = true;
    log(run, '⏹ 멈추는 중 (지금 작업 중단)');
    const t = run.tasks.find((x) => x.status === 'doing');
    if (t) try { deps.company.stop(t.assigneeId, run.project); } catch {}
  } else if (['planned', 'paused', 'waiting'].includes(run.status)) {
    const wasWaiting = run.status === 'waiting';
    run.waitUntil = null;
    finish(run, 'stopped', 'CEO가 멈췄어요');
    if (wasWaiting) deps.bus?.emit('autopilot-power', { on: false });
  }
  return run;
}
function remove(id) {
  const run = get(id);
  if (['running', 'pausing', 'planning'].includes(run.status)) throw new Error('진행 중에는 지울 수 없어요');
  runs = runs.filter((r) => r.id !== id);
  emit(null);
  return true;
}

module.exports = { init, list, get: (id) => ({ ...get(id), spentUsd: liveSpent(get(id)) }), plan, editPlan, setLimits, start, pause, stop, remove, tryNow, isSafeCommand, active: () => active(), _parseResetAt: parseResetAt, _checkWaiting: checkWaiting, WAIT };
