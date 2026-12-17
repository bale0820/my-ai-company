// Electron 메인 프로세스: 프로그램 창을 띄우고, 파일·AI 같은 "PC 권한이 필요한 일"을 담당한다.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { agents, findAgent, publicInfo } = require('../src/agents');
const { askLLM, resolveProvider } = require('../src/llm');
const settings = require('./settings');
const { runInProject } = require('./work');
const { randomUUID } = require('crypto');

// 회사 데이터가 저장될 폴더: 내 문서/MyAICompany/projects
const COMPANY_DIR = path.join(app.getPath('documents'), 'MyAICompany');
const PROJECTS_DIR = path.join(COMPANY_DIR, 'projects');
fs.mkdirSync(PROJECTS_DIR, { recursive: true });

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
  agents.map((a) => ({ ...publicInfo(a), activeProvider: resolveProvider(a.provider) }))
);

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
    const entry = {
      role: 'assistant',
      content: result.text || '(작업 완료)',
      meta: `${result.provider} · ${result.usage.input}/${result.usage.output} 토큰` +
        (result.provider === 'claude' && result.costUsd ? ` · $${result.costUsd.toFixed(4)}` : ''),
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
  const log = history.get(key) || [];
  log.push({ role: 'user', content: message });
  try {
    const result = await askLLM({
      provider: agent.provider,
      model: agent.model,
      system: agent.system,
      messages: log
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map(({ role, content }) => ({ role, content }))
        .slice(-20),
    });
    const meta = `${result.provider} · ${result.usage.input}/${result.usage.output} 토큰`;
    log.push({ role: 'assistant', content: result.text, meta });
    history.set(key, log);
    return result;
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
