// 회사 핵심 로직 (Electron 없이도 동작): 화면(IPC)과 폰 리모컨(HTTP)이 함께 쓴다.
// 상태 변화는 bus(EventEmitter)로 알리고, main.js가 화면과 폰에 전달한다.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { randomUUID } = require('crypto');
const { agents, findAgent, publicInfo, setDepartments, getDepartments } = require('../src/agents');
const { DEFAULT_DEPARTMENTS } = require('../src/departments');
const { askLLM, resolveProvider, trimHistory } = require('../src/llm');
const { allModels, isKnownModel, modelLabel } = require('../src/pricing');
const knowledge = require('./knowledge');
const { classify } = require('../src/router');
const versions = require('./versions');
const codemap = require('./codemap');
const usage = require('./usage');
const { runInProject } = require('./work');
const failover = require('../src/failover');
const prs = require('./pr');
const datastore = require('./datastore');

const bus = new EventEmitter();
let DIR = null; // 문서/MyAICompany
let PROJECTS_DIR = null;
let getSettings = () => ({});

// ── 파일 저장 도우미 ─────────────────────────────────────────────
function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file); // 쓰다가 꺼져도 파일이 깨지지 않게: 임시 파일에 쓰고 바꿔치기
}
const timers = new Map();
function saveLater(name, fn, ms = 300) {
  clearTimeout(timers.get(name));
  timers.set(name, setTimeout(() => { timers.delete(name); fn(); }, ms));
}
function flushAll() {
  for (const [name, t] of timers) { clearTimeout(t); timers.delete(name); }
  for (const key of dirtyHistory) saveHistoryNow(key);
  saveSessions(); saveTasks(); saveMeetings();
}

// ── 초기화 ───────────────────────────────────────────────────────
function init({ companyDir, settingsGetter }) {
  DIR = companyDir;
  PROJECTS_DIR = path.join(DIR, 'projects');
  fs.mkdirSync(PROJECTS_DIR, { recursive: true });
  if (settingsGetter) getSettings = settingsGetter;
  loadDepartments();
  usage.init(DIR);
  versions.init(DIR);
  codemap.init(DIR);
  sessions = readJson(path.join(DIR, 'sessions.json'), {});
  tasks = readJson(path.join(DIR, 'tasks.json'), []);
  meetings = readJson(path.join(DIR, 'meetings.json'), []);
  // 프로그램이 꺼질 때 진행 중이던 작업은 "할 일"로 되돌린다
  for (const t of tasks) if (t.status === 'doing') t.status = 'todo';
}

// ── 부서 · 직원 ──────────────────────────────────────────────────
const departmentsFile = () => path.join(DIR, 'departments.json');
function loadDepartments() {
  const list = readJson(departmentsFile(), null);
  if (!list) {
    setDepartments(JSON.parse(JSON.stringify(DEFAULT_DEPARTMENTS)));
    return saveDepartments();
  }
  // 예전 버전 파일 업그레이드: 모델이 비어 있는 직원은 기본 모델로 채운다
  const defaults = new Map(DEFAULT_DEPARTMENTS.flatMap((d) => d.members.map((m) => [m.id, m.model])));
  let changed = false;
  // 예전 버전 파일 업그레이드: 새로 생긴 부서(비서실 등)를 추가한다
  for (const def of DEFAULT_DEPARTMENTS) {
    if (!list.some((d) => d.id === def.id) && def.id === 'office') {
      list.unshift(JSON.parse(JSON.stringify(def)));
      changed = true;
    }
    if (!list.some((d) => d.id === def.id) && ['lab', 'game', 'customer'].includes(def.id)) {
      list.push(JSON.parse(JSON.stringify(def)));
      changed = true;
    }
  }
  // v0.44: ⚖️ 법무팀 추가 (한 번만 — 지운 사람은 다시 안 넣음)
  const migLegal = path.join(DIR, '.mig-legal');
  if (!fs.existsSync(migLegal)) {
    const def = DEFAULT_DEPARTMENTS.find((d) => d.id === 'legal');
    if (def && !list.some((d) => d.id === 'legal')) {
      const at = list.findIndex((d) => d.id === 'customer');
      list.splice(at >= 0 ? at + 1 : list.length, 0, JSON.parse(JSON.stringify(def)));
      changed = true;
    }
    try { fs.writeFileSync(migLegal, '1'); } catch {}
  }
  // v0.34: 개발팀에 💻 사내 AI 개발자 추가 (한 번만 — 지운 사람은 다시 안 넣음)
  const migDev = path.join(DIR, '.mig-devlocal');
  if (!fs.existsSync(migDev)) {
    const dev = list.find((d) => d.id === 'dev');
    const def = DEFAULT_DEPARTMENTS.find((d) => d.id === 'dev')?.members.find((m) => m.id === 'devlocal');
    if (dev && def && !list.some((d) => (d.members || []).some((m) => m.id === 'devlocal'))) { dev.members.push({ ...def }); changed = true; }
    try { fs.writeFileSync(migDev, '1'); } catch {}
  }
  for (const d of list) for (const m of d.members || []) {
    if (!m.model && defaults.get(m.id)) { m.model = defaults.get(m.id); changed = true; }
  }
  setDepartments(list);
  if (changed) saveDepartments();
}
function saveDepartments() {
  writeJson(departmentsFile(), getDepartments());
}
function refreshAgents() {
  setDepartments(getDepartments()); // 직원 프롬프트 다시 만들기
  saveDepartments();
  bus.emit('agents-changed');
}

function listAgents() {
  return agents.map((a) => ({
    ...publicInfo(a),
    modelLabel: modelLabel(a.model),
    activeProvider: resolveProvider(a.provider),
    instructions: findMember(a.id)?.member.instructions || '',
  }));
}
function listDepartments() {
  return getDepartments().map(({ id, name, icon, mission, glossary, members }) => ({
    id, name, icon, mission, glossary, memberIds: (members || []).map((m) => m.id),
  }));
}
function findMember(agentId) {
  for (const d of getDepartments()) {
    const member = (d.members || []).find((m) => m.id === agentId);
    if (member) return { dept: d, member };
  }
  return null;
}
function findDept(id) {
  const d = getDepartments().find((x) => x.id === id);
  if (!d) throw new Error('없는 부서예요');
  return d;
}

function addTerm(departmentId, term, meaning) {
  const dept = findDept(departmentId);
  const t = String(term || '').trim();
  const m = String(meaning || '').trim();
  if (!t || !m) throw new Error('용어와 뜻을 모두 입력하세요');
  const existing = dept.glossary.find((g) => g.term === t);
  if (existing) existing.meaning = m;
  else dept.glossary.push({ term: t, meaning: m });
  refreshAgents();
  return dept.glossary;
}
function removeTerm(departmentId, term) {
  const dept = findDept(departmentId);
  dept.glossary = dept.glossary.filter((g) => g.term !== term);
  refreshAgents();
  return dept.glossary;
}

function setModel(agentId, model) {
  if (model && !isKnownModel(model)) throw new Error('알 수 없는 모델이에요');
  const found = findMember(agentId);
  if (!found) throw new Error('없는 직원입니다');
  if (model) found.member.model = model;
  else delete found.member.model;
  refreshAgents();
  return true;
}

// 직원 채용
function hire({ departmentId, name, title, role, model, instructions }) {
  const dept = findDept(departmentId);
  const n = String(name || '').trim().slice(0, 20);
  if (!n) throw new Error('이름을 입력하세요');
  if (agents.some((a) => a.name === n)) throw new Error('같은 이름의 직원이 있어요');
  if (model && !isKnownModel(model)) throw new Error('알 수 없는 모델이에요');
  const member = {
    id: `${dept.id}-${Date.now().toString(36)}`,
    name: n,
    title: String(title || `${dept.name} 사원`).trim().slice(0, 30),
    role: String(role || dept.mission).trim().slice(0, 200),
    model: model || 'claude-haiku-5-5',
  };
  if (String(instructions || '').trim()) member.instructions = String(instructions).trim().slice(0, 2000);
  dept.members = [...(dept.members || []), member];
  refreshAgents();
  return member;
}

// 직원 정보 수정 (직함, 역할, 업무 지시)
function updateMember(agentId, patch) {
  const found = findMember(agentId);
  if (!found) throw new Error('없는 직원입니다');
  const m = found.member;
  if (patch.title !== undefined) m.title = String(patch.title).trim().slice(0, 30) || m.title;
  if (patch.role !== undefined) m.role = String(patch.role).trim().slice(0, 200) || m.role;
  if (patch.instructions !== undefined) {
    const v = String(patch.instructions).trim().slice(0, 2000);
    if (v) m.instructions = v;
    else delete m.instructions;
  }
  refreshAgents();
  return true;
}

// 퇴사: 작업 중이면 막는다. 부서에 최소 1명은 남긴다
function fire(agentId) {
  const found = findMember(agentId);
  if (!found) throw new Error('없는 직원입니다');
  if ((found.dept.members || []).length <= 1) throw new Error('부서에 최소 1명(팀장)은 있어야 해요');
  if ([...running.keys()].some((k) => k.startsWith(agentId + '::'))) throw new Error('작업 중인 직원은 퇴사시킬 수 없어요');
  found.dept.members = found.dept.members.filter((m) => m.id !== agentId);
  for (const t of tasks) if (t.assigneeId === agentId) t.assigneeId = null;
  saveTasks();
  refreshAgents();
  return true;
}

// ── 프로젝트 ─────────────────────────────────────────────────────
function listProjects() {
  return fs
    .readdirSync(PROJECTS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const full = path.join(PROJECTS_DIR, d.name);
      return { name: d.name, path: full, createdAt: fs.statSync(full).birthtimeMs };
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}
function createProject(rawName) {
  // 폴더 이름으로 쓸 수 없는 문자 제거 (보안: ../ 같은 경로 조작 방지)
  const name = String(rawName || '').trim().replace(/[\\/:*?"<>|.]+/g, '-').slice(0, 50);
  if (!name) throw new Error('프로젝트 이름을 입력하세요');
  const dir = path.join(PROJECTS_DIR, name);
  if (fs.existsSync(dir)) throw new Error('같은 이름의 프로젝트가 있어요');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'README.md'), `# ${name}\n\nmy-ai-company에서 만든 프로젝트\n`);
  // 직원이 거대한 폴더를 읽지 않도록 기본 .gitignore (토큰 절약 + Git 정리)
  fs.writeFileSync(path.join(dir, '.gitignore'), ['node_modules/', 'dist/', 'build/', '.env', 'coverage/', '__pycache__/', '.venv/', ''].join('\n'));
  bus.emit('projects-changed');
  return { name, path: dir };
}
function findProject(name) {
  const dir = path.join(PROJECTS_DIR, String(name || ''));
  if (!name || path.dirname(dir) !== PROJECTS_DIR || !fs.existsSync(dir)) {
    const branch = prs.byBranchName(name); // "쇼핑몰#PR3" → 🔀 PR 작업 폴더
    if (branch) return branch;
    throw new Error('없는 프로젝트예요');
  }
  return { name, path: dir };
}

// ── 대화 기록 (직원 + 프로젝트 단위, 파일로 저장) ───────────────────
const histKey = (agentId, projectName) => `${agentId}::${projectName || ''}`;
const historyCache = new Map();
const dirtyHistory = new Set();
const historyFile = (key) => path.join(DIR, 'history', encodeURIComponent(key) + '.json');
function getLog(key) {
  if (!historyCache.has(key)) historyCache.set(key, readJson(historyFile(key), []));
  return historyCache.get(key);
}
function saveHistoryNow(key) {
  dirtyHistory.delete(key);
  const log = getLog(key);
  if (log.length > 500) log.splice(0, log.length - 500); // 너무 길면 오래된 것부터 정리
  writeJson(historyFile(key), log);
}
function pushLog(key, entry, { agentId, projectName, emit = true } = {}) {
  const e = { t: Date.now(), ...entry };
  getLog(key).push(e);
  dirtyHistory.add(key);
  saveLater('h:' + key, () => saveHistoryNow(key));
  if (emit) bus.emit('agent-event', { agentId, projectName: projectName || '', entry: e });
  return e;
}
function getHistory(agentId, projectName) {
  return getLog(histKey(agentId, projectName));
}
function clearHistory(agentId, projectName) {
  const key = histKey(agentId, projectName);
  historyCache.set(key, []);
  delete sessions[key];
  saveSessions();
  saveHistoryNow(key);
  return true;
}

// 같은 프로젝트에서 이전 작업을 이어가기 위한 Claude 세션 ID
let sessions = {};
const saveSessions = () => DIR && writeJson(path.join(DIR, 'sessions.json'), sessions);

// ── 인건비 ───────────────────────────────────────────────────────
function metaLine(provider, model, u, entry) {
  if (provider === 'local') return `🏠 사내 AI · ${modelLabel(model).replace(/^🏠 /, '')} · 입력 ${u.input || 0} / 출력 ${u.output || 0} · 무료`;
  const parts = [`${provider} · ${modelLabel(model)}`, `입력 ${(u.input || 0) + (u.cacheWrite || 0)} / 출력 ${u.output || 0}`];
  if (u.cacheRead) parts.push(`💾 캐시 ${u.cacheRead}`);
  if (entry && usage.isApi(provider)) parts.push(`$${entry.costUsd.toFixed(4)}`);
  if (entry && !usage.isApi(provider)) parts.push(`구독 (API였다면 $${entry.costUsd.toFixed(4)})`);
  return parts.join(' · ');
}
function checkBudget(agent) {
  const provider = resolveProvider(agent.provider);
  const budget = Number(getSettings().monthlyBudgetUsd) || 0;
  if (!usage.isApi(provider) || budget <= 0) return;
  const spent = usage.monthApiSpend();
  if (spent >= budget) {
    throw new Error(`이번 달 API 예산 $${budget}을 다 썼어요 (사용 $${spent.toFixed(2)}). 💰 인건비에서 예산을 늘리거나 Claude 계정 방식으로 바꾸세요.`);
  }
}
function usageSummary() {
  return {
    ...usage.summary(),
    budgetUsd: Number(getSettings().monthlyBudgetUsd) || 0,
    agents: agents.map((a) => ({ id: a.id, name: a.name, model: a.model })),
  };
}
// 한 번 묻고 답 받기 (회의 등에서 사용, 기록과 인건비 처리 포함)
async function ask(agent, prompt, maxTokens = 800) {
  checkBudget(agent);
  const r = await askLLM({ provider: agent.provider, model: agent.model, system: agent.system, messages: [{ role: 'user', content: prompt }], maxTokens });
  const rec = usage.record({ agentId: agent.id, model: r.model, provider: r.provider, usage: r.usage });
  return { text: r.text, meta: metaLine(r.provider, r.model, r.usage, rec) };
}


// ── 🔁 한도 자동 전환 ────────────────────────────────────────────
// fn(target) 을 원래 모델로 실행하고, 한도/과부하 오류면 다른 회사 모델(대화는 사내 AI까지)로 다시 실행한다.
// onSwitch(target, reason) 로 화면에 알린다. 한도에 걸린 회사는 잠시 건너뛴다.
async function withFailover(agent, fn, { forWork = false, onSwitch = () => {}, signal } = {}) {
  const s = getSettings();
  const mode = s.failover || 'auto';
  const vendor = failover.vendorOf(agent.provider);
  const opts = { forWork, mode, isConnected: (p) => resolveProvider(p) !== 'mock', hasLocal: !!process.env.MYCO_LOCAL_MODEL };
  const original = { provider: agent.provider, model: agent.model };
  let queue = [original];
  if (mode !== 'off' && failover.isLimited(vendor)) {
    const fbs = failover.fallbacks(agent, opts);
    if (fbs.length) queue = [...fbs, original]; // 쉬는 중인 회사는 맨 뒤로
  }
  let firstErr = null;
  for (let i = 0; i < queue.length; i++) {
    const target = queue[i];
    if (i > 0 || target !== original) onSwitch(target, i === 0 ? 'cooldown' : 'limit', firstErr);
    try {
      return { result: await fn(target), target, switched: target !== original };
    } catch (err) {
      if (signal?.aborted || mode === 'off' || !failover.isLimitError(err)) throw err;
      failover.markLimited(failover.vendorOf(target.provider));
      if (!firstErr) firstErr = err;
      if (i === queue.length - 1) {
        // 원래 모델에서 처음 걸렸으면 대체 모델을 뒤에 붙인다
        const more = failover.fallbacks(agent, opts).filter((f) => !queue.some((q) => q.model === f.model));
        if (more.length) { queue.push(...more); continue; }
        const e = new Error(firstErr.message + (queue.length > 1 ? ' (대체 모델도 한도/오류로 실패했어요)' : ` — 🔁 한도 자동 전환을 하려면 ${failover.VENDOR_LABEL[vendor === 'claude' ? 'openai' : 'claude']}도 연결해 두세요`));
        throw e;
      }
    }
  }
}
function switchText(agent, target, reason, err) {
  const from = failover.VENDOR_LABEL[failover.vendorOf(agent.provider)] || agent.provider;
  const to = target.provider === 'local' ? '🏠 사내 AI' : modelLabel(target.model);
  if (reason === 'cooldown') return `🔁 ${from} 한도 휴식 중 (약 ${failover.minutesLeft(failover.vendorOf(agent.provider))}분 남음) → ${to}로 대신 처리`;
  return `🔁 ${from} 한도/과부하 감지${err ? ` (${String(err.message).slice(0, 60)})` : ''} → ${to}로 자동 전환`;
}

// ── 작업 중 상태 ─────────────────────────────────────────────────
const running = new Map(); // histKey -> AbortController
function busyKeys() {
  return [...running.keys()];
}
function setRunning(key, ctrl) {
  if (ctrl) running.set(key, ctrl);
  else running.delete(key);
  bus.emit('busy-changed', busyKeys());
}

// ── 결재 ─────────────────────────────────────────────────────────
const pendingApprovals = new Map(); // id -> { resolve, request }
function requestApproval(request) {
  const id = randomUUID();
  const full = { id, createdAt: Date.now(), ...request };
  return new Promise((resolve) => {
    pendingApprovals.set(id, { resolve, request: full });
    bus.emit('approval-request', full);
  });
}
function respondApproval(id, approved, reason, from = 'pc') {
  const p = pendingApprovals.get(id);
  if (!p) return false;
  pendingApprovals.delete(id);
  p.resolve({ approved: !!approved, reason: reason || '' });
  const { agentId, projectName, key } = p.request;
  pushLog(key, { role: 'activity', content: `${approved ? '✅ CEO 승인' : `❌ CEO 반려${reason ? `: ${reason}` : ''}`}${from === 'phone' ? ' (📱)' : ''}` }, { agentId, projectName });
  bus.emit('approval-resolved', { id });
  return true;
}
function listApprovals() {
  return [...pendingApprovals.values()].map((p) => p.request);
}

function stop(agentId, projectName) {
  const key = histKey(agentId, projectName);
  for (const [id, p] of pendingApprovals) {
    if (p.request.key === key) {
      pendingApprovals.delete(id);
      p.resolve({ approved: false, reason: '작업 중지' });
      bus.emit('approval-resolved', { id });
    }
  }
  running.get(key)?.abort();
  return true;
}

// ── 비서실장용 회사 현황 ─────────────────────────────────────────
const CONNECTION_LABEL = {
  local: '🏠 사내 AI(내 PC 내장 엔진) — 무료',
  'claude-account': 'Claude 구독(계정 로그인) — 구독 사용량에서 차감, 추가 요금 없음',
  claude: 'Claude API 키 — 종량제(쓴 만큼 과금)',
  'openai-account': 'ChatGPT 구독(계정 로그인) — 구독 사용량에서 차감',
  openai: 'OpenAI API 키 — 종량제(쓴 만큼 과금)',
  mock: '연결 안 됨(mock) — 가짜 답변, 비용 0원',
};
const AUTH_MODE = { auto: '자동', subscription: '구독(계정)만', apikey: 'API 키만' };

function isChief(agent) {
  return !!findMember(agent.id)?.member.chief;
}

// 지금 이 순간의 회사 상태를 글로 정리 (API 키 값 같은 비밀은 절대 넣지 않는다)
function companySnapshot() {
  const s = getSettings();
  const u = usage.summary();
  const lines = [];
  lines.push(`[연결 상태]`);
  lines.push(`- Claude: 연결 방식 설정 "${AUTH_MODE[s.claudeAuth] || s.claudeAuth}", 계정 로그인 ${process.env.MYCO_CLAUDE_LOGGED_IN === '1' ? '됨' : '안 됨'}, API 키 ${process.env.ANTHROPIC_API_KEY ? '있음' : '없음'}`);
  lines.push(`- GPT: 연결 방식 설정 "${AUTH_MODE[s.openaiAuth] || s.openaiAuth}", GPT 엔진 ${process.env.MYCO_CODEX_EXE ? '설치됨' : '미설치'}, ChatGPT 로그인 ${process.env.MYCO_OPENAI_LOGGED_IN === '1' ? '됨' : '안 됨'}, API 키 ${process.env.OPENAI_API_KEY ? '있음' : '없음'}`);
  const kb = knowledge.list();
  lines.push(`- 🏠 사내 AI(엔진 ${s.localEngine || 'builtin'}): 기본 모델 ${process.env.MYCO_LOCAL_MODEL || '없음'}, 📚 지식 창고 메모 ${kb.count}개 (모든 직원에게 사용: ${s.knowledgeForAll ? '켜짐' : '꺼짐, 사내 AI 직원만'})`);
  lines.push(`\n[직원 ${agents.length}명 · 실제 연결]`);
  for (const d of getDepartments()) {
    for (const m of d.members || []) {
      const a = findAgent(m.id);
      if (!a) continue;
      const prov = resolveProvider(a.provider);
      lines.push(`- ${d.name} ${a.name}(${a.title}) · 모델 ${modelLabel(a.model)} · ${CONNECTION_LABEL[prov] || prov}`);
    }
  }
  const projects = listProjects();
  lines.push(`\n[프로젝트 ${projects.length}개]`);
  for (const p of projects.slice(0, 10)) {
    const ts = tasks.filter((t) => t.project === p.name);
    const c = (st) => ts.filter((t) => t.status === st).length;
    lines.push(`- ${p.name}: 작업 할 일 ${c('todo')} / 진행 ${c('doing')} / 검토 ${c('review')} / 완료 ${c('done')}`);
  }
  const busy = busyKeys().map((k) => findAgent(k.split('::')[0])?.name).filter(Boolean);
  lines.push(`\n[지금] 결재 대기 ${pendingApprovals.size}건, 작업 중: ${busy.length ? [...new Set(busy)].join(', ') : '없음'}`);
  const recent = [...meetings].reverse().slice(0, 3);
  if (recent.length) {
    lines.push(`\n[최근 회의]`);
    for (const m of recent) lines.push(`- ${new Date(m.createdAt).toLocaleDateString('ko-KR')} "${m.topic.slice(0, 50)}" (할 일 ${m.actions?.length || 0}개)`);
  }
  lines.push(`\n[이번 달 인건비 ${u.month}]`);
  lines.push(`- API 종량제 실제 청구: $${u.apiCostUsd.toFixed(2)} (오늘 $${u.todayApiCostUsd.toFixed(2)}), 월 예산 ${Number(s.monthlyBudgetUsd) ? '$' + s.monthlyBudgetUsd : '없음'}`);
  lines.push(`- 구독으로 쓴 양(API였다면): $${u.accountEstUsd.toFixed(2)}, 캐시로 아낀 금액: $${u.savedUsd.toFixed(2)}, 요청 ${u.requests}회`);
  lines.push(`\n[설정] 짝꿍 리뷰 ${s.autoReview ? `켜짐(리뷰어 ${findAgent(s.reviewerId)?.name || s.reviewerId}${s.crossReview !== false ? ', 교차 검토' : ''})` : '꺼짐'}, 한도 자동 전환 ${s.failover === 'off' ? '꺼짐' : '켜짐'}${['claude', 'openai'].filter((v) => failover.isLimited(v)).map((v) => ` (${failover.VENDOR_LABEL[v]} 한도 휴식 중)`).join('')}, 폰 리모컨 ${s.remoteEnabled ? `켜짐(포트 ${s.remotePort})` : '꺼짐'}`);
  try { const ps = require('./plans').snapshot(); if (ps) lines.push('\n' + ps); } catch {}
  return lines.join('\n');
}

const PROGRAM_MANUAL = `[프로그램 사용법 요약]
- ⚙️ 설정: Claude 로그인/API 키, GPT 엔진 설치·ChatGPT 로그인, 연결 방식, 짝꿍 리뷰, 폰 리모컨
- 🥊 교차 검토(설정 → 짝꿍 리뷰): Claude가 만든 건 GPT가, GPT가 만든 건 Claude가 리뷰 (같은 급 모델로 자동 교체)
- 🔁 한도 자동 전환(설정): Claude/GPT 한도·과부하 오류면 다른 회사 모델 → 사내 AI(대화만) 순으로 넘겨 이어서 처리, 걸린 회사는 30분 건너뜀
- ⚖️ 법무팀(법무팀장 정법무): 계약서·이용약관·개인정보처리방침·견적서 조건 검토와 초안(조항별 위험도·이유·고친 문장), 프로젝트 오픈소스 라이선스·저작권 확인. 사무실에서 정법무를 눌러 파일을 붙이거나 내용을 붙여 넣고 "검토해 줘". 변호사가 아니라서 중요한 건 전문가 상담 권고
- 🤝 고객팀(상단 🤝 고객 버튼): 고객 포털 서버(저전력 홈서버, Docker)와 연결. 고객이 초대 코드로 가입해 요청을 보내면 1분마다 가져와 고객팀장 한소통이 요약 + 확인 질문 초안 작성 → CEO가 고쳐서 보내기 → 요구사항 정의서·견적서 PDF 작성 → 고객 승인 → CEO 승인 시 프로젝트 생성(docs/REQUIREMENTS.md) + 개발팀 배정 → 시연 → 납품·검수 승인. 고객에게 나가는 글은 항상 CEO가 보내기를 눌러야 나감. ⚙️ 서버 연결에서 ▶ 이 PC에서 바로 실행(설치 없이, Node.js 자동) 또는 다른 서버 연결 선택, 🌐 Cloudflare Tunnel로 인터넷 공개(임시 주소/내 도메인). 서버 설치 파일(zip)도 여기서 만듦
- 🔗 서버 연결 코드: 서버에서 ./portal.sh install 또는 ./portal.sh connect → MYCO1- 한 줄 → 🤝 고객 → 서버 → 🖥️ 다른 서버에 연결 → 🔗 연결 코드 붙여넣기. 밖에서도 쓰려면 서버에서 ./portal.sh tunnel (계정 없이). 이 PC 실행 모드에서도 연결 코드 만들기 가능
- ✨ 회사 문구: CEO가 정한 회사 문구 "나답게, 당당하게, 줏대 있게 — 체계적으로 하나씩"(기본값). 맨 위에 늘 보이고 켤 때 시작 화면에 나옴. ⚙️ 설정 → ✨ 회사 문구에서 바꾸기·시작 화면 끄기
- ⏳ 한도 대기: 🤖 자율 작업 중 Claude·GPT 모두 한도면 실패 대신 기다렸다가(오류에 적힌 시각, 없으면 30분) 끊어진 작업부터 자동으로 이어서 함. 🤖 자율 탭의 ⚡ 지금 바로 시도로 바로 재시도, ⏹ 멈추기로 취소. 기다린 시간은 시간 한도에 안 셈
- 🪄 무엇이든 만들기: 맨 위 🪄 버튼 → 한 줄 요청 → 비서실장이 종류(웹사이트·웹 서비스·API·데스크톱·게임·자동화·문서) 판단 → 제목·폴더·예산·시간 확인 → 🚀 → 프로젝트+틀+요청서 만들고 🤖 자율 모드로 작업. 자율 작업이 이미 돌고 있으면 틀만 만들어 둠
- 🎯 계획: 위 탭 🎯 계획 → 맨 위 「지금 할 일」에서 ▶ 시작 / ✅ 완료(다음 할 일이 자동으로 진행 중) · 상태 바꾸기(할 일·진행 중·완료·보류) · 분야별 보기 · ➕ 추가 · ✏️ 고치기 · ↑↓ 순서 · 메모. 비서실장은 진행 중·다음 할 일을 알고 있음
- 🧪 실험실: 위 탭 🧪 실험실 → ➕ 새 실험실 (Docker로 격리된 리눅스 공간, 내 PC 파일·비밀 데이터·토큰은 안 들어감) → ⌨️ 터미널에서 명령 실행 · 🐙 깃허브 주소로 가져오기 · 👩‍💻 직원에게 실험 맡기기(결재 없이 실험실 안에서만) · 🌐 인터넷 켜기/끄기 · 🧹 처음 상태로 · 📥📤 파일 넣기/꺼내기
- 🏠 이 PC를 서버로 (Windows, 버튼 설치): 🤝 고객 → ⚙️ 서버 연결 → 🏠 이 PC를 서버로 → (WSL 없으면 WSL 설치) → 🚀 서버 설치 (Docker 자동 준비, 이 프로그램 자동 연결) → 🔗 코드 보기로 노트북 연결 코드 · 🌐 밖에서도 쓰기 · ⬆️ 업데이트 · 절전 끄기/Windows 시작 시 자동 실행/WSL 깨워 두기 버튼
- 🛡️ 사내 데이터 유출 방지: ☁️ GitHub 올리기와 🔀 PR 검사에서 프로젝트 파일에 사내 데이터 원본·🔒 비밀 값·비밀 문서 문장이 있으면 막음. 🩺 자가 진단이 회사 폴더가 OneDrive 백업 안에 있으면 경고
- 💻 코딩 사내 AI: 사내 AI 직원(개발팀 노코더 등)에게 프로젝트를 고르고 시키면 내 PC 모델이 직접 파일을 읽고·고치고·명령을 실행함(결재·🔀 PR 동일, 클라우드로 전환 안 함). ⚙️ 설정 → 🏠 사내 AI에서 💻 코딩 전용 모델(Qwen2.5-Coder 7B: RTX 4060 / Qwen3-Coder 30B-A3B: 램 32GB 노트북)을 받고, 직원 모델을 그걸로 바꾸면 더 잘함
- 🧑‍🏫 사내 AI 자동 학습(🗄️ 데이터 탭 아래): 데이터마다 🔒 비밀(기본, 참고만)/🎓 학습용 선택. 학습용 데이터로 정답 만들기(표는 계산, 그 밖은 선생님 모델) → 🔍 자동 검사(정답의 숫자·낱말이 자료에 있는지) → 👀 애매한 것만 CEO 확인 → ✍️ 직접 추가도 가능 → 통과의 10%는 시험용 → 🎓 학습(WSL2 + Unsloth LoRA, 4B/8B) → GGUF 불러오기 → 📝 시험 점수가 지금 모델보다 높을 때만 교체. 매주 자동 학습 선택 가능
- 🗄️ 데이터(상단 탭): 정형(CSV·엑셀)·반정형(JSON·XML·로그)·비정형(TXT·Word·PDF) 데이터를 넣으면 내 PC에만 저장되고 🏠 사내 AI만 참고함(데이터마다 켜고 끄기). Claude·GPT로는 절대 안 보냄. 💬 사내 AI에게 묻기, 🎓 학습 데이터 만들기(질문-답 JSONL, LoRA용). 🔒 비밀 자료로 만들기: 내 PC에서 비밀 없는 명세서+가짜 샘플을 만들고(이름·전화·금액 자동 가리기, 진짜 값 검사) CEO가 확인하면 개발 직원에게 맡김 → ▶ 진짜 데이터로 실행은 내 PC에서만
- 🤖 자율 모드(상단 🤖 자율 탭): 목표·예산·시간을 주면 기획 담당이 작업 카드로 나누고(시작 전 고칠 수 있음), 카드마다 담당 직원이 처리 → 🧪 검사 실패 시 같은 직원이 최대 2번 고침 → 끝나면 🔁 전체 리뷰 → (선택) 통과 시 ✅ 자동 합치기. 목표 하나가 PR 하나. 파일 쓰기와 안전한 명령(npm test/build/install 등)만 자동 허락, 나머지는 막거나 물어봄. 💰 예산·⏱️ 시간 넘으면 지금 작업을 멈춤. ⏸ 일시정지 · ⏹ 멈추기 · ▶ 한도 바꿔서 이어하기. 도는 동안 PC가 잠들지 않음. 끝나면 알림
- 🔀 PR 방식(기본 켜짐): 프로젝트에서 직원에게 일을 시키면 PR이 생기고 직원은 따로 만든 작업 폴더에서 일함. 본 프로젝트는 CEO가 🔀 PR 탭에서 ✅ 합치기를 눌러야 바뀜. PR마다 📄 변경 보기(diff), 🧪 자동 검사(비밀값·충돌 표시·npm test/lint/build), 🔁 리뷰어 판정, 🔄 최신으로 맞추기(본 프로젝트 변경 가져오기, 충돌은 <<<<<<< 표시), 🛠️ 수정 요청(같은 PR에서 이어서), ▶ PR 미리보기. 같은 직원이 같은 프로젝트에 이어서 말하면 같은 PR에 쌓임. 작업 보드 카드는 PR을 합치면 완료. Unity·🪄 게임 만들기는 바로 고침. ⚙️ 설정 → 🛠️ 작업 방식에서 끌 수 있음
- ☁️ GitHub 동기화(프로젝트 고른 뒤 ☁️ GitHub 탭): 데스크탑↔노트북 이어서 작업. ☁️ 올리기(처음엔 비공개 저장소 자동 생성) / ⬇️ 받기 / ⚠️ 충돌 시 이 PC 것·GitHub 것 중 고르기(반대쪽은 backup 브랜치·🕰️ 기록에 보관) / 왼쪽 아래 📥 GitHub에서 가져오기. node_modules·Unity Library·.env·100MB 넘는 파일은 안 올라감. 대화 기록·지식 창고는 PC마다 따로. 토큰은 ⚙️ 설정 → 🔑 API 키의 「☁️ GitHub 동기화 토큰」
- 🩺 자가 진단(상단 🩺 버튼): Claude·GPT 연결, 한도 휴식, 사내 AI, 저장 공간·메모리, 기록 파일 손상, 결재 대기, 업데이트, 폰 리모컨, 음성, Unity를 한 번에 점검하고 고치기 버튼 제공. 켜고 10초 뒤 자동 점검
- 🔔 작업 완료 알림(설정): 프로젝트 작업이 끝나면 목소리로 알리고, 창이 안 보이면 Windows 알림
- 왼쪽 📁 프로젝트: 프로젝트를 고르면 직원이 그 폴더에서 파일 작업 (쓰기·명령은 📥 결재)
- 🏢 사무실: 부서·직원, 🧑‍💼 직원 채용(모델 선택, GPT 모델이면 GPT 직원), 책상 ✕로 퇴사
- 📋 작업 보드: 할 일 → ▶ 실행 → 검토 → 완료
- ▶ 미리보기: 프로젝트 옆 ▶ 버튼 → 자동으로 실행하고 미리보기 창 표시, 파일이 바뀌면 자동 새로고침, 오류가 나면 🛠️ 고쳐달라고 하기로 직원에게 맡김
- 🗣️ 회의실: 여러 부서 동시 의견 → 기획팀장 정리 → 작업 보드로 보내기
- 💰 현황판: 비용, 캐시 절약, 직원별 모델, 월 예산
- 📖 용어집: 부서 전문용어, 누르면 질문
- 🧰 앱 마켓: GitHub 검색 → 소스 받기 또는 🪟 설치 파일(.exe/.msi/.zip) 받기 → 🧾 준비물 확인(없는 도구는 자동 설치/설치 페이지) → 🧭 AI 설치 안내 → 🔍 AI 보안 검토 → ▶ 실행. Node.js·npm·Python은 내장
- 🔄 업데이트: 새 버전이 나오면 상단에 "받기" 버튼 → 받은 뒤 "재시작해서 설치". 비공개 저장소라 ⚙️ 설정에 GitHub 토큰(Contents 읽기 전용) 필요
- 🏠 사내 AI: ⚙️ 설정 → 🏠 사내 AI → 🧩 내장 엔진(기본, 따로 설치 없음)에서 추천 모델 받기(엔진도 자동으로 같이 받음) → 사내 AI실 나로컬 또는 모델이 🏠인 직원과 대화 (토큰 비용 0원, 파일 작업은 못 함). 노트북은 PC에서 📡 공유를 켜고, 노트북에서 💻 다른 PC에 주소와 공유 키 입력.
- 🔀 자동 분배: ⚙️ 설정 → 🏠 사내 AI에서 켜면, 쉬운 질문(용어 뜻·요약·설명·인사)은 사내 AI가 그 직원 역할로 대신 답함(0원). 답이 부족하면 답변 아래 ☁️ 원래 모델로 다시 묻기
- ✨ 프롬프트 다듬기: 대화창·🪄 게임 아이디어·✏️ 고쳐 줘·⏰ 예약의 ✨ 버튼 → 대충 쓴 글을 AI가 목표·규칙·수치·화면·완성 기준까지 자세하게(사내 AI면 0원, 직원 선택 가능) → [가정] 표시된 곳 확인·수정 → 적용
- 🎛️ 조정 패널: 🪄 만든 게임 카드 → 🎛️ 조정에서 속도·개수·확률·색을 슬라이더로 바꾸면 myco-config.json 저장, 실행 중인 게임에 1초 안에 반영(토큰 0원, 다시 빌드 불필요)
- 📝 코드 부분 수정: 🪄 게임 카드 → 📝 코드에서 파일 열어 직접 고치기, 코드를 드래그해서 🧩 이 부분만 AI로 고치기(고른 부분만 보내서 저렴), 💾 저장하고 다시 빌드(AI 없이)
- 🧩 Unity 준비: 🎮 게임 탭 위 카드 → ① Unity CLI 설치(winget) ② Unity 계정 로그인(브라우저, 무료 Personal) ③ Unity 6 LTS 설치(프로그램 안 진행률, 5~10GB). Unity 에디터는 약관·계정 인증 때문에 프로그램에 넣어 배포할 수 없음. Unity Hub로 깐 것도 자동 인식
- 🪄 프롬프트로 게임 만들기: 🎮 게임 탭 → 🪄 → 장르·아이디어·자료(텍스트/그림) → ❓ AI가 빠진 정보 3~5개 질문(추천 답 제공) → 📝 기획서 확인·수정 → 🛠️ 만들기(직원이 Unity 코드 작성, 파일 쓰기 자동 승인 → 프로그램이 Unity를 뒤에서 돌려 씬 조립 → 오류는 직원이 최대 3번 고침 → .exe 빌드) → 🎮 실행 / ✏️ 고쳐 줘. 두 직원(예: Claude vs GPT Astra) 비교 가능. Unity가 그 프로젝트를 열고 있으면 닫아야 조립 가능
- 🎮 게임(따라 하기): 🎮 게임 탭 → Unity 따라 하기 튜토리얼(🧪 물리 시뮬레이션 실험실) ▶ 시작 → 항상 위에 뜨는 📌 가이드 창에서 단계별 조작 안내, Unity에서 Ctrl+S 하면 프로젝트 파일을 읽어 자동 확인, ❓ 질문(📸 화면 첨부 가능)은 🎮 게임개발팀 도유니가 답함
- ⏰ 예약: ⏰ 예약 탭에서 직원·프로젝트·할 일·언제(매일/평일/매주/N분(15분 이상)/한 번)·멈춤 조건(횟수/날짜/[완료]) 필수·완료 기준(사내 AI가 무료로 검사) 설정 → 정해진 때 자동 실행·보고, 연속 3번 실패하면 멈춤. 프로그램이 켜져 있어야 동작
- 🎙️ 음성: ⚙️ 설정 → 🎙️ 음성 비서에서 받아쓰기 모델(small 추천) 받기 → 대화창 🎙️ 버튼 또는 Ctrl+Shift+Space(어디서든 한비서에게). 받아쓰기는 내 PC에서(무료), 🔊 답변 읽기는 Windows 음성
- 🗺️ 코드 지도: 직원이 프로젝트에서 일할 때 파일 목록과 주요 함수·클래스·연결된 파일을 정리한 지도를 먼저 전달 → 파일을 찾아 헤매는 토큰 절약. 🗺️ 지도 탭에서 내용·크기 확인, ⚙️ 설정에서 끄기 가능
- 👀 화면 점검: ▶ 미리보기 탭 → 👀 화면 점검. 웹은 스크린샷·콘솔 오류·실패한 요청·로딩 시간, 창 프로그램(데스크톱 앱·Python GUI·.exe)은 새로 뜬 창 캡처 + 실행 로그 오류. 🪄 게임 만들기는 .exe 빌드 후 자동 플레이 테스트(게임 창 캡처 + Unity 로그 예외) → 오류면 직원이 고치고 다시 빌드 → 🛠️ 고쳐달라고 하기 / 💬 화면 보여 주고 묻기. Claude 직원은 웹 프로젝트 작업 중에 look_at_preview 도구로 직접 화면을 보고 고침
- 🛡️ 출시 전 보안 점검: ▶ 미리보기 탭 → 🛡️(무료 규칙 점검: 코드 속 키·비밀번호, eval, 명령어/SQL 주입, XSS, CORS 전체 허용, .env 미제외, npm 패키지 취약점) → 🤖 AI 정밀 점검(토큰) → 🛠️ 고쳐달라고 하기
- 🕰️ 기록: 직원이 프로젝트에서 일하기 전후로 자동 저장 지점. 🕰️ 기록 탭에서 바뀐 파일 보기, ⏪ 이 시점으로 되돌리기, 💾 지금 저장. PC에 Git 없어도 됨, 원래 .git은 안 건드림
- 📚 지식 창고: 상단 📚 버튼. 대화에서 "기억해: 내용"이라고 쓰거나 답변 옆 📌을 누르면 저장 → 다음 질문부터 관련 메모를 찾아 함께 참고 (실시간 학습처럼 동작)
- 🧹: 대화 기록 지우기`;

// 비서실장은 질문할 때마다 최신 회사 현황을 함께 받는다 (시스템 프롬프트는 그대로 둬서 캐싱 유지)
function withSnapshot(messages) {
  const copy = messages.map((m) => ({ ...m }));
  const last = copy[copy.length - 1];
  last.content = `[회사 현황 — 지금 이 순간, 이 정보가 정확하다]\n${companySnapshot()}\n\n${PROGRAM_MANUAL}\n\n[CEO의 질문]\n${last.content}`;
  return copy;
}

// ── 일반 대화 ────────────────────────────────────────────────────
// 👀 미리보기 눈: main.js가 넣어 준다 (Electron 창이 필요해서 company는 직접 만들지 않음)
let previewInspector = null;
function setPreviewInspector(fn) {
  previewInspector = fn;
}
// Unity 프로젝트는 빌드가 따로라 제외 (🪄 게임 만들기가 플레이 테스트를 따로 한다)
const canPreview = (dir) => !fs.existsSync(path.join(dir, 'ProjectSettings', 'ProjectVersion.txt'));

// image: 화면 사진(따라 하기 가이드의 📸), context: 기록에는 안 남기고 이번 질문에만 붙이는 배경 정보
async function chat(agentId, message, { forceOriginal = false, reask = false, image = null, context = '' } = {}) {
  const agent = findAgent(agentId);
  if (!agent) throw new Error('없는 직원입니다');
  const key = histKey(agentId, '');
  if (running.has(key)) throw new Error('이미 대답하는 중이에요');
  // "기억해: 내용" → AI를 부르지 않고 지식 창고에 바로 저장 (0토큰)
  const remember = String(message).match(/^\s*(?:기억해|기억해줘|외워|외워줘)\s*[:：]\s*([\s\S]+)/);
  if (remember) {
    pushLog(key, { role: 'user', content: message }, { agentId });
    try {
      await knowledge.add({ text: remember[1], source: `${agent.name}와의 대화`, agentName: agent.name });
      bus.emit('knowledge-changed');
      return pushLog(key, { role: 'assistant', content: '📌 지식 창고에 저장했어요. 다음 질문부터 관련 있으면 참고할게요.', meta: '📚 지식 창고 · 0토큰' }, { agentId });
    } catch (err) {
      return pushLog(key, { role: 'assistant', content: '⚠️ ' + err.message }, { agentId });
    }
  }
  if (!reask) pushLog(key, { role: 'user', content: message }, { agentId });
  setRunning(key, new AbortController());
  try {
    // 🔀 자동 분배: 쉬운 질문은 사내 AI가 같은 직원 역할로 대신 답한다 (0원)
    const isLocalAgent = resolveProvider(agent.provider) === 'local';
    let route = null;
    if (!forceOriginal && !image && !isLocalAgent && getSettings().autoRoute && process.env.MYCO_LOCAL_MODEL) {
      route = await classify(message, (a) => askLLM({ provider: 'local', model: 'local:auto', ...a }));
    }
    let useLocal = route?.level === 'easy';
    if (!useLocal) checkBudget(agent);
    // 📚 지식 창고: 사내 AI가 답할 때는 항상, Claude·GPT는 설정에서 켰을 때만 (메모만큼 입력 토큰이 늘어난다)
    const useKb = isLocalAgent || useLocal || getSettings().knowledgeForAll;
    const kb = useKb ? await knowledge.contextFor(message) : { block: '', count: 0 };
    // 🗄️ 사내 데이터: 사내 AI가 답할 때만 넣는다 (Claude·GPT로는 절대 안 보냄 — 아래 request에서 다시 확인)
    const dc = (isLocalAgent || useLocal) && getSettings().dataForLocal !== false ? await datastore.contextFor(message).catch(() => ({ block: '' })) : { block: '' };
    const request = (local, target = null) => askLLM({
      provider: local ? 'local' : (target || agent).provider,
      model: local ? 'local:auto' : (target || agent).model,
      system: agent.system,
      // 최근 10개만 보낸다 (오래된 대화까지 매번 보내면 입력 토큰이 계속 쌓인다)
      messages: (() => {
        const msgs = trimHistory(getLog(key).filter((m) => m.role === 'user' || m.role === 'assistant').map(({ role, content }) => ({ role, content })), 10);
        while (msgs.length > 1 && msgs[msgs.length - 1].role !== 'user') msgs.pop(); // 다시 묻기: 사내 AI의 답은 빼고 질문으로 끝나게
        const out = isChief(agent) ? withSnapshot(msgs) : msgs.map((m) => ({ ...m }));
        if (kb.block) out[out.length - 1].content = kb.block + out[out.length - 1].content;
        if (dc.block && (local || resolveProvider((target || agent).provider) === 'local')) out[out.length - 1].content = dc.block + out[out.length - 1].content;
        if (context) out[out.length - 1].content = context + '\n\n[CEO 질문]\n' + out[out.length - 1].content;
        return out;
      })(),
      maxTokens: 1024,
      image: local || target?.provider === 'local' ? null : image,
    });
    let result;
    let note = '';
    if (useLocal) {
      try {
        result = await request(true);
        if (!result.text) throw new Error('빈 답변');
      } catch {
        useLocal = false; // 사내 AI가 실패하면 원래 모델로
        note = '🔀 사내 AI 응답 실패 → 원래 모델 · ';
        checkBudget(agent);
      }
    }
    if (!useLocal) {
      const fo = await withFailover(agent, (t) => request(false, t), {
        onSwitch: (t, reason, err) => { note += switchText(agent, t, reason, err).replace(/\s*\(.*?\)\s*→/, ' →') + ' · '; },
      });
      result = fo.result;
    }
    const rec = usage.record({ agentId, model: result.model, provider: result.provider, usage: result.usage });
    const routeNote = useLocal ? `🔀 쉬운 질문 → 사내 AI가 대신 답함 (${route.by === 'rule' ? '규칙' : 'AI'} 판단) · ` : note;
    const meta = routeNote + metaLine(result.provider, result.model, result.usage, rec) + (kb.count ? ` · 📚 메모 ${kb.count}개 참고` : '');
    return pushLog(key, { role: 'assistant', content: result.text, meta, ...(useLocal ? { routed: true, original: modelLabel(agent.model) } : {}) }, { agentId });
  } catch (err) {
    return pushLog(key, { role: 'assistant', content: '⚠️ ' + err.message }, { agentId });
  } finally {
    setRunning(key, null);
  }
}

// 🔀 사내 AI가 대신 답한 질문을 원래 모델(Claude·GPT)로 다시 묻기
async function reask(agentId) {
  const last = [...getLog(histKey(agentId, ''))].reverse().find((m) => m.role === 'user');
  if (!last) throw new Error('다시 물을 질문이 없어요');
  return chat(agentId, last.content, { forceOriginal: true, reask: true });
}

// ── 프로젝트에서 일하기 (+ 자동 짝꿍 리뷰) ─────────────────────────
// autoApprove: 🪄 게임 만들기처럼 파일을 많이 쓰는 작업에서 프로젝트 안 파일 쓰기(Write/Edit)와 GPT 계획은 자동 승인
// (명령 실행 Bash는 그대로 CEO 결재. 작업 전후 🕰️ 저장 지점이 있어서 되돌릴 수 있다)
// prId: 이 PR 작업 폴더에서 (🤖 자율 모드는 목표 하나를 PR 하나에) · policy(req) → 'allow' | 'deny' | 'ask' · noAutoPost: 끝난 뒤 자동 검사·리뷰 생략
async function work(agentId, projectName, message, { taskId, autoApprove = false, extraSystem: extra = '', direct = false, prId = null, policy = null, noAutoPost = false } = {}) {
  const agent = findAgent(agentId);
  if (!agent) throw new Error('없는 직원입니다');
  let project = findProject(projectName);
  const key = histKey(agentId, projectName);
  if (running.has(key)) throw new Error('이미 이 프로젝트에서 작업 중이에요');
  checkBudget(agent);

  const ctx = { agentId, projectName };
  pushLog(key, { role: 'user', content: message }, ctx);
  const abortController = new AbortController();
  setRunning(key, abortController);
  let result = null;
  const short = String(message).replace(/\s+/g, ' ').slice(0, 60);
  // 🔀 PR 방식: 본 프로젝트 대신 PR 작업 폴더에서 일한다 (같은 직원이 이어서 말하면 같은 PR에 계속)
  // 🪄 게임 만들기(autoApprove)·Unity 프로젝트·설정에서 끈 경우는 예전처럼 본 프로젝트에서 바로
  let prRec = null;
  let sessKey = key;
  if (prId || (!direct && !autoApprove && getSettings().prMode !== false && prs.eligible(projectName))) {
    try {
      prRec = prId ? prs.get(prId) : prs.active(agentId, projectName);
      const fresh = !prRec;
      if (fresh) prRec = await prs.start(projectName, { agentId, title: short, taskId });
      else prs.setStatus(prRec.id, 'working');
      project = prs.branchProject(prRec);
      sessKey = `${key}#pr-${prRec.id}`;
      pushLog(key, { role: 'note', content: fresh
        ? `🔀 PR #${prRec.n} 「${prRec.title}」을 만들었어요. 따로 만든 작업 폴더에서 일하고, 본 프로젝트는 ✅ 합치기 전까지 그대로예요.`
        : `🔀 PR #${prRec.n}에 이어서 작업해요.` }, ctx);
    } catch (err) {
      setRunning(key, null);
      throw err;
    }
  } else {
    // 🕰️ 작업 전 저장 지점: 지금까지의 상태(내가 직접 고친 것 포함)를 남긴다
    await versions.snapshot(project, `📸 작업 전 · ${agent.name}: ${short}`).catch(() => null);
  }
  try {
    // 🗺️ 코드 지도: 파일을 하나씩 찾아 읽는 대신 지도를 먼저 보게 해서 토큰을 줄인다
    let mapBlock = '';
    if (getSettings().codeMap !== false) {
      try {
        const { block, map } = codemap.promptBlock(project);
        mapBlock = block;
        if (block) pushLog(key, { role: 'activity', content: `🗺️ 코드 지도 전달 (파일 ${map.files}개 · 약 ${Math.ceil(map.mapChars / 3.2).toLocaleString()}토큰)` }, ctx);
      } catch {}
    }
    const fo = await withFailover(agent, (t) => runInProject({
      agent: t.model === agent.model ? agent : { ...agent, provider: t.provider, model: t.model },
      project,
      message: t.model === agent.model ? message : `(원래 담당 모델이 사용 한도에 걸려서 네가 이어받았다. 폴더의 현재 상태를 먼저 확인하고, 이미 된 부분은 건너뛰고 남은 부분을 이어서 해줘.)\n\n${message}`,
      extraSystem: [extra, mapBlock].filter(Boolean).join('\n\n'),
      previewTool: previewInspector && canPreview(project.path) ? () => previewInspector(project.name) : null,
      sessionId: t.model === agent.model ? sessions[sessKey] : undefined,
      abortController,
      onEvent: (ev) => pushLog(key, ev.kind === 'activity' ? { role: 'activity', content: ev.text } : { role: 'note', content: ev.text }, ctx),
      requestApproval: (req) => {
        if (policy) {
          const d = policy(req);
          if (d === 'allow') {
            pushLog(key, { role: 'activity', content: `🤖 자동 승인: ${req.title}` }, ctx);
            return Promise.resolve({ approved: true });
          }
          if (d === 'deny') {
            pushLog(key, { role: 'activity', content: `🤖 자율 모드에서 막음: ${req.title}` }, ctx);
            return Promise.resolve({ approved: false, reason: '자율 모드에서는 이 작업을 할 수 없어요. 다른 방법을 쓰거나, 안 되면 건너뛰고 보고에 적어줘' });
          }
        }
        if (autoApprove && ['Write', 'Edit', 'MultiEdit', 'Plan'].includes(req.toolName)) {
          pushLog(key, { role: 'activity', content: `✅ 자동 승인: ${req.title}` }, ctx);
          return Promise.resolve({ approved: true });
        }
        return requestApproval({ ...req, key, agentId, agentName: agent.name, projectName, taskId });
      },
    }), {
      forWork: true,
      signal: abortController.signal,
      onSwitch: (t, reason, err) => {
        const text = switchText(agent, t, reason, err);
        pushLog(key, { role: 'note', content: text + ' (작업은 같은 폴더에서 이어져요. 🕰️ 기록으로 언제든 되돌릴 수 있어요)' }, ctx);
        bus.emit('failover', { agentId, agentName: agent.name, projectName, text });
      },
    });
    result = fo.result;
    if (fo.switched) result.sessionId = undefined; // 다른 회사 세션은 원래 직원 대화에 섞지 않는다
    if (result.sessionId) { sessions[sessKey] = result.sessionId; saveSessions(); }
    const rec = usage.record({ agentId, model: result.model, provider: result.provider, usage: result.usage, costUsd: result.costUsd || undefined });
    const entry = pushLog(key, { role: 'assistant', content: result.text || '(작업 완료)', meta: metaLine(result.provider, result.model, result.usage, rec) }, ctx);
    return { entry, changedFiles: result.changedFiles || [], ok: true, prId: prRec?.id || null };
  } catch (err) {
    const entry = pushLog(key, { role: 'assistant', content: '⚠️ ' + (abortController.signal.aborted ? '작업을 중지했어요' : err.message) }, ctx);
    return { entry, changedFiles: [], ok: false, prId: prRec?.id || null };
  } finally {
    // 🕰️ 작업 후 저장 지점: 바뀐 파일이 있으면 남기고, 🕰️ 기록 탭에서 되돌릴 수 있게 한다 (PR은 합칠 때 남김)
    if (!prRec) try {
      const snap = await versions.snapshot(project, `✅ ${agent.name}: ${short}`);
      if (snap) {
        pushLog(key, { role: 'note', content: `🕰️ 저장 지점을 만들었어요 (파일 ${snap.files.length}개 변경). 결과가 이상하면 🕰️ 기록 탭에서 작업 전으로 되돌릴 수 있어요.` }, ctx);
        bus.emit('versions-changed', { projectName });
      }
    } catch {}
    setRunning(key, null);
    // 🔔 작업 완료 알림 (화면: 소리, 창이 안 보이면 Windows 알림)
    bus.emit('work-done', { agentId, agentName: agent.name, projectName, ok: !!result, model: result?.model, summary: String(result?.text || '').replace(/\s+/g, ' ').slice(0, 120), changed: (result?.changedFiles || []).length });
    const s = getSettings();
    // 🔀 PR: 바뀐 파일을 세고 "검토 대기"로 → 🧪 자동 검사 + 🔁 리뷰 (뒤에서)
    if (prRec) {
      const after = await prs.afterWork(prRec.id).catch(() => null);
      if (after?.files?.length && !noAutoPost) {
        pushLog(key, { role: 'note', content: `🔀 PR #${after.n} 검토 대기 · 바뀐 파일 ${after.files.length}개. 🔀 PR 탭에서 변경 내용을 보고 ✅ 합치기를 눌러야 본 프로젝트에 들어가요.` }, ctx);
        if (s.prAutoChecks !== false) prs.runChecks(prRec.id).catch(() => {});
        if (result && s.prAutoReview !== false) reviewPR(prRec.id).catch(() => {});
      }
    }
    // 짝꿍 리뷰: 설정이 켜져 있고 파일이 바뀌었으면 리뷰어가 자동으로 검토
    if (!prRec && result && s.autoReview && (result.changedFiles || []).length) {
      const reviewerId = s.reviewerId || 'qa';
      if (reviewerId !== agentId && findAgent(reviewerId)) {
        await review(reviewerId, agentId, projectName, result.changedFiles, result.model).catch(() => {});
      }
    }
  }
}


// 🥊 교차 검토용 리뷰어: 설정이 켜져 있고, 만든 모델과 리뷰어가 같은 회사면 다른 회사의 같은 급 모델로 바꾼다
function crossReviewer(reviewer, workerModel) {
  const s = getSettings();
  if (s.crossReview === false) return { agent: reviewer, crossed: false, note: '' };
  const { providerOf } = require('../src/pricing');
  const wv = failover.vendorOf(providerOf(workerModel));
  const rv = failover.vendorOf(reviewer.provider);
  if (wv === 'local' || rv !== wv) return { agent: reviewer, crossed: rv !== wv && wv !== 'local', note: rv !== wv ? '🥊 다른 회사 모델이 검토' : '' };
  const other = wv === 'claude' ? 'openai' : 'claude';
  if (resolveProvider(other) === 'mock' || failover.isLimited(other)) {
    return { agent: reviewer, crossed: false, note: `같은 회사 모델로 검토 (${failover.VENDOR_LABEL[other]} 연결하면 🥊 교차 검토)` };
  }
  const model = failover.counterpart(reviewer.model, rv);
  return { agent: { ...reviewer, provider: other, model }, crossed: true, note: `🥊 교차 검토: ${modelLabel(model)}가 ${failover.VENDOR_LABEL[wv]} 작업을 검토` };
}

// 짝꿍 리뷰: 리뷰어가 바뀐 파일을 "읽기만" 하고 검토 의견을 남긴다 (결과는 작업한 직원의 대화에 표시)
async function review(reviewerId, workerId, projectName, files, workerModel = null, opts = {}) {
  const reviewer = findAgent(reviewerId);
  const worker = findAgent(workerId);
  if (!reviewer || !worker) throw new Error('없는 직원입니다');
  const project = opts.project || findProject(projectName);
  const key = histKey(workerId, projectName);
  const reviewKey = histKey(reviewerId, project.name) + '#review';
  if (running.has(reviewKey)) throw new Error('이미 리뷰 중이에요');
  checkBudget(reviewer);
  const ctx = { agentId: workerId, projectName };
  // 🥊 교차 검토: 만든 모델과 같은 회사 모델이면 다른 회사 모델로 바꿔서 검토 (같은 모델은 자기 실수를 잘 못 본다)
  const cross = crossReviewer(reviewer, workerModel || worker.model);
  const reviewAgent = cross.agent;
  pushLog(key, { role: 'activity', content: `🔁 ${reviewer.name}이(가) 리뷰를 시작했어요${cross.note ? ` · ${cross.note}` : ''}: ${files.join(', ')}` }, ctx);
  setRunning(reviewKey, new AbortController());
  try {
    const { result: r, target: rt } = await withFailover(reviewAgent, (t) => runInProject({
      agent: t.model === reviewAgent.model ? reviewAgent : { ...reviewAgent, provider: t.provider, model: t.model },
      project,
      readOnly: true,
      message:
        (opts.diff
          ? `${worker.name}이(가) 올린 ${opts.title || 'PR'}을 리뷰해줘. 아래는 바뀐 부분(diff)이야. 필요하면 폴더의 파일을 직접 열어 앞뒤 코드를 확인해.\n\n${opts.diff}\n`
          : `${worker.name}이(가) 방금 아래 파일을 만들거나 고쳤어. 파일을 읽고 코드 리뷰를 해줘.\n` + files.map((f) => `- ${f}`).join('\n')) +
        `\n\n형식:\n✅ 좋은 점 (1~2개)\n⚠️ 문제 (버그, 엣지 케이스, 보안) — 파일명:줄 근거와 함께\n💡 제안 (우선순위 순)\n마지막 줄: "판정: 통과" 또는 "판정: 수정 필요"`,
      extraSystem: '지금은 코드 리뷰어 역할이다. 파일은 읽기만 하고 절대 수정하지 않는다. 짧고 구체적으로.' + (getSettings().codeMap !== false ? '\n\n' + (() => { try { return codemap.promptBlock(project).block; } catch { return ''; } })() : ''),
      onEvent: (ev) => ev.kind === 'activity' && pushLog(key, { role: 'activity', content: `🔁 ${ev.text}` }, ctx),
      requestApproval: async () => ({ approved: false, reason: '리뷰는 읽기 전용' }),
    }), { forWork: true, onSwitch: (t, reason, err) => pushLog(key, { role: 'activity', content: '🔁 리뷰어 ' + switchText(reviewAgent, t, reason, err) }, ctx) });
    const rec = usage.record({ agentId: reviewerId, model: r.model, provider: r.provider, usage: r.usage, costUsd: r.costUsd || undefined });
    return pushLog(key, { role: 'review', reviewer: reviewer.name, content: r.text || '(리뷰 완료)', meta: `${failover.vendorOf(rt.provider) !== failover.vendorOf(require('../src/pricing').providerOf(workerModel || worker.model)) ? '🥊 교차 검토' : '🔁'} ${reviewer.name} 리뷰 · ` + metaLine(r.provider, r.model, r.usage, rec) }, ctx);
  } catch (err) {
    return pushLog(key, { role: 'review', reviewer: reviewer.name, content: '⚠️ 리뷰 실패: ' + err.message }, ctx);
  } finally {
    setRunning(reviewKey, null);
  }
}

// 🔀 PR 리뷰: 리뷰어가 diff를 보고 판정 → PR에 기록 (작업자 본인은 리뷰어가 될 수 없다)
async function reviewPR(prId, reviewerId) {
  const p = prs.get(prId);
  const s = getSettings();
  const worker = findAgent(p.agentId);
  if (!worker) throw new Error('PR을 만든 직원이 없어요');
  let rid = reviewerId || s.reviewerId || 'qa';
  if (rid === worker.id || !findAgent(rid)) {
    const alt = agents.find((a) => a.id !== worker.id && a.departmentId === 'qa') || agents.find((a) => a.id !== worker.id && a.departmentId === 'dev') || agents.find((a) => a.id !== worker.id);
    if (!alt) throw new Error('리뷰할 다른 직원이 없어요');
    rid = alt.id;
  }
  const reviewer = findAgent(rid);
  prs.setReview(prId, { state: 'running', reviewer: reviewer.name });
  try {
    const { text: diffTxt, files } = await prs.diffText(prId);
    const entry = await review(rid, worker.id, p.project, files, null, { project: prs.branchProject(prs._raw(prId)), diff: diffTxt, title: `PR #${p.n} 「${p.title}」` });
    const content = String(entry?.content || '');
    const state = content.startsWith('⚠️ 리뷰 실패') ? 'error' : /판정\s*[:：]\s*통과/.test(content) ? 'pass' : /판정\s*[:：]\s*수정\s*필요/.test(content) ? 'changes' : 'comment';
    prs.setReview(prId, { state, reviewer: reviewer.name, text: content.slice(0, 8000), meta: entry?.meta || '' });
    return prs.get(prId);
  } catch (err) {
    prs.setReview(prId, { state: 'error', reviewer: reviewer.name, text: '⚠️ ' + err.message });
    throw err;
  }
}

// 🧰 앱 마켓에서 받은 남의 코드 보안 검토 (읽기 전용)
async function reviewFolder({ name, path: dir }) {
  const s = getSettings();
  const reviewer = findAgent(s.reviewerId) || findAgent('qa') || agents[0];
  checkBudget(reviewer);
  const r = await runInProject({
    agent: reviewer,
    project: { name, path: dir },
    readOnly: true,
    message:
      `이 폴더는 인터넷(GitHub)에서 받은 다른 사람의 프로그램이야. 실행하기 전에 보안 검토를 해줘.\n` +
      `확인할 것: package.json의 install/postinstall 같은 자동 실행 스크립트, 모르는 서버로 데이터를 보내는 코드, ` +
      `eval·난독화된 코드, 환경변수·API 키·비밀번호 접근, 폴더 밖 파일 삭제/수정, child_process 명령 실행, 암호화폐 채굴.\n` +
      `필요한 파일만 골라 읽어 (node_modules 제외).\n\n` +
      `형식:\n🔎 이 프로그램이 하는 일 (1~2줄)\n⚠️ 발견한 위험 (파일명과 근거, 없으면 "없음")\n▶ 실행 방법 추천\n마지막 줄: "판정: 안전" 또는 "판정: 주의" 또는 "판정: 위험"`,
    extraSystem: '지금은 보안 검토자 역할이다. 파일은 읽기만 하고 절대 수정하지 않는다. 짧고 구체적으로.',
    onEvent: () => {},
    requestApproval: async () => ({ approved: false, reason: '보안 검토는 읽기 전용' }),
  });
  const rec = usage.record({ agentId: reviewer.id, model: r.model, provider: r.provider, usage: r.usage, costUsd: r.costUsd || undefined });
  const m = String(r.text || '').match(/판정:\s*(안전|주의|위험)/);
  return { verdict: m ? m[1] : '주의', text: r.text || '(검토 결과 없음)', reviewer: reviewer.name, at: Date.now(), meta: metaLine(r.provider, r.model, r.usage, rec) };
}

// 🛡️ 내 프로젝트 정밀 보안 점검 (읽기 전용, 토큰 사용): 규칙 점검 결과를 확인하고 놓친 것을 찾는다
async function reviewProjectSecurity(projectName, ruleReport = '') {
  const project = findProject(projectName);
  if (!project) throw new Error('없는 프로젝트예요');
  const reviewer = findAgent(getSettings().reviewerId) || findAgent('qa') || agents[0];
  checkBudget(reviewer);
  const r = await runInProject({
    agent: reviewer,
    project,
    readOnly: true,
    message:
      `이 프로젝트를 출시 전에 보안 점검해 줘. 프로그램이 규칙으로 먼저 훑은 결과는 아래와 같아. 진짜 문제인지 확인하고, 규칙이 못 잡는 것도 찾아 줘.\n` +
      `볼 것: 로그인·권한 확인 빠진 API, 사용자 입력 검증, 파일 업로드 경로, 비밀값 노출, 에러 메시지로 내부 정보 노출, 요청 횟수 제한, 의존성.\n\n${ruleReport || '(규칙 점검 결과 없음)'}\n\n` +
      `형식: 각 줄 "- [위험|주의|참고] 파일:줄 — 문제 — 고치는 법". 규칙 결과 중 오탐이면 "- [오탐] 파일:줄 — 이유". 마지막 줄: "판정: 안전" 또는 "판정: 주의" 또는 "판정: 위험"`,
    extraSystem: '지금은 보안 점검자 역할이다. 파일은 읽기만 하고 절대 수정하지 않는다. 필요한 파일만 골라 읽는다.',
    onEvent: () => {},
    requestApproval: async () => ({ approved: false, reason: '보안 점검은 읽기 전용' }),
  });
  const rec = usage.record({ agentId: reviewer.id, model: r.model, provider: r.provider, usage: r.usage, costUsd: r.costUsd || undefined });
  const m = String(r.text || '').match(/판정:\s*(안전|주의|위험)/);
  return { verdict: m ? m[1] : '주의', text: r.text || '(결과 없음)', reviewer: reviewer.name, meta: metaLine(r.provider, r.model, r.usage, rec), at: Date.now() };
}

// 🧭 받은 프로그램의 설치·실행 방법을 직원이 읽고 쉬운 말로 안내 (읽기 전용)
async function guideFolder({ name, path: dir }, { platform = process.platform, tools = [] } = {}) {
  const guide = findAgent('dev') || findAgent(getSettings().reviewerId) || agents[0];
  checkBudget(guide);
  const toolLine = tools.map((t) => `${t.label}: ${t.ok ? `있음 (${t.version || ''})` : '없음'}`).join(', ');
  const r = await runInProject({
    agent: guide,
    project: { name, path: dir },
    readOnly: true,
    message:
      `이 폴더는 GitHub에서 받은 다른 사람의 프로그램이야. CEO(초보자)가 이걸 ${platform === 'win32' ? 'Windows' : platform} PC에서 실행할 수 있게 안내해줘.\n` +
      `README, package.json, requirements.txt 같은 파일을 읽어 (node_modules 제외).\n` +
      `참고: 우리 프로그램에는 Node.js·npm과 Python이 내장되어 있어서 따로 설치할 필요 없어. PC 도구 상태: ${toolLine || '확인 안 됨'}\n\n` +
      `형식 (짧고 쉬운 말로):\n🎯 이 프로그램은: (1줄)\n🧰 준비물: 더 설치해야 할 것과 이유 (없으면 "추가 설치 없음")\n📋 순서: 번호 매긴 단계 (명령어는 그대로)\n⚠️ 주의할 점\n` +
      `마지막 두 줄은 정확히 이 형식 (앱 폴더 안에서 실행할 한 줄 명령, 없으면 "없음"):\n준비 명령: <설치 명령>\n실행 명령: <실행 명령>`,
    extraSystem: '지금은 설치 안내 담당이다. 파일은 읽기만 하고 절대 수정하지 않는다.',
    onEvent: () => {},
    requestApproval: async () => ({ approved: false, reason: '안내는 읽기 전용' }),
  });
  const rec = usage.record({ agentId: guide.id, model: r.model, provider: r.provider, usage: r.usage, costUsd: r.costUsd || undefined });
  const pick = (label) => {
    const m = String(r.text || '').match(new RegExp(`${label}\\s*[:：]\\s*\`?([^\\n\`]+)\`?`));
    const v = m ? m[1].trim() : '';
    return v && v !== '없음' ? v : null;
  };
  return { text: r.text || '(안내 없음)', setup: pick('준비 명령'), cmd: pick('실행 명령'), by: guide.name, at: Date.now(), meta: metaLine(r.provider, r.model, r.usage, rec) };
}

// ── 작업 보드 ────────────────────────────────────────────────────
let tasks = [];
const STATUSES = ['todo', 'doing', 'review', 'done'];
const saveTasks = () => DIR && writeJson(path.join(DIR, 'tasks.json'), tasks);
function tasksChanged() {
  saveTasks();
  bus.emit('tasks-changed');
}
function listTasks(projectName) {
  return projectName ? tasks.filter((t) => t.project === projectName) : tasks;
}
function createTask({ project, title, desc, assigneeId, source }) {
  findProject(project);
  const t = String(title || '').trim().slice(0, 120);
  if (!t) throw new Error('작업 제목을 입력하세요');
  if (assigneeId && !findAgent(assigneeId)) throw new Error('없는 직원입니다');
  const task = { id: randomUUID().slice(0, 8), project, title: t, desc: String(desc || '').trim().slice(0, 2000), status: 'todo', assigneeId: assigneeId || null, createdAt: Date.now(), source: source || null };
  tasks.push(task);
  tasksChanged();
  return task;
}
function updateTask(id, patch) {
  const task = tasks.find((x) => x.id === id);
  if (!task) throw new Error('없는 작업이에요');
  if (patch.status !== undefined) {
    if (!STATUSES.includes(patch.status)) throw new Error('잘못된 상태');
    task.status = patch.status;
  }
  if (patch.title !== undefined) task.title = String(patch.title).trim().slice(0, 120) || task.title;
  if (patch.desc !== undefined) task.desc = String(patch.desc).trim().slice(0, 2000);
  if (patch.assigneeId !== undefined) {
    if (patch.assigneeId && !findAgent(patch.assigneeId)) throw new Error('없는 직원입니다');
    task.assigneeId = patch.assigneeId || null;
  }
  if (patch.result !== undefined) task.result = String(patch.result).slice(0, 1000);
  if (patch.prId !== undefined) task.prId = patch.prId || null;
  tasksChanged();
  return task;
}
function removeTask(id) {
  tasks = tasks.filter((x) => x.id !== id);
  tasksChanged();
  return true;
}
// ▶ 실행: 담당 직원이 그 프로젝트에서 작업을 수행 → 끝나면 "검토"로 이동
async function runTask(id, opts = {}) {
  const task = tasks.find((x) => x.id === id);
  if (!task) throw new Error('없는 작업이에요');
  if (!task.assigneeId) throw new Error('담당자를 먼저 정하세요');
  task.status = 'doing';
  task.startedAt = Date.now();
  tasksChanged();
  const prompt = `[작업 보드 #${task.id}] ${task.title}` + (task.desc ? `\n\n${task.desc}` : '') + `\n\n이 작업을 수행하고, 끝나면 무엇을 했는지 3줄로 보고해줘.`;
  try {
    const r = await work(task.assigneeId, task.project, prompt, { taskId: task.id, ...opts });
    task.status = r.ok ? 'review' : 'todo';
    task.result = String(r.entry?.content || '').slice(0, 1000);
    task.changedFiles = r.changedFiles;
    if (r.prId) task.prId = r.prId;
    task.finishedAt = Date.now();
    return task;
  } catch (err) {
    task.status = 'todo';
    task.result = '⚠️ ' + err.message;
    throw err;
  } finally {
    tasksChanged();
  }
}

// ── 부서 회의 ────────────────────────────────────────────────────
let meetings = [];
const saveMeetings = () => DIR && writeJson(path.join(DIR, 'meetings.json'), meetings.slice(-100));
function listMeetings() {
  return [...meetings].reverse();
}
const leadOf = (dept) => (dept.members || [])[0] && findAgent(dept.members[0].id);

async function meeting({ topic, departmentIds }) {
  const t = String(topic || '').trim().slice(0, 2000);
  if (!t) throw new Error('회의 안건을 입력하세요');
  const depts = getDepartments().filter((d) => (departmentIds || []).includes(d.id));
  if (depts.length < 2) throw new Error('부서를 2개 이상 고르세요');
  const id = randomUUID().slice(0, 8);
  const m = { id, topic: t, createdAt: Date.now(), status: 'running', opinions: [], summary: null, actions: [] };
  meetings.push(m);
  const emit = () => { saveLater('meetings', saveMeetings); bus.emit('meeting-progress', m); };
  emit();

  // 1) 각 부서 팀장이 동시에 의견 제출
  await Promise.all(
    depts.map(async (d) => {
      const lead = leadOf(d);
      if (!lead) return;
      const op = { departmentId: d.id, dept: `${d.icon} ${d.name}`, agentId: lead.id, name: lead.name, text: null };
      m.opinions.push(op);
      emit();
      try {
        const r = await ask(lead,
          `[부서 회의] 안건: ${t}\n참석 부서: ${depts.map((x) => x.name).join(', ')}\n\n` +
          `${d.name} 관점에서 의견을 말해줘. 형식: 핵심 의견 2~3줄 → 우리 부서가 할 일 1~2개 → 다른 부서에 요청할 것 (있으면). 전체 6줄 이내.`, 600);
        op.text = r.text;
        op.meta = r.meta;
      } catch (err) {
        op.text = '⚠️ ' + err.message;
      }
      emit();
    })
  );

  // 2) 기획팀장(없으면 첫 부서 팀장)이 정리
  const chairDept = getDepartments().find((d) => d.id === 'planning') || depts[0];
  const chair = leadOf(chairDept);
  try {
    const r = await ask(chair,
      `[부서 회의 정리] 안건: ${t}\n\n` +
      m.opinions.map((o) => `## ${o.dept} (${o.name})\n${o.text}`).join('\n\n') +
      `\n\n위 의견을 회의록으로 정리해줘. 형식:\n📌 결정 사항 (2~4줄)\n⚖️ 의견이 갈린 부분 (있으면)\n✅ 액션 아이템 — 한 줄에 하나씩 정확히 "- [부서명] 할 일" 형식 (부서명은 ${depts.map((x) => x.name).join(', ')} 중 하나)`, 900);
    m.summary = r.text;
    m.summaryBy = `${chairDept.icon} ${chairDept.name} · ${chair.name}`;
    m.summaryMeta = r.meta;
    m.actions = parseActions(r.text, depts);
  } catch (err) {
    m.summary = '⚠️ 정리 실패: ' + err.message;
  }
  m.status = 'done';
  emit();
  return m;
}

// "- [개발팀] 로그인 API 만들기" → { departmentId, assigneeId, title }
function parseActions(text, depts) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const mm = line.match(/^\s*[-*•]\s*\[([^\]]+)\]\s*(.+)$/);
    if (!mm) continue;
    const d = depts.find((x) => mm[1].includes(x.name) || x.name.includes(mm[1].trim()));
    out.push({ departmentId: d?.id || null, assigneeId: d ? leadOf(d)?.id || null : null, dept: mm[1].trim(), title: mm[2].trim() });
  }
  return out;
}

// 회의 액션 아이템 → 작업 보드
function meetingToTasks(meetingId, project) {
  const m = meetings.find((x) => x.id === meetingId);
  if (!m) throw new Error('없는 회의예요');
  findProject(project);
  const created = m.actions.map((a) =>
    createTask({ project, title: a.title, desc: `회의 "${m.topic.slice(0, 60)}"에서 나온 할 일 (${a.dept})`, assigneeId: a.assigneeId, source: `meeting:${m.id}` })
  );
  m.sentTo = project;
  saveMeetings();
  bus.emit('meeting-progress', m);
  return created;
}

// 🧪 실험실에서 직원에게 일 시키기 (실험실 도구만, 결재 없음)
const labRuns = new Map(); // labId → { ac, sessions: { agentId: sessionId } }
async function labWork(labId, agentId, message) {
  const agent = findAgent(agentId);
  if (!agent) throw new Error('직원을 찾지 못했어요');
  const st = labRuns.get(labId) || { sessions: {} };
  if (st.ac) throw new Error('이 실험실에서 이미 직원이 일하고 있어요');
  st.ac = new AbortController();
  labRuns.set(labId, st);
  bus.emit('lab-agent', { labId, kind: 'start', agent: agent.name });
  try {
    const localAI = require('./local-ai');
    const r = await require('./lab-agent').runInLab({
      agent, labId, message, sessionId: st.sessions[agentId], abortController: st.ac, resolveProvider,
      onEvent: (ev) => bus.emit('lab-agent', { labId, ...ev }),
      chatTools: (opts) => localAI.chatTools({ tag: String(agent.model || '').replace(/^local:/, ''), ...opts }),
    });
    st.sessions[agentId] = r.sessionId;
    usage.record({ agentId, model: r.model, provider: r.provider, usage: r.usage, costUsd: r.costUsd || undefined });
    bus.emit('lab-agent', { labId, kind: 'done', text: r.text });
    return { text: r.text };
  } catch (err) {
    bus.emit('lab-agent', { labId, kind: 'error', text: err.message });
    throw err;
  } finally { st.ac = null; }
}
function labStop(labId) { labRuns.get(labId)?.ac?.abort(); return true; }

module.exports = {
  bus, init, flushAll, labWork, labStop,
  listAgents, listDepartments, addTerm, removeTerm, setModel, hire, updateMember, fire,
  listProjects, createProject, findProject,
  getHistory, clearHistory, chat, reask, work, reviewPR, prs, versions, codemap, setPreviewInspector, reviewProjectSecurity, review, stop, busyKeys,
  listApprovals, respondApproval,
  listTasks, createTask, updateTask, removeTask, runTask, ask, findAgent, getTask: (id) => tasks.find((x) => x.id === id) || null,
  meeting, listMeetings, meetingToTasks, reviewFolder, guideFolder,
  projectsDir: () => PROJECTS_DIR,
  usageSummary, models: () => allModels(),
  _parseActions: parseActions,
  _requestApproval: requestApproval, // 테스트용
  _companySnapshot: companySnapshot,
};
