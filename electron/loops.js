// ⏰ 예약·반복 작업 (루프): 한 번 정해 두면 정해진 때마다 직원이 일하고, 결과를 스스로 검사하고, 보고한다.
// 안전장치: 끝(멈춤 조건)이 없는 루프는 만들 수 없다 — 횟수·날짜·[완료] 중 하나는 꼭 있어야 한다.
//          연속 3번 실패하면 자동으로 멈춘다. 결과가 지난번과 같으면 알림을 생략할 수 있다.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let FILE = null;
let loops = [];
let company = null;
let getSettings = () => ({});
let askLLM = null;
let timer = null;
const running = new Set();

const MIN_INTERVAL = 15; // 분: 너무 자주 돌면 비용이 커진다
const DAY = ['일', '월', '화', '수', '목', '금', '토'];

function init({ dir, companyApi, settings, llm }) {
  FILE = path.join(dir, 'loops.json');
  company = companyApi;
  getSettings = settings;
  askLLM = llm;
  try { loops = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { loops = []; }
  // 프로그램이 꺼져 있는 동안 지난 일정은 한 번만 따라잡는다
  for (const l of loops) if (l.enabled && l.nextAt && l.nextAt < Date.now()) l.catchUp = true;
  save();
  clearInterval(timer);
  timer = setInterval(tick, 30 * 1000);
  setTimeout(tick, 5000);
}
function save() {
  if (!FILE) return;
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(loops, null, 2));
  fs.renameSync(FILE + '.tmp', FILE);
  company?.bus.emit('loops-changed');
}
function stopAll() { clearInterval(timer); }

// ── 일정 계산 ──────────────────────────────────────────────────
function atTime(base, hhmm) {
  const [h, m] = String(hhmm || '09:00').split(':').map(Number);
  const d = new Date(base);
  d.setHours(h || 0, m || 0, 0, 0);
  return d;
}
function nextRun(s, from = Date.now()) {
  if (s.type === 'interval') return from + Math.max(MIN_INTERVAL, Number(s.everyMin) || 60) * 60000;
  if (s.type === 'once') {
    const t = new Date(s.at).getTime();
    return t > from ? t : null;
  }
  const days = s.type === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : s.type === 'weekdays' ? [1, 2, 3, 4, 5] : (s.days || []).map(Number);
  if (!days.length) return null;
  for (let i = 0; i < 8; i++) {
    const d = atTime(from + i * 86400000, s.time);
    if (d.getTime() > from && days.includes(d.getDay())) return d.getTime();
  }
  return null;
}
function describe(s) {
  if (s.type === 'interval') return `${s.everyMin}분마다`;
  if (s.type === 'once') return `한 번 · ${new Date(s.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
  if (s.type === 'daily') return `매일 ${s.time}`;
  if (s.type === 'weekdays') return `평일 ${s.time}`;
  return `매주 ${(s.days || []).map((d) => DAY[d]).join('·')} ${s.time}`;
}

// ── 검증 ──────────────────────────────────────────────────────
function validate(spec) {
  const s = spec.schedule || {};
  if (!['interval', 'once', 'daily', 'weekdays', 'weekly'].includes(s.type)) throw new Error('반복 방식을 골라 주세요');
  if (s.type === 'interval' && !(Number(s.everyMin) >= MIN_INTERVAL)) throw new Error(`반복 간격은 ${MIN_INTERVAL}분 이상이어야 해요 (비용 보호)`);
  if (['daily', 'weekdays', 'weekly'].includes(s.type) && !/^\d{1,2}:\d{2}$/.test(s.time || '')) throw new Error('시간을 HH:MM 형식으로 넣어 주세요');
  if (s.type === 'weekly' && !(s.days || []).length) throw new Error('요일을 하나 이상 골라 주세요');
  if (s.type === 'once' && !(new Date(s.at).getTime() > Date.now() - 60000)) throw new Error('실행할 날짜·시간을 미래로 넣어 주세요');
  if (!String(spec.prompt || '').trim()) throw new Error('할 일을 적어 주세요');
  if (!company.listAgents().some((a) => a.id === spec.agentId)) throw new Error('담당 직원을 골라 주세요');
  if (spec.projectName && !company.listProjects().some((p) => p.name === spec.projectName)) throw new Error('없는 프로젝트예요');
  const ag = company.listAgents().find((a) => a.id === spec.agentId);
  if (spec.projectName && String(ag?.model || '').startsWith('local:')) throw new Error('🏠 사내 AI 직원은 프로젝트 파일 작업을 못 해요. 프로젝트 없이(대화로) 하거나 Claude·GPT 직원을 고르세요.');
  const st = spec.stop || {};
  // 끝이 없는 루프는 계속 비용이 나간다 → 한 번짜리가 아니면 멈춤 조건이 꼭 하나는 있어야 한다
  if (s.type !== 'once' && !(Number(st.maxRuns) > 0) && !st.until && !st.onDone) throw new Error('멈춤 조건을 하나 이상 정해 주세요 (최대 횟수 / 날짜 / [완료]라고 하면 멈춤)');
}

function clean(spec, old = {}) {
  const s = spec.schedule || {};
  return {
    ...old,
    name: String(spec.name || spec.prompt || '').trim().slice(0, 40),
    agentId: spec.agentId,
    projectName: spec.projectName || '',
    prompt: String(spec.prompt).trim().slice(0, 2000),
    schedule: { type: s.type, time: s.time || '09:00', days: (s.days || []).map(Number), everyMin: Number(s.everyMin) || 60, at: s.at || null },
    check: String(spec.check || '').trim().slice(0, 500),
    stop: { maxRuns: Number(spec.stop?.maxRuns) || 0, until: spec.stop?.until || '', onDone: !!spec.stop?.onDone },
    quietIfSame: spec.quietIfSame !== false,
  };
}

// ── CRUD ─────────────────────────────────────────────────────
function list() {
  const agents = company.listAgents();
  return loops.map((l) => ({ ...l, when: describe(l.schedule), agentName: agents.find((a) => a.id === l.agentId)?.name || '(퇴사한 직원)', running: running.has(l.id) }));
}
function create(spec) {
  validate(spec);
  const l = { id: crypto.randomBytes(5).toString('hex'), ...clean(spec), enabled: true, runs: [], runCount: 0, fails: 0, createdAt: Date.now() };
  l.nextAt = nextRun(l.schedule);
  loops.push(l);
  save();
  return l;
}
function update(id, patch) {
  const l = loops.find((x) => x.id === id);
  if (!l) throw new Error('없는 예약이에요');
  if ('enabled' in patch && Object.keys(patch).length === 1) {
    l.enabled = !!patch.enabled;
    if (l.enabled) { l.nextAt = nextRun(l.schedule); l.stoppedReason = ''; l.fails = 0; }
  } else {
    const spec = { ...l, ...patch };
    validate(spec);
    Object.assign(l, clean(spec, l));
    l.nextAt = l.enabled ? nextRun(l.schedule) : null;
  }
  save();
  return l;
}
function remove(id) {
  loops = loops.filter((l) => l.id !== id);
  save();
  return true;
}

// ── 실행 ─────────────────────────────────────────────────────
async function judge(criteria, result, agent) {
  // 검사는 무료인 사내 AI가 먼저, 없으면 그 직원의 모델로
  const useLocal = !!process.env.MYCO_LOCAL_MODEL;
  const r = await askLLM({
    provider: useLocal ? 'local' : agent.provider,
    model: useLocal ? 'local:auto' : agent.model,
    system: '너는 결과 검사관이다. 결과가 기준을 만족하는지 판단한다. 첫 줄에 "통과" 또는 "실패" 한 단어, 둘째 줄에 이유 한 문장. /no_think',
    messages: [{ role: 'user', content: `[기준]\n${criteria}\n\n[결과]\n${String(result).slice(0, 6000)}` }],
    maxTokens: 200,
  });
  const text = String(r.text || '').trim();
  return { pass: /^\s*통과/.test(text) || (!/실패/.test(text.split('\n')[0]) && /통과/.test(text)), reason: text.split('\n').slice(1).join(' ').trim() || text.slice(0, 120), by: useLocal ? '사내 AI' : agent.name };
}

function finish(l, reason) {
  l.enabled = false;
  l.nextAt = null;
  l.stoppedReason = reason;
}

async function run(l, { manual = false } = {}) {
  if (running.has(l.id)) return null;
  running.add(l.id);
  save();
  const agent = company.listAgents().find((a) => a.id === l.agentId);
  const n = (l.runCount || 0) + 1;
  const rec = { at: Date.now(), n, manual };
  try {
    if (!agent) throw new Error('담당 직원이 없어요 (퇴사)');
    const doneHint = l.stop.onDone ? '\n목표를 모두 이뤘으면 답의 마지막 줄에 정확히 "[완료]"라고 쓴다. 아직이면 쓰지 않는다.' : '';
    const prompt = `⏰ [예약 작업: ${l.name}] ${n}번째 실행\n${l.prompt}${doneHint}`;
    let text;
    if (l.projectName) {
      const r = await company.work(agent.id, l.projectName, prompt);
      text = r?.entry?.content || '';
      if (r && r.ok === false) throw new Error(String(text || '작업 실패').replace(/^⚠️\s*/, ''));
    } else {
      const e = await company.chat(agent.id, prompt);
      text = e?.content || '';
    }
    if (/^⚠️/.test(text)) throw new Error(text.replace(/^⚠️\s*/, ''));
    rec.summary = text.replace(/\s+/g, ' ').slice(0, 300);
    rec.done = l.stop.onDone && /\[완료\]\s*$/.test(text.trim());
    if (l.check) rec.check = await judge(l.check, text, agent).catch((e) => ({ pass: false, reason: '검사 실패: ' + e.message }));
    rec.ok = !rec.check || rec.check.pass;
  } catch (err) {
    rec.ok = false;
    rec.error = err.message.slice(0, 300);
  } finally {
    running.delete(l.id);
  }
  l.runCount = n;
  l.fails = rec.ok ? 0 : (l.fails || 0) + 1;
  // 같은 결과면 알림 생략 (시끄럽지 않게)
  const last = l.runs[l.runs.length - 1];
  rec.quiet = l.quietIfSame && rec.ok && last?.ok && last.summary === rec.summary;
  l.runs.push(rec);
  if (l.runs.length > 30) l.runs = l.runs.slice(-30);
  // 멈춤 조건
  if (rec.done) finish(l, '🎯 목표 달성 ([완료])');
  else if (l.stop.maxRuns && n >= l.stop.maxRuns) finish(l, `🔢 ${l.stop.maxRuns}회 실행 완료`);
  else if (l.stop.until && Date.now() > new Date(l.stop.until + 'T23:59:59').getTime()) finish(l, `📅 ${l.stop.until}까지 실행 완료`);
  else if (l.fails >= 3) finish(l, '⚠️ 연속 3번 실패해서 멈췄어요');
  else if (l.schedule.type === 'once') finish(l, '✅ 한 번 실행 완료');
  else if (l.enabled) l.nextAt = nextRun(l.schedule);
  save();
  if (!rec.quiet) company.bus.emit('loop-report', { id: l.id, name: l.name, ok: rec.ok, summary: rec.error || rec.summary, check: rec.check || null, stopped: l.stoppedReason && !l.enabled ? l.stoppedReason : '' });
  return rec;
}

async function tick() {
  const now = Date.now();
  for (const l of loops) {
    if (!l.enabled || running.has(l.id)) continue;
    if (l.catchUp || (l.nextAt && l.nextAt <= now)) {
      l.catchUp = false;
      run(l).catch(() => {});
    }
  }
}

function runNow(id) {
  const l = loops.find((x) => x.id === id);
  if (!l) throw new Error('없는 예약이에요');
  if (running.has(id)) throw new Error('이미 실행 중이에요');
  run(l, { manual: true }).catch(() => {});
  return true;
}

module.exports = { init, list, create, update, remove, runNow, stopAll, _nextRun: nextRun, _describe: describe, _tick: tick };
