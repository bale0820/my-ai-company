// Electron 메인 프로세스: 프로그램 창을 띄우고, 파일·AI 같은 "PC 권한이 필요한 일"을 담당한다.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { agents, findAgent, publicInfo } = require('../src/agents');
const { askLLM, resolveProvider } = require('../src/llm');
const settings = require('./settings');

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

ipcMain.handle('agents:history', (e, agentId) => history.get(agentId) || []);

ipcMain.handle('agents:chat', async (e, { agentId, message }) => {
  const agent = findAgent(agentId);
  if (!agent) throw new Error('없는 직원입니다');
  const log = history.get(agentId) || [];
  log.push({ role: 'user', content: message });
  try {
    const result = await askLLM({
      provider: agent.provider,
      model: agent.model,
      system: agent.system,
      messages: log.slice(-20),
    });
    log.push({ role: 'assistant', content: result.text });
    history.set(agentId, log);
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
