// Electron 메인 프로세스: 프로그램 창을 띄우고, 파일·AI 같은 "PC 권한이 필요한 일"을 담당한다.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { agents, findAgent, publicInfo, setDepartments, getDepartments } = require('../src/agents');
const { DEFAULT_DEPARTMENTS } = require('../src/departments');
const { askLLM, resolveProvider, trimHistory } = require('../src/llm');
const usage = require('./usage');
const { MODEL_OPTIONS, modelLabel } = require('../src/pricing');
const settings = require('./settings');
const { runInProject } = require('./work');
const { randomUUID } = require('crypto');

// 회사 데이터가 저장될 폴더: 내 문서/MyAICompany/projects
const COMPANY_DIR = path.join(app.getPath('documents'), 'MyAICompany');
const PROJECTS_DIR = path.join(COMPANY_DIR, 'projects');
fs.mkdirSync(PROJECTS_DIR, { recursive: true });

// 부서·직원·용어집: 문서/MyAICompany/departments.json (직접 고쳐도 된다)
const DEPARTMENTS_FILE = path.join(COMPANY_DIR, 'departments.json');
function loadDepartments() {
  try {
    const list = JSON.parse(fs.readFileSync(DEPARTMENTS_FILE, 'utf8'));
    // 예전 버전 파일 업그레이드: 모델이 비어 있는 직원은 기본 모델(문서·교육·사업 = Haiku)로 채운다
    const defaults = new Map(DEFAULT_DEPARTMENTS.flatMap((d) => d.members.map((m) => [m.id, m.model])));
    let changed = false;
    for (const d of list) {
      for (const m of d.members || []) {
        if (!m.model && defaults.get(m.id)) {
          m.model = defaults.get(m.id);
          changed = true;
        }
      }
    }
    setDepartments(list);
    if (changed) saveDepartments();
  } catch {
    setDepartments(JSON.parse(JSON.stringify(DEFAULT_DEPARTMENTS)));
    saveDepartments();
  }
}
function saveDepartments() {
  fs.writeFileSync(DEPARTMENTS_FILE, JSON.stringify(getDepartments(), null, 2));
}
loadDepartments();
usage.init(COMPANY_DIR); // 인건비 기록 불러오기

// ── 인건비 ───────────────────────────────────────────────────────
// 응답 아래 표시: 연결 방식 · 모델 · 토큰 · 캐시 · 비용
function metaLine(provider, model, u, entry) {
  const parts = [`${provider} · ${modelLabel(model)}`, `입력 ${(u.input || 0) + (u.cacheWrite || 0)} / 출력 ${u.output || 0}`];
  if (u.cacheRead) parts.push(`💾 캐시 ${u.cacheRead}`);
  if (entry && usage.isApi(provider)) parts.push(`$${entry.costUsd.toFixed(4)}`);
  if (entry && !usage.isApi(provider)) parts.push(`구독 (API였다면 $${entry.costUsd.toFixed(4)})`);
  return parts.join(' · ');
}

// 이번 달 API 예산을 넘었으면 막는다 (계정 로그인 방식은 구독 한도라 제외)
function checkBudget(agent) {
  const provider = resolveProvider(agent.provider);
  const budget = Number(settings.getSettings().monthlyBudgetUsd) || 0;
  if (!usage.isApi(provider) || budget <= 0) return;
  const spent = usage.monthApiSpend();
  if (spent >= budget) {
    throw new Error(`이번 달 API 예산 $${budget}을 다 썼어요 (사용 $${spent.toFixed(2)}). 설정의 💰 인건비에서 예산을 늘리거나 Claude 계정 방식으로 바꾸세요.`);
  }
}

ipcMain.handle('usage:summary', () => ({
  ...usage.summary(),
  budgetUsd: Number(settings.getSettings().monthlyBudgetUsd) || 0,
  agents: agents.map((a) => ({ id: a.id, name: a.name, model: a.model })),
}));

ipcMain.handle('models:list', () => MODEL_OPTIONS);

// 직원별 모델 바꾸기 (departments.json에 저장)
ipcMain.handle('agents:setModel', (e, { agentId, model }) => {
  if (model && !MODEL_OPTIONS.some((m) => m.id === model)) throw new Error('알 수 없는 모델이에요');
  for (const d of getDepartments()) {
    const m = (d.members || []).find((x) => x.id === agentId);
    if (m) {
      if (model) m.model = model;
      else delete m.model; // 비우면 설정의 기본 모델 사용
      setDepartments(getDepartments());
      saveDepartments();
      return true;
    }
  }
  throw new Error('없는 직원입니다');
});

const history = new Map(); // agentId -> 대화 기록 (다음 단계에서 SQLite로 옮김)

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: 'my-ai-company',
    backgroundColor: '#14161a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, // 화면 코드가 Node에 직접 접근 못 하게 막는 보안 설정
      nodeIntegration: false,
    },
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL); // 개발 모드: 코드 고치면 화면 바로 반영
  } else {
    win.loadFile(path.join(__dirname, '..', 'renderer', 'dist', 'index.html'));
  }
}

// ── 화면(renderer)이 요청할 수 있는 기능 목록 (IPC) ──────────────────

ipcMain.handle('company:info', () => ({
  name: process.env.COMPANY_NAME || 'my-ai-company',
  dir: COMPANY_DIR,
}));

ipcMain.handle('agents:list', () =>
  agents.map((a) => ({ ...publicInfo(a), modelLabel: modelLabel(a.model), activeProvider: resolveProvider(a.provider) }))
);

// ── 부서 · 용어집 ────────────────────────────────────────────────
ipcMain.handle('departments:list', () =>
  getDepartments().map(({ id, name, icon, mission, glossary, members }) => ({
    id, name, icon, mission, glossary, memberIds: (members || []).map((m) => m.id),
  }))
);

ipcMain.handle('departments:addTerm', (e, { departmentId, term, meaning }) => {
  const dept = getDepartments().find((d) => d.id === departmentId);
  const t = String(term || '').trim();
  const m = String(meaning || '').trim();
  if (!dept) throw new Error('없는 부서예요');
  if (!t || !m) throw new Error('용어와 뜻을 모두 입력하세요');
  const existing = dept.glossary.find((g) => g.term === t);
  if (existing) existing.meaning = m;
  else dept.glossary.push({ term: t, meaning: m });
  setDepartments(getDepartments()); // 직원 프롬프트에 새 용어 반영
  saveDepartments();
  return dept.glossary;
});

ipcMain.handle('departments:removeTerm', (e, { departmentId, term }) => {
  const dept = getDepartments().find((d) => d.id === departmentId);
  if (!dept) throw new Error('없는 부서예요');
  dept.glossary = dept.glossary.filter((g) => g.term !== term);
  setDepartments(getDepartments());
  saveDepartments();
  return dept.glossary;
});

// ── 설정 ─────────────────────────────────────────────────────────
ipcMain.handle('settings:get', async () => ({
  fields: settings.fieldStatus(),
  settings: settings.getSettings(),
  claude: await settings.claudeAuthStatus(),
}));
ipcMain.handle('settings:reloadEnv', () => {
  settings.applyToProcessEnv(); // PC 환경변수를 다시 읽어온다
  return settings.fieldStatus();
});
ipcMain.handle('settings:saveValue', (e, { name, value }) => {
  settings.saveValue(name, value);
  return settings.fieldStatus();
});
ipcMain.handle('settings:set', (e, patch) => settings.setSettings(patch));
ipcMain.handle('claude:status', () => settings.claudeAuthStatus());
ipcMain.handle('claude:login', () => settings.claudeLogin());
ipcMain.handle('claude:logout', () => settings.claudeLogout());

// 대화 기록은 "직원 + 프로젝트" 단위로 따로 관리한다
const histKey = (agentId, projectName) => `${agentId}::${projectName || ''}`;
const sessions = new Map(); // histKey -> Claude 세션 ID (같은 프로젝트 대화 이어가기)
const running = new Map(); // histKey -> AbortController (작업 중지용)

ipcMain.handle('agents:history', (e, { agentId, projectName }) => history.get(histKey(agentId, projectName)) || []);

// ── 결재 ─────────────────────────────────────────────────────────
const pendingApprovals = new Map(); // id -> { resolve, request }

function requestApproval(sender, request) {
  const id = randomUUID();
  const full = { id, createdAt: Date.now(), ...request };
  return new Promise((resolve) => {
    pendingApprovals.set(id, { resolve, request: full });
    sender.send('approval:request', full);
  });
}

ipcMain.handle('approval:respond', (e, { id, approved, reason }) => {
  const p = pendingApprovals.get(id);
  if (!p) return false;
  pendingApprovals.delete(id);
  p.resolve({ approved: !!approved, reason: reason || '' });
  return true;
});

ipcMain.handle('approval:list', () => [...pendingApprovals.values()].map((p) => p.request));

// 작업 중지: 결재 대기 중인 것도 모두 반려 처리
ipcMain.handle('agents:stop', (e, { agentId, projectName }) => {
  const key = histKey(agentId, projectName);
  for (const [id, p] of pendingApprovals) {
    if (p.request.key === key) {
      pendingApprovals.delete(id);
      p.resolve({ approved: false, reason: '작업 중지' });
    }
  }
  running.get(key)?.abort();
  return true;
});

// ── 프로젝트에서 일하기 ──────────────────────────────────────────
ipcMain.handle('agents:work', async (e, { agentId, projectName, message }) => {
  const agent = findAgent(agentId);
  if (!agent) throw new Error('없는 직원입니다');
  const project = findProject(projectName);
  const key = histKey(agentId, projectName);
  if (running.has(key)) throw new Error('이미 이 프로젝트에서 작업 중이에요');
  checkBudget(agent);

  const log = history.get(key) || [];
  history.set(key, log);
  log.push({ role: 'user', content: message });

  const sender = e.sender;
  const push = (entry) => {
    log.push(entry);
    sender.send('agents:event', { agentId, projectName, entry });
  };

  const abortController = new AbortController();
  running.set(key, abortController);
  try {
    const result = await runInProject({
      agent,
      project,
      message,
      sessionId: sessions.get(key),
      abortController,
      onEvent: (ev) => push(ev.kind === 'activity' ? { role: 'activity', content: ev.text } : { role: 'note', content: ev.text }),
      requestApproval: (req) =>
        requestApproval(sender, { ...req, key, agentId, agentName: agent.name, projectName }),
    });
    if (result.sessionId) sessions.set(key, result.sessionId);
    const rec = usage.record({ agentId, model: result.model, provider: result.provider, usage: result.usage, costUsd: result.costUsd || undefined });
    const entry = {
      role: 'assistant',
      content: result.text || '(작업 완료)',
      meta: metaLine(result.provider, result.model, result.usage, rec),
    };
    log.push(entry);
    return entry;
  } catch (err) {
    const entry = { role: 'assistant', content: '⚠️ ' + (abortController.signal.aborted ? '작업을 중지했어요' : err.message) };
    log.push(entry);
    return entry;
  } finally {
    running.delete(key);
  }
});

function findProject(name) {
  const dir = path.join(PROJECTS_DIR, String(name || ''));
  if (!name || path.dirname(dir) !== PROJECTS_DIR || !fs.existsSync(dir)) throw new Error('없는 프로젝트예요');
  return { name, path: dir };
}

ipcMain.handle('agents:chat', async (e, { agentId, message }) => {
  const agent = findAgent(agentId);
  if (!agent) throw new Error('없는 직원입니다');
  const key = histKey(agentId, '');
  checkBudget(agent);
  const log = history.get(key) || [];
  log.push({ role: 'user', content: message });
  try {
    const result = await askLLM({
      provider: agent.provider,
      model: agent.model,
      system: agent.system,
      // 최근 10개만 보낸다 (오래된 대화까지 매번 보내면 입력 토큰이 계속 쌓인다)
      messages: trimHistory(
        log.filter((m) => m.role === 'user' || m.role === 'assistant').map(({ role, content }) => ({ role, content })),
        10
      ),
      maxTokens: 1024, // 답변 길이 상한
    });
    const rec = usage.record({ agentId, model: result.model, provider: result.provider, usage: result.usage });
    const meta = metaLine(result.provider, result.model, result.usage, rec);
    log.push({ role: 'assistant', content: result.text, meta });
    history.set(key, log);
    return { ...result, meta };
  } catch (err) {
    log.pop();
    throw err;
  }
});

ipcMain.handle('projects:list', () =>
  fs
    .readdirSync(PROJECTS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const full = path.join(PROJECTS_DIR, d.name);
      return { name: d.name, path: full, createdAt: fs.statSync(full).birthtimeMs };
    })
    .sort((a, b) => b.createdAt - a.createdAt)
);

ipcMain.handle('projects:create', (e, rawName) => {
  // 폴더 이름으로 쓸 수 없는 문자 제거 (보안: ../ 같은 경로 조작 방지)
  const name = String(rawName || '').trim().replace(/[\\/:*?"<>|.]+/g, '-').slice(0, 50);
  if (!name) throw new Error('프로젝트 이름을 입력하세요');
  const dir = path.join(PROJECTS_DIR, name);
  if (fs.existsSync(dir)) throw new Error('같은 이름의 프로젝트가 있어요');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'README.md'), `# ${name}\n\nmy-ai-company에서 만든 프로젝트\n`);
  // 직원이 거대한 폴더를 읽지 않도록 기본 .gitignore (토큰 절약 + Git 정리)
  fs.writeFileSync(path.join(dir, '.gitignore'), ['node_modules/', 'dist/', 'build/', '.env', 'coverage/', '__pycache__/', '.venv/', ''].join('\n'));
  return { name, path: dir };
});

app.whenReady().then(async () => {
  settings.applyToProcessEnv(); // 앱 저장 값 + PC 환경변수 불러오기
  await settings.claudeAuthStatus(); // Claude 계정 로그인 여부 확인
  createWindow();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
