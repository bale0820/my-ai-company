// Electron 메인 프로세스: 프로그램 창, 화면 ↔ 회사 로직(IPC) 연결, 폰 리모컨 서버 관리
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const company = require('./company');
const settings = require('./settings');
const remote = require('./remote');
const codexEngine = require('./codex-engine');
const market = require('./market');
const runtimes = require('./runtimes');
const updater = require('./updater');

const COMPANY_DIR = path.join(app.getPath('documents'), 'MyAICompany');

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1000,
    minHeight: 640,
    title: 'my-ai-company',
    backgroundColor: '#14161a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, // 화면 코드가 Node에 직접 접근 못 하게 막는 보안 설정
      nodeIntegration: false,
    },
  });
  // 🎙️ 마이크: 회사 화면(이 창)에서만 허용. 마켓 앱 창(partition 'market-apps')은 따로라 허용 안 됨
  const own = (url) => url.startsWith('file://') || (process.env.VITE_DEV_SERVER_URL && url.startsWith(process.env.VITE_DEV_SERVER_URL));
  win.webContents.session.setPermissionRequestHandler((wc, permission, cb, details) => {
    cb(permission === 'media' && wc === win.webContents && own(details.requestingUrl || wc.getURL()) && (details.mediaTypes || ['audio']).every((t) => t === 'audio'));
  });
  win.webContents.session.setPermissionCheckHandler((wc, permission) => permission === 'media' && wc === win.webContents);
  if (process.env.VITE_DEV_SERVER_URL) win.loadURL(process.env.VITE_DEV_SERVER_URL);
  else win.loadFile(path.join(__dirname, '..', 'renderer', 'dist', 'index.html'));
  return win;
}

// 회사 이벤트 → 모든 창에 전달 (폰 리모컨은 remote.js가 따로 구독)
function broadcast(channel, data) {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, data);
}
const EVENTS = ['autotrade-changed', 'autotrade-notice', 'papertrade-changed', 'lab-changed', 'lab-log', 'lab-agent', 'homeserver-changed', 'homeserver-log', 'trainer-changed', 'trainer-progress', 'datastore-changed', 'datastore-progress', 'secret-changed', 'autopilot-changed', 'autopilot-report', 'pr-changed', 'sync-changed', 'sync-notice', 'portal-host', 'customers-changed', 'customer-notice', 'work-done', 'failover', 'unity-install', 'maker-changed', 'game-progress', 'voice-pull', 'loops-changed', 'loop-report', 'voice-hotkey', 'local-engine', 'versions-changed', 'knowledge-changed', 'models-changed', 'local-pull', 'agent-event', 'approval-request', 'approval-resolved', 'busy-changed', 'tasks-changed', 'meeting-progress', 'agents-changed', 'projects-changed'];
for (const ev of EVENTS) company.bus.on(ev, (data) => broadcast('company:' + ev, data));

// IPC 등록 도우미: 화면에서 window.company.xxx() 로 부른다
const handle = (channel, fn) => ipcMain.handle(channel, (e, args = {}) => fn(args));

// 회사 정보
handle('company:info', () => ({ name: process.env.COMPANY_NAME || 'my-ai-company', dir: COMPANY_DIR, version: app.getVersion() }));

// 부서 · 직원
handle('agents:list', () => company.listAgents());
handle('departments:list', () => company.listDepartments());
handle('departments:addTerm', ({ departmentId, term, meaning }) => company.addTerm(departmentId, term, meaning));
handle('departments:removeTerm', ({ departmentId, term }) => company.removeTerm(departmentId, term));
// 👀 미리보기 눈: 프로젝트를 (안 켜져 있으면 켜서) 보이지 않는 창으로 열고 점검
const previewCheck = require('./preview-check');
const secscan = require('./secscan');
// 웹이면 브라우저로, 창 프로그램이면 새로 뜬 창을 캡처 (🖥️ app-check)
const appCheck = require('./app-check');
async function previewFor(projectName) {
  const id = 'p:' + projectName;
  let info = market.appInfo(id);
  const web = async (url) => {
    const r = await previewCheck.inspect(url);
    return { report: { kind: 'web', ...r }, text: previewCheck.reportText(r), image: r.screenshot };
  };
  if (info.running?.url) return web(info.running.url);
  // 창 프로그램은 "실행 전 창 목록"이 있어야 새 창을 찾을 수 있어서, 켜져 있으면 다시 켠다
  if (info.running) { await market.stop(id); await new Promise((r) => setTimeout(r, 800)); }
  const opt = info.runOptions?.[0];
  if (!opt) throw new Error('실행할 방법을 못 찾았어요 (index.html, package.json의 start, main.py, .exe 등이 필요해요)');
  const before = new Set((await appCheck.listWindows().catch(() => [])).map((w) => w.id));
  await market.start(id, opt.id);
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) {
    info = market.appInfo(id);
    if (info.running?.url) return web(info.running.url);
    if (!info.running) break; // 꺼짐 → 아래에서 로그로 보고
    const fresh = (await appCheck.listWindows().catch(() => [])).filter((w) => !before.has(w.id) && w.name);
    if (fresh.length) break;
    await new Promise((r) => setTimeout(r, 700));
  }
  const r = await appCheck.inspectStarted({ before, isAlive: () => !!market.appInfo(id).running, getLogs: () => market.getLogs(id) || [], label: `${projectName} (${opt.label})`, waitMs: 1500 });
  if (!r.windowFound && !r.exited) r.note = '창도 웹 주소도 없는 프로그램이에요 (명령줄 프로그램이면 로그만 확인해요)';
  return { report: r, text: appCheck.reportText(r), image: r.screenshot };
}
handle('preview:check', async ({ projectName }) => {
  const p = await previewFor(projectName);
  return { ...p.report, text: p.text };
});
// 화면을 보여 주고 직원에게 묻기 (Claude·GPT는 스크린샷을 봄)
handle('preview:ask', async ({ projectName, agentId, question }) => {
  const p = await previewFor(projectName);
  return company.chat(agentId, question || '이 화면에서 이상한 점이나 고칠 점을 알려 줘.', { image: p.image, context: `[👀 ${projectName} 실행 화면 점검 결과]\n${p.text}` });
});
// 🛡️ 보안 점검
handle('sec:scan', async ({ projectName }) => {
  const p = company.findProject(projectName);
  const r = await secscan.scan(p.path, { npm: require('./runtimes').npmRunner() });
  return { ...r, text: secscan.reportText(r) };
});
handle('sec:review', ({ projectName, ruleReport }) => company.reviewProjectSecurity(projectName, ruleReport));

// 🎮 게임 스튜디오 (Unity 따라 하기)
const game = require('./game');
let guideWin = null;
// 항상 위에 떠 있는 작은 가이드 창: Unity 옆에 두고 단계를 따라 한다
function openGuide() {
  if (guideWin && !guideWin.isDestroyed()) { guideWin.show(); guideWin.focus(); return true; }
  const { screen } = require('electron');
  const wa = screen.getPrimaryDisplay().workArea;
  guideWin = new BrowserWindow({
    width: 420, height: Math.min(720, wa.height - 40), x: wa.x + wa.width - 440, y: wa.y + 20,
    minWidth: 340, minHeight: 360, alwaysOnTop: true, title: '🎮 따라 하기', backgroundColor: '#14161a',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  guideWin.setAlwaysOnTop(true, 'floating');
  guideWin.setMenuBarVisibility(false);
  if (process.env.VITE_DEV_SERVER_URL) guideWin.loadURL(process.env.VITE_DEV_SERVER_URL + '#guide');
  else guideWin.loadFile(path.join(__dirname, '..', 'renderer', 'dist', 'index.html'), { hash: 'guide' });
  guideWin.on('closed', () => { guideWin = null; });
  return true;
}
// 📸 지금 화면 찍기 (가이드 창은 잠깐 숨겨서 Unity 화면만)
async function captureScreen() {
  const { desktopCapturer, screen } = require('electron');
  const hadGuide = guideWin && !guideWin.isDestroyed() && guideWin.isVisible();
  if (hadGuide) { guideWin.hide(); await new Promise((r) => setTimeout(r, 250)); }
  try {
    const d = screen.getPrimaryDisplay();
    const scale = Math.min(1, 1600 / d.size.width);
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(d.size.width * scale), height: Math.round(d.size.height * scale) } });
    const src = sources.find((s) => String(s.display_id) === String(d.id)) || sources[0];
    if (!src) throw new Error('화면을 찍지 못했어요');
    return { mediaType: 'image/jpeg', base64: src.thumbnail.toJPEG(72).toString('base64') };
  } finally {
    if (hadGuide) guideWin.showInactive();
  }
}
const maker = require('./game/maker');
// ✨ 프롬프트 다듬기 · 🧩 코드 조각 수정
const promptTools = require('./prompt-tools');
handle('prompt:enhance', (o) => promptTools.enhance(o));
handle('prompt:editSnippet', (o) => promptTools.editSnippet(o));
handle('maker:getConfig', ({ id, projectName }) => maker.getConfig(id, projectName));
handle('maker:setConfig', ({ id, projectName, values }) => maker.setConfig(id, projectName, values));
handle('maker:resetConfig', ({ id, projectName }) => maker.resetConfig(id, projectName));
handle('maker:listFiles', ({ id, projectName }) => maker.listFiles(id, projectName));
handle('maker:readFile', ({ id, projectName, rel }) => maker.readFile(id, projectName, rel));
handle('maker:writeFile', ({ id, projectName, rel, text }) => maker.writeFile(id, projectName, rel, text));
handle('maker:list', () => maker.list());
handle('maker:create', (spec) => maker.create(spec));
handle('maker:plan', ({ id, image }) => maker.plan(id, image || null));
handle('maker:interview', ({ id, image }) => maker.interview(id, image || null));
handle('maker:answer', ({ id, answers, image }) => maker.answer(id, answers, image || null));
handle('maker:updateDesign', ({ id, design }) => maker.updateDesign(id, design));
handle('maker:build', ({ id }) => maker.build(id));
handle('maker:rebuild', ({ id, projectName }) => maker.rebuild(id, projectName));
handle('maker:revise', ({ id, projectName, request }) => maker.revise(id, projectName, request));
handle('maker:play', ({ id, projectName }) => maker.play(id, projectName));
handle('maker:open', ({ id, projectName }) => maker.openInUnity(id, projectName));
handle('maker:cancel', ({ id }) => maker.cancel(id));
handle('maker:remove', ({ id }) => maker.remove(id));
handle('maker:playtest', ({ id, projectName }) => maker.playtest(id, projectName));
handle('maker:shot', ({ id, projectName }) => maker.shot(id, projectName));
handle('maker:askScreen', ({ id, projectName, question }) => maker.askScreen(id, projectName, question));
// 🧩 Unity 원클릭 설치 (Unity CLI)
const unityCli = require('./game/unity-cli');
handle('unityCli:status', () => unityCli.status());
handle('unityCli:installCli', () => unityCli.installCli());
handle('unityCli:login', () => unityCli.login());
handle('unityCli:installEditor', ({ version }) => {
  unityCli.installEditor(version || 'lts').then(() => { try { company.bus.emit('game-progress', game.check(game.list().find((t) => t.started)?.id || 'physics-lab')); } catch {} });
  return { started: true };
});
handle('unityCli:cancel', () => unityCli.cancel());
handle('game:list', () => game.list());
handle('game:start', ({ id }) => game.start(id));
handle('game:check', ({ id }) => game.check(id));
handle('game:markDone', ({ id, stepId }) => game.markDone(id, stepId));
handle('game:reset', ({ id }) => game.reset(id));
handle('game:action', ({ id, name }) => game.action(id, name));
handle('game:ask', async ({ id, question, screenshot }) => game.ask(id, question, screenshot ? await captureScreen() : null));
handle('game:openGuide', () => openGuide());
handle('game:openFolder', ({ id }) => shell.openPath(game.check(id).tutorial.projectDir));

// 🎙️ 음성 비서
// Ctrl+Shift+Space: 어디서든 눌러서 한비서에게 말하기
const HOTKEY = 'CommandOrControl+Shift+Space';
function syncHotkey() {
  const { globalShortcut } = require('electron');
  globalShortcut.unregister(HOTKEY);
  if (!settings.getSettings().voiceHotkey) return;
  globalShortcut.register(HOTKEY, () => {
    const w = BrowserWindow.getAllWindows()[0];
    if (w) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); }
    company.bus.emit('voice-hotkey');
  });
}
app.on('will-quit', () => require('electron').globalShortcut.unregisterAll());
const voice = require('./voice');
handle('voice:status', () => voice.status());
handle('voice:pull', ({ id }) => voice.pullModel(id));
handle('voice:cancel', ({ id }) => voice.cancel(id));
handle('voice:remove', ({ id }) => voice.removeModel(id));
handle('voice:transcribe', ({ wav }) => voice.transcribe(wav, settings.getSettings().voiceModel));

// ⏰ 예약·반복 작업
const loops = require('./loops');
handle('loops:list', () => loops.list());
handle('loops:create', (spec) => loops.create(spec));
handle('loops:update', ({ id, patch }) => loops.update(id, patch));
handle('loops:remove', ({ id }) => loops.remove(id));
handle('loops:runNow', ({ id }) => loops.runNow(id));

// 🗺️ 코드 지도
handle('codemap:info', ({ projectName }) => company.codemap.info(company.findProject(projectName)));

// 🕰️ 버전 기록
handle('versions:list', async ({ projectName }) => {
  const p = company.findProject(projectName);
  return { commits: await company.versions.list(p), pending: await company.versions.pending(p) };
});
handle('versions:changes', ({ projectName, sha }) => company.versions.changes(company.findProject(projectName), sha));
handle('versions:snapshot', async ({ projectName }) => {
  const r = await company.versions.snapshot(company.findProject(projectName), '💾 직접 저장');
  company.bus.emit('versions-changed', { projectName });
  return r;
});
handle('versions:restore', async ({ projectName, sha }) => {
  const r = await company.versions.restore(company.findProject(projectName), sha);
  company.bus.emit('versions-changed', { projectName });
  try {
    const run = market.appInfo('p:' + projectName).running; // 실행 중이면 미리보기 새로고침
    if (run?.url) market.bus.emit('app-reload', { id: 'p:' + projectName, url: run.url });
  } catch {}
  return r;
});
handle('agents:reask', ({ agentId }) => company.reask(agentId));
handle('agents:setModel', ({ agentId, model }) => company.setModel(agentId, model));
handle('agents:hire', (args) => company.hire(args));
handle('agents:update', ({ agentId, patch }) => company.updateMember(agentId, patch));
handle('agents:fire', ({ agentId }) => company.fire(agentId));
handle('models:list', () => company.models());

// 프로젝트
handle('projects:list', () => company.listProjects());
handle('projects:create', ({ name }) => company.createProject(name));

// 대화 · 작업
handle('agents:history', ({ agentId, projectName }) => company.getHistory(agentId, projectName));
handle('agents:clearHistory', ({ agentId, projectName }) => company.clearHistory(agentId, projectName));
handle('agents:chat', ({ agentId, message }) => company.chat(agentId, message));
handle('agents:work', ({ agentId, projectName, message }) => company.work(agentId, projectName, message).then((r) => r.entry));
handle('agents:stop', ({ agentId, projectName }) => company.stop(agentId, projectName));
handle('agents:busy', () => company.busyKeys());

// 결재
handle('approval:list', () => company.listApprovals());
handle('approval:respond', ({ id, approved, reason }) => company.respondApproval(id, approved, reason));

// 작업 보드
handle('tasks:list', ({ project }) => company.listTasks(project));
handle('tasks:create', (args) => company.createTask(args));
handle('tasks:update', ({ id, patch }) => company.updateTask(id, patch));
handle('tasks:remove', ({ id }) => company.removeTask(id));
handle('tasks:run', ({ id }) => company.runTask(id));

// 부서 회의
handle('meetings:list', () => company.listMeetings());
handle('meetings:start', (args) => company.meeting(args));
handle('meetings:toTasks', ({ meetingId, project }) => company.meetingToTasks(meetingId, project));

// 인건비
handle('usage:summary', () => company.usageSummary());

// 설정
handle('settings:get', async () => ({
  fields: settings.fieldStatus(),
  settings: settings.getSettings(),
  claude: await settings.claudeAuthStatus(),
}));
handle('settings:reloadEnv', () => {
  settings.applyToProcessEnv();
  return settings.fieldStatus();
});
handle('settings:saveValue', ({ name, value }) => {
  settings.saveValue(name, value);
  return settings.fieldStatus();
});
handle('settings:set', (patch) => {
  const next = settings.setSettings(patch);
  syncRemote();
  require('./local-ai').publish(); // 사내 AI 주소·기본 모델 반영
  syncHotkey();
  company.bus.emit('agents-changed'); // 연결 방식이 바뀌면 직원 표시 갱신
  return next;
});
handle('claude:status', async () => {
  const st = await settings.claudeAuthStatus();
  company.bus.emit('agents-changed'); // 직원 책상의 연결 표시 갱신
  return st;
});
handle('claude:login', () => settings.claudeLogin());
handle('claude:logout', () => settings.claudeLogout());

// GPT 엔진 (Codex) · ChatGPT 로그인
handle('gpt:engine', () => codexEngine.engineStatus());
handle('gpt:install', () => codexEngine.installEngine((st) => broadcast('company:gpt-engine', st)).then(async (st) => {
  await codexEngine.authStatus();
  return st;
}));
handle('gpt:status', async () => {
  const st = await codexEngine.authStatus();
  broadcast('company:agents-changed'); // 직원 연결 표시 갱신
  return st;
});
handle('gpt:login', () => codexEngine.login());
handle('gpt:logout', () => codexEngine.logout());

// 🏠 사내 AI (내장 엔진·다른 PC) · 📚 지식 창고
const localAi = require('./local-ai');
const knowledge = require('./knowledge');
handle('local:status', () => localAi.status());
handle('local:pull', ({ model }) => localAi.pull(model));
handle('local:cancelPull', ({ model }) => localAi.cancelPull(model));
handle('local:remove', ({ model }) => localAi.remove(model));
handle('local:share', ({ on }) => localAi.share(on));
handle('local:logs', () => localAi.engineLogs());
// 내장 엔진에 필요한 Visual C++ 런타임 설치 (보이는 창에서 winget 실행)
handle('local:vcredist', () => {
  if (process.platform !== 'win32') return { opened: false };
  require('child_process').spawn('cmd.exe', ['/c', 'start', '"Visual C++ 런타임 설치"', 'cmd', '/k', 'winget install --id Microsoft.VCRedist.2015+.x64 -e --accept-package-agreements && echo. && echo 설치가 끝났어요. 이 창을 닫고 다시 시도하세요.'], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
  return { opened: true };
});
handle('knowledge:list', ({ query } = {}) => knowledge.list(query));
handle('knowledge:add', async ({ text, source, agentName }) => {
  const e = await knowledge.add({ text, source, agentName });
  company.bus.emit('knowledge-changed');
  return e;
});
handle('knowledge:addDocument', async ({ name, text }) => {
  const r = await knowledge.addDocument({ name, text });
  company.bus.emit('knowledge-changed');
  return r;
});
handle('knowledge:remove', ({ id }) => {
  knowledge.remove(id);
  company.bus.emit('knowledge-changed');
  return true;
});
handle('knowledge:reindex', () => knowledge.reindex());

// 🧰 앱 마켓
for (const ev of ['install-progress', 'apps-changed', 'app-log', 'app-url', 'app-stopped', 'app-reload']) market.bus.on(ev, (d) => broadcast('market:' + ev, d));
const ghToken = () => process.env.GITHUB_TOKEN || undefined;
handle('market:categories', () => market.CATEGORIES);
handle('market:search', ({ q, category, page }) => market.search({ q, category, page, token: ghToken() }));
handle('market:install', ({ fullName, hint }) => market.install(fullName, { token: ghToken(), hint }));
handle('market:list', () => market.listApps());
handle('market:remove', ({ id }) => market.remove(id));
handle('market:info', ({ id }) => market.appInfo(id)); // 프로젝트('p:이름')도 지원
handle('market:start', ({ id, option, custom }) => market.start(id, option, { custom }));
handle('market:terminal', ({ id, option, custom }) => market.terminalCommand(id, option, { custom }));
handle('market:requirements', async ({ id }) => {
  const a = market.appInfo(id);
  return runtimes.checkTools(a.needs || []);
});
handle('market:guide', async ({ id }) => {
  const a = market.appInfo(id);
  const tools = await runtimes.checkTools([...(a.needs || []), 'git']);
  const guide = await company.guideFolder({ name: a.name || id, path: a.dir }, { tools });
  market.saveGuide(id, guide);
  return guide;
});
handle('market:releases', ({ fullName }) => market.releases(fullName, { token: ghToken() }));
handle('market:downloadRelease', ({ fullName, asset, hint }) => market.downloadRelease(fullName, asset, { hint }));
// 받은 설치 파일 / 프로그램 실행 (.exe는 Windows가 직접 실행, 처음엔 SmartScreen 경고가 뜰 수 있음)
handle('market:launch', async ({ id, file }) => {
  const full = market.resolveInApp(id, file);
  const err = await shell.openPath(full);
  if (err) throw new Error(err);
  return true;
});
// 부족한 도구 설치: winget 명령을 보이는 터미널 창에서 실행 (사용자가 직접 보고 확인)
handle('market:installTool', ({ toolId }) => {
  const t = runtimes.TOOLS[toolId];
  if (!t?.winget) throw new Error('자동 설치를 지원하지 않는 도구예요');
  if (process.platform !== 'win32') return { opened: false, url: t.url };
  require('child_process').spawn('cmd.exe', ['/c', 'start', `"${t.label} 설치"`, 'cmd', '/k', `winget install --id ${t.winget} -e --accept-package-agreements && echo. && echo 설치가 끝났어요. 이 창을 닫고 My AI Company에서 [다시 확인]을 누르세요.`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
  return { opened: true };
});
handle('market:stop', ({ id }) => market.stop(id));
handle('market:logs', ({ id }) => market.getLogs(id));
handle('market:toProject', ({ id }) => {
  const p = market.copyToProject(id, company.projectsDir());
  company.bus.emit('projects-changed');
  return p;
});
handle('market:review', async ({ id }) => {
  const a = market.appInfo(id);
  const review = await company.reviewFolder({ name: a.name || id, path: a.dir });
  market.saveReview(id, review);
  return review;
});
handle('market:openFolder', ({ id }) => shell.openPath(market.appInfo(id).dir));
handle('market:openUrl', ({ url, title }) => openAppWindow(url, title));
handle('market:openExternal', ({ url }) => /^https:\/\/[\w.-]+\//.test(String(url)) && shell.openExternal(url));

// 받은 앱을 띄우는 창: 격리(sandbox) · Node 접근 차단 · 다른 사이트로 이동하면 기본 브라우저로
const appWindows = new Map();
function openAppWindow(url, title = '앱') {
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url + (url.endsWith('/') ? '' : '/'))) throw new Error('내 PC에서 실행 중인 앱만 열 수 있어요');
  const existing = appWindows.get(url);
  if (existing && !existing.isDestroyed()) return existing.focus();
  const win = new BrowserWindow({
    width: 1100,
    height: 760,
    title: `🧰 ${title}`,
    backgroundColor: '#ffffff',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'market-apps' },
  });
  const origin = new URL(url).origin;
  win.webContents.setWindowOpenHandler(({ url: u }) => {
    if (/^https?:\/\//.test(u)) shell.openExternal(u);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, u) => {
    if (new URL(u).origin !== origin) {
      e.preventDefault();
      if (/^https?:\/\//.test(u)) shell.openExternal(u);
    }
  });
  win.setMenuBarVisibility(false);
  win.loadURL(url);
  appWindows.set(url, win);
  win.on('closed', () => appWindows.delete(url));
  return true;
}
// 파일이 바뀌면 열린 미리보기 창 새로고침
market.bus.on('app-reload', ({ url }) => {
  const win = appWindows.get(url);
  if (win && !win.isDestroyed()) win.webContents.reloadIgnoringCache();
});
market.bus.on('app-url', ({ id, url }) => {
  try {
    openAppWindow(url, market.appInfo(id).name);
  } catch {
    /* 창은 화면에서 다시 열 수 있다 */
  }
});

// 🔄 자동 업데이트
handle('update:status', () => updater.status());
handle('update:check', () => updater.check());
handle('update:download', () => updater.download());

// 🤝 고객팀 (고객 포털 서버 연결)
const customers = require('./customers');
const portalHost = require('./portal-host');
// 설치된 프로그램에서는 app.asar 밖(app.asar.unpacked)에 있어야 외부 Node가 읽을 수 있다
const PORTAL_DIR = path.join(__dirname, '..', 'portal').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
handle('ph:status', () => portalHost.status());
handle('ph:start', () => portalHost.start());
handle('ph:stop', () => portalHost.stop());
handle('ph:restart', () => portalHost.restart());
// 내 포털 주소만 기본 브라우저로 연다
handle('ph:open', () => { const h = portalHost.status(); if (h.running) shell.openExternal(h.publicUrl || h.localUrl); return true; });
const { dialog } = require('electron');
// HTML → PDF (보이지 않는 창에서 인쇄)
async function renderPdf(html) {
  const tmp = path.join(app.getPath('temp'), `myco-doc-${process.pid}-${Date.now()}.html`);
  fs.writeFileSync(tmp, html);
  const w = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } });
  try {
    await w.loadFile(tmp);
    return await w.webContents.printToPDF({
      pageSize: 'A4', printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true,
      headerTemplate: '<div></div>',
      footerTemplate: '<div style="font-size:7.5pt;color:#7a8394;width:100%;padding:0 16mm;display:flex;justify-content:space-between"><span class="title"></span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>',
    });
  } finally {
    w.destroy();
    fs.rm(tmp, { force: true }, () => {});
  }
}
const custDir = () => path.join(COMPANY_DIR, 'customers');
const insideCustDir = (p) => { const full = path.resolve(String(p || '')); return full.startsWith(custDir() + path.sep) ? full : null; };
handle('cust:summary', () => customers.summary());
handle('cust:sync', () => customers.sync());
handle('cust:test', () => customers.testConnection());
handle('cust:list', () => customers.list());
handle('cust:get', ({ id }) => customers.get(id));
handle('cust:triage', ({ id }) => customers.triage(id));
handle('cust:draftReply', ({ id, hint }) => customers.draftReply(id, hint));
handle('cust:saveDraft', ({ id, draft }) => customers.saveDraft(id, draft));
handle('cust:send', ({ id, body, kind }) => customers.send(id, { body, kind }));
handle('cust:setStatus', ({ id, status, note }) => customers.setStatus(id, status, note));
handle('cust:makeSpec', ({ id, note }) => customers.makeSpec(id, { note }));
handle('cust:makeQuote', ({ id, note }) => customers.makeQuote(id, { note }));
handle('cust:sendDoc', ({ id, docId, message }) => customers.sendDoc(id, docId, { message }));
handle('cust:approve', ({ id, agentId, start, projectName, force }) => customers.approveAndAssign(id, { agentId, start, projectName, force }));
handle('cust:demo', async ({ id, message, pick }) => {
  let files = [];
  if (pick) {
    const r = await dialog.showOpenDialog(BrowserWindow.getAllWindows()[0], { title: '시연 자료 고르기 (사진·영상·문서)', properties: ['openFile', 'multiSelections'] });
    if (r.canceled) return false;
    files = r.filePaths;
  }
  return customers.demo(id, { message, files });
});
handle('cust:deliver', async ({ id, notes }) => {
  const r = await dialog.showOpenDialog(BrowserWindow.getAllWindows()[0], { title: '납품할 결과물 고르기 (zip 권장)', properties: ['openFile', 'multiSelections'] });
  if (r.canceled) return false;
  return customers.deliver(id, { files: r.filePaths, notes: notes || [] });
});
handle('cust:openDoc', async ({ file }) => {
  const full = insideCustDir(file);
  if (!full) throw new Error('열 수 없는 파일이에요');
  const err = await shell.openPath(full);
  if (err) throw new Error(err);
  return true;
});
handle('cust:openFile', async ({ id, fileId, name }) => {
  const file = await customers.downloadFile(id, fileId, name);
  // 고객이 올린 파일은 바로 실행하지 않고 폴더에서 보여 준다 (안전)
  shell.showItemInFolder(file);
  return file;
});
handle('cust:invites', () => customers.invites());
handle('cust:createInvite', ({ note, days }) => customers.createInvite(note, days));
handle('cust:customers', () => customers.customers());
handle('cust:disable', ({ customerId, disabled }) => customers.disableCustomer(customerId, disabled));
handle('cust:exportServer', async ({ portalName, newToken }) => {
  const r = await dialog.showSaveDialog(BrowserWindow.getAllWindows()[0], { title: '서버 설치 파일 저장', defaultPath: path.join(app.getPath('downloads'), 'myco-portal.zip'), filters: [{ name: 'zip', extensions: ['zip'] }] });
  if (r.canceled) return null;
  const out = customers.exportServer(r.filePath, { portalName, newToken });
  shell.showItemInFolder(out.file);
  return out;
});
handle('cust:configChanged', () => { customers.setUrlChanged(); return customers.summary(); });
// 🔗 연결 코드: 붙여 넣으면 서버 주소·관리자 토큰을 저장하고 바로 연결 확인
async function applyConnectCode(code, urlOverride) {
  const c = require('./connectcode').decode(code);
  if (urlOverride) c.url = urlOverride;
  settings.setSettings({ portalMode: 'remote', portalUrl: c.url });
  settings.saveValue('MYCO_PORTAL_TOKEN', c.token);
  customers.setUrlChanged();
  let test = null;
  let error = '';
  try { test = await customers.testConnection(); } catch (err) { error = err.message; }
  return { ok: !!test, url: c.url, name: c.name, insecure: c.insecure && !urlOverride, test, error };
}
handle('cust:applyCode', ({ code }) => applyConnectCode(code));

// 📊 주식 자동매매 (한국투자증권) — 비밀 정보는 별도 파일에 암호화, process.env·화면·AI로 안 나감
const autotrade = require('./autotrade');
const tradingSecrets = (() => {
  const { safeStorage } = require('electron');
  const f = () => path.join(app.getPath('userData'), 'trading-secrets.json');
  const read = () => { try { return JSON.parse(fs.readFileSync(f(), 'utf8')); } catch { return {}; } };
  return {
    get(mode) {
      const v = read()[mode];
      if (!v) return null;
      try { return JSON.parse(v.enc ? safeStorage.decryptString(Buffer.from(v.value, 'base64')) : v.value); } catch { return null; }
    },
    set(mode, val) {
      const all = read();
      if (!val) delete all[mode];
      else {
        const txt = JSON.stringify(val);
        all[mode] = safeStorage.isEncryptionAvailable() ? { enc: true, value: safeStorage.encryptString(txt).toString('base64') } : { enc: false, value: txt };
      }
      fs.writeFileSync(f(), JSON.stringify(all), { mode: 0o600 });
    },
    status(mode) {
      const v = this.get(mode);
      return { saved: !!v?.appkey, account: v?.account ? String(v.account).replace(/^(\d{2})\d{4}(\d{2})/, '$1****$2') : '', encrypted: !!read()[mode]?.enc };
    },
  };
})();
handle('at:summary', () => autotrade.summary());
handle('at:start', (o) => autotrade.start(o || {}));
handle('at:stop', () => autotrade.stop());
handle('at:run', () => autotrade.runOnce({ force: true }));
handle('at:test', ({ mode }) => autotrade.test(mode));
handle('at:saveSecrets', ({ mode, appkey, appsecret, account }) => autotrade.saveSecrets(mode, { appkey, appsecret, account }));
handle('at:clearSecrets', ({ mode }) => autotrade.clearSecrets(mode));
handle('at:config', (p) => autotrade.setConfig(p || {}));
handle('at:clearHalt', () => autotrade.clearHalt());
handle('at:saveRule', ({ rule }) => autotrade.saveRule(rule));
handle('at:deleteRule', ({ id }) => autotrade.deleteRule(id));
handle('at:selectRule', ({ id }) => autotrade.selectRule(id));
handle('at:ruleFromText', ({ text, agentId }) => autotrade.ruleFromText(text, agentId));
handle('at:backtest', (o) => autotrade.runBacktest(o || {}));

// 📈 모의투자 (실제 시세 · 가상 계좌 · 실제 주문 없음)
const papertrade = require('./papertrade');
handle('pt:summary', () => papertrade.summary());
handle('pt:start', () => papertrade.start());
handle('pt:stop', () => papertrade.stop());
handle('pt:tick', async () => { await papertrade.tick(); return papertrade.summary(); });
handle('pt:add', ({ deptId, name, strategy }) => papertrade.addAccount(deptId, { name, strategy }));
handle('pt:set', ({ deptId, patch }) => papertrade.setAccount(deptId, patch || {}));
handle('pt:reset', ({ deptId }) => papertrade.resetAccount(deptId));
handle('pt:remove', ({ deptId }) => papertrade.removeAccount(deptId));
handle('pt:settings', (p) => papertrade.setSettings(p || {}));
handle('pt:markets', () => papertrade.markets());

// 🧪 실험실 (Docker 격리 공간)
const lab = require('./lab');
handle('lab:check', () => lab.check());
handle('lab:list', () => lab.list());
handle('lab:images', () => lab.IMAGES);
handle('lab:create', (o) => lab.create(o || {}));
handle('lab:start', ({ id }) => lab.start(id));
handle('lab:stop', ({ id }) => lab.stop(id));
handle('lab:remove', ({ id }) => lab.remove(id));
handle('lab:reset', ({ id }) => lab.reset(id));
handle('lab:network', ({ id, on }) => lab.setNetwork(id, !!on));
handle('lab:exec', ({ id, command }) => lab.exec(id, command));
handle('lab:files', ({ id, path: p }) => lab.listFiles(id, p));
handle('lab:read', ({ id, path: p }) => lab.readFile(id, p));
handle('lab:clone', ({ id, url }) => lab.cloneRepo(id, url));
handle('lab:import', async ({ id }) => {
  const r = await require('electron').dialog.showOpenDialog(BrowserWindow.getAllWindows()[0], { title: '실험실에 넣을 파일', properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return null;
  return lab.importFile(id, r.filePaths[0]);
});
handle('lab:export', async ({ id, path: p }) => { const r = await lab.exportFile(id, p); shell.showItemInFolder(r.path); return r; });
handle('lab:ask', ({ id, agentId, message }) => company.labWork(id, agentId, message));
handle('lab:stopAgent', ({ id }) => company.labStop(id));

// 🏠 집 PC를 서버로 (버튼만으로 설치·관리)
const homeserver = require('./homeserver');
handle('hs:check', () => homeserver.check());
handle('hs:installWsl', () => homeserver.installWsl());
handle('hs:install', (opts) => homeserver.install(opts || {}));
handle('hs:tunnel', () => homeserver.tunnel());
handle('hs:code', () => homeserver.connectCode());
handle('hs:status', () => homeserver.status());
handle('hs:update', () => homeserver.update());
handle('hs:restart', () => homeserver.restart());
handle('hs:sleepOff', ({ on }) => homeserver.setSleepOff(!!on));
handle('hs:autoStart', ({ on }) => homeserver.setAutoStart(!!on));
handle('hs:keepAlive', ({ on }) => { settings.setSettings({ homeKeepAlive: !!on }); return homeserver.keepAlive(!!on); });
handle('hs:logs', () => homeserver.logs());
// 이 PC에서 포털을 켰을 때: 노트북에 붙여 넣을 연결 코드
handle('ph:connectCode', () => {
  const h = portalHost.status();
  if (!h.running) throw new Error('먼저 ▶ 켜기로 포털을 켜세요');
  const url = portalHost.shareUrl();
  const token = process.env.MYCO_PORTAL_TOKEN || '';
  if (!token) throw new Error('관리자 토큰이 아직 없어요. 포털을 다시 켜 주세요');
  return { code: require('./connectcode').encode({ url, token, name: settings.getSettings().portalName || '고객 포털' }), url, scope: /^https:/.test(url) ? 'internet' : /127\.0\.0\.1|localhost/.test(url) ? 'this-pc' : 'lan' };
});


// 🗄️ 사내 데이터 + 🔒 비밀 자료로 만들기 (데이터는 사내 AI만 봄)
const datastore = require('./datastore');
const secretspec = require('./secretspec');
handle('ds:list', () => datastore.list());
handle('ds:pick', async () => {
  const r = await dialog.showOpenDialog({ title: '사내 데이터 넣기', properties: ['openFile', 'multiSelections'], filters: [
    { name: '지원하는 데이터', extensions: ['csv', 'tsv', 'xlsx', 'json', 'jsonl', 'ndjson', 'xml', 'log', 'txt', 'md', 'html', 'htm', 'docx', 'pdf'] },
  ] });
  if (r.canceled || !r.filePaths.length) return { added: [], errors: [] };
  return datastore.addFiles(r.filePaths);
});
handle('ds:addPaths', ({ paths }) => datastore.addFiles((paths || []).slice(0, 50)));
handle('ds:preview', ({ id }) => datastore.preview(id));
handle('ds:enable', ({ id, enabled }) => datastore.setEnabled(id, enabled));
handle('ds:rename', ({ id, name }) => datastore.rename(id, name));
handle('ds:remove', ({ id }) => { trainer.purgeDataset(id); return datastore.remove(id); });
handle('ds:secret', ({ id, secret }) => { const d = datastore.setSecret(id, secret); if (secret) trainer.purgeDataset(id); else trainer.onDataAdded([id]).catch(() => {}); return d; });
handle('ds:reindex', async ({ id }) => ({ ok: await datastore.embedDataset(id) }));
handle('ds:ask', ({ question, ids }) => datastore.ask(String(question || '').slice(0, 2000), { ids: ids?.length ? ids : null }));
handle('ds:train', ({ ids }) => datastore.buildTraining(ids));
handle('ds:trainCancel', () => datastore.cancelTraining());
handle('ds:trainFiles', () => datastore.trainingFiles());
handle('ds:openTraining', () => shell.openPath(datastore.trainingDir()));
handle('sec:spec', (opts) => secretspec.makeSpec(opts || {}));
handle('sec:check', ({ text, ids }) => secretspec.leakCheck(text, ids));
handle('sec:build', (opts) => secretspec.build(opts || {}));
handle('sec:list', () => secretspec.list());
handle('sec:run', (opts) => secretspec.runReal(opts || {}));
handle('sec:maskError', ({ log, ids }) => secretspec.maskedError(log, ids));
handle('sec:openDir', ({ dir }) => {
  const base = require('path').join(COMPANY_DIR, 'datastore', 'outputs');
  const p = require('path').resolve(String(dir || ''));
  if (!p.startsWith(base)) throw new Error('결과 폴더만 열 수 있어요');
  return shell.openPath(p);
});

// 🧑‍🏫 사내 AI 자동 학습
const trainer = require('./trainer');
handle('tr:summary', () => trainer.summary());
handle('tr:list', ({ status, limit } = {}) => trainer.list({ status, limit }));
handle('tr:generate', (opts) => trainer.generate(opts || {}));
handle('tr:cancel', () => trainer.cancel());
handle('tr:update', ({ id, ...patch }) => trainer.update(id, patch));
handle('tr:add', ({ q, a }) => trainer.add({ q, a }));
handle('tr:remove', ({ id }) => trainer.remove(id));
handle('tr:export', () => trainer.exportFiles());
handle('tr:train', (opts) => trainer.train(opts || {}));
handle('tr:evaluate', ({ model }) => trainer.evaluate(model || require('./local-ai').defaultModel()));
handle('tr:evalDetail', ({ i }) => trainer.evalDetail(i || 0));
handle('tr:runLog', ({ id }) => trainer.runLog(id));
handle('tr:openDir', () => shell.openPath(trainer.summary().dir));
handle('tr:importGguf', async () => {
  const r = await dialog.showOpenDialog({ title: '학습한 모델(GGUF) 불러오기', properties: ['openFile'], filters: [{ name: 'GGUF 모델', extensions: ['gguf'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  return trainer.importAndCompare(r.filePaths[0]);
});
handle('tr:models', () => require('./local-ai').installedModels());

// 🤖 자율 모드
const autopilot = require('./autopilot');
handle('ap:list', () => autopilot.list());
handle('ap:plan', (opts) => autopilot.plan(opts || {}));
handle('ap:edit', ({ id, tasks }) => autopilot.editPlan(id, tasks));
handle('ap:limits', ({ id, ...lim }) => autopilot.setLimits(id, lim));
handle('ap:start', ({ id }) => autopilot.start(id));
handle('ap:pause', ({ id }) => autopilot.pause(id));
handle('ap:stop', ({ id }) => autopilot.stop(id));
handle('ap:remove', ({ id }) => autopilot.remove(id));

// 🔀 작업 브랜치 + PR
const prs = require('./pr');
handle('pr:list', ({ projectName } = {}) => prs.list(projectName));
handle('pr:counts', () => prs.openCounts());
handle('pr:get', ({ id }) => prs.get(id));
handle('pr:diff', ({ id }) => prs.diff(id));
handle('pr:checks', ({ id }) => prs.runChecks(id));
handle('pr:review', ({ id, reviewerId }) => company.reviewPR(id, reviewerId));
handle('pr:update', ({ id }) => prs.updateFromMain(id));
const stopPrPreview = async (id) => { const p = prs.get(id); try { await market.stop('p:' + p.branchName); } catch {} };
handle('pr:close', async ({ id }) => { await stopPrPreview(id); return prs.close(id); });
handle('pr:merge', async ({ id, force }) => {
  await stopPrPreview(id);
  const r = await prs.merge(id, { force: !!force });
  if (r.ok) {
    company.bus.emit('versions-changed', { projectName: prs.get(id).project });
    if (r.taskId) { try { company.updateTask(r.taskId, { status: 'done' }); } catch {} }
  }
  return r;
});
// 🛠️ 직원에게 고치게 하기: 같은 PR 작업 폴더에서 이어서 작업
handle('pr:fix', ({ id, message }) => {
  const p = prs.get(id);
  if (!p.agentId) throw new Error('PR을 만든 직원이 없어요');
  company.work(p.agentId, p.project, String(message || '').slice(0, 20000)).catch(() => {});
  return true;
});

// ☁️ GitHub 동기화 (데스크탑 ↔ 노트북)
const gitsync = require('./gitsync');
handle('sync:summary', () => gitsync.summary());
handle('sync:status', ({ projectName }) => gitsync.status(projectName));
handle('sync:push', ({ projectName, repoName, message }) => gitsync.push(projectName, { repoName, message }).catch((err) => { if (err.code) return { ok: false, code: err.code, error: err.message, secrets: err.secrets, repo: err.repo }; throw err; }));
handle('sync:pull', ({ projectName }) => gitsync.pull(projectName));
handle('sync:resolve', ({ projectName, choice }) => gitsync.resolve(projectName, choice));
handle('sync:link', ({ projectName, fullName }) => gitsync.linkExisting(projectName, fullName));
handle('sync:unlink', ({ projectName }) => gitsync.unlink(projectName));
handle('sync:repos', () => gitsync.listRepos());
handle('sync:clone', ({ fullName, localName }) => gitsync.cloneRepo(fullName, localName).catch((err) => { if (err.code) return { ok: false, code: err.code, error: err.message, name: err.name }; throw err; }));
handle('sync:check', () => gitsync.checkAll());
handle('sync:me', () => gitsync.me());
handle('sync:openRepo', ({ projectName }) => { const l = gitsync.summary().projects[projectName]; if (l?.owner && l?.repo) shell.openExternal(`https://github.com/${encodeURIComponent(l.owner)}/${encodeURIComponent(l.repo)}`); return true; });

// 🩺 자가 진단
const diagnose = require('./diagnose');
handle('diag:run', () => diagnose.run());
handle('diag:fix', ({ id }) => diagnose.fix(id));
handle('diag:ask', async () => {
  const rep = diagnose.last() || (await diagnose.run());
  const chief = company.listAgents().find((a) => a.departmentId === 'office') || company.listAgents()[0];
  const entry = await company.chat(chief.id, `${diagnose.reportText(rep)}\n\n위는 우리 프로그램 자가 진단 결과야. ❌와 ⚠️ 중에서 무엇부터 어떻게 고치면 되는지 쉬운 말로 순서대로 알려줘. 정상인 건 말하지 마.`);
  return { agentId: chief.id, entry };
});
handle('update:install', () => {
  company.flushAll(); // 재시작 전에 기록 저장
  return updater.install();
});

// 폰 리모컨
handle('remote:status', () => remote.status());
handle('remote:regenerateToken', () => {
  settings.setSettings({ remoteToken: settings.newToken() });
  syncRemote();
  return remote.status();
});

// 설정에 맞춰 폰 리모컨 서버를 켜고 끈다
async function syncRemote() {
  const s = settings.getSettings();
  try {
    if (s.remoteEnabled) await remote.start({ company, port: s.remotePort, token: s.remoteToken });
    else await remote.stop();
  } catch (err) {
    remote.setError(err.message);
  }
  Promise.resolve(remote.status()).then((st) => broadcast('company:remote-changed', st)).catch(() => {});
}

app.whenReady().then(async () => {
  settings.applyToProcessEnv(); // 앱 저장 값 + PC 환경변수 불러오기
  company.init({ companyDir: COMPANY_DIR, settingsGetter: settings.getSettings });
  require('./knowledge').init(app.getPath('userData'));
  voice.init({ userDataDir: app.getPath('userData'), bus: company.bus });
  game.init({ companyDir: COMPANY_DIR, projectsDir: company.projectsDir(), companyApi: company });
  unityCli.init({ bus: company.bus });
  promptTools.init({ companyApi: company, usageApi: require('./usage') });
  unityCli.status().catch(() => {}); // 설치된 Unity 미리 확인
  maker.init({ companyDir: COMPANY_DIR, projectsDir: company.projectsDir(), companyApi: company, appCheck });
  company.setPreviewInspector((name) => previewFor(name));
  company.bus.on('voice-default', (id) => { if (!settings.getSettings().voiceModel) settings.setSettings({ voiceModel: id }); });
  diagnose.init({
    companyDir: COMPANY_DIR,
    getSettings: settings.getSettings,
    claudeStatus: () => settings.claudeAuthStatus(),
    gptEngine: () => codexEngine.engineStatus(),
    gptStatus: () => codexEngine.authStatus(),
    localStatus: () => require('./local-ai').status(),
    updateStatus: () => updater.status(),
    downloadUpdate: () => updater.download(),
    remoteStatus: () => remote.status(),
    voiceStatus: () => voice.status(),
    runtimesStatus: () => runtimes.status(),
    unityStatus: () => require('./game/unity').status(),
    hasGameProjects: () => { try { const d = company.projectsDir(); return fs.readdirSync(d).some((n) => fs.existsSync(path.join(d, n, 'ProjectSettings'))); } catch { return false; } },
    approvals: () => company.listApprovals().length,
    failover: require('../src/failover'),
    resolveProvider: require('../src/llm').resolveProvider,
    portalStatus: () => customers.summary(),
    portalTest: () => customers.testConnection(),
  });
  loops.init({ dir: COMPANY_DIR, companyApi: company, settings: settings.getSettings, llm: require('../src/llm').askLLM });
  // 예약 작업 결과: 창이 안 보이면 Windows 알림으로
  // 🔔 작업 완료 / 🔁 한도 전환: 창이 안 보이면 Windows 알림으로
  const notifyIfAway = (title, body) => {
    if (settings.getSettings().doneAlert === false) return;
    const win = BrowserWindow.getAllWindows()[0];
    if (win && win.isFocused()) return;
    try {
      const { Notification } = require('electron');
      if (!Notification.isSupported()) return;
      const n = new Notification({ title, body: String(body || '').slice(0, 140) });
      n.on('click', () => { if (win) { win.show(); win.focus(); } });
      n.show();
    } catch {}
  };
  company.bus.on('work-done', (d) => notifyIfAway(`${d.ok ? '✅' : '⚠️'} ${d.agentName} · ${d.projectName} ${d.ok ? '작업 완료' : '작업 실패'}`, d.ok ? (d.changed ? `파일 ${d.changed}개 변경 · ` : '') + d.summary : '대화를 열어 확인해 주세요'));
  company.bus.on('failover', (d) => notifyIfAway(`🔁 ${d.agentName} 한도 자동 전환`, d.text));
  // 🗄️ 사내 데이터 · 🔒 비밀 자료로 만들기
  const localAI = require('./local-ai');
  datastore.init({ companyDir: COMPANY_DIR, bus: company.bus, localAI: { chat: (a) => localAI.chat(a), embed: (t) => localAI.embed(t) } });
  secretspec.init({ companyDir: COMPANY_DIR, datastore, company, localAI: { chat: (a) => localAI.chat(a) }, buildEnv: (x) => require('./runtimes').buildEnv(x), nodePath: () => process.execPath, pythonExe: () => require('./runtimes').pythonExe(), bus: company.bus });
  autotrade.init({
    dataDir: COMPANY_DIR, bus: company.bus, secrets: tradingSecrets,
    decide: async (agentId, prompt) => {
      const agent = company.findAgent(agentId);
      if (!agent) throw new Error('판단할 직원을 찾지 못했어요');
      return (await company.ask(agent, prompt, 600)).text;
    },
  });
  papertrade.init({
    dataDir: COMPANY_DIR, bus: company.bus,
    // 🧠 AI 전략: 그 부서의 첫 번째 직원(부서장)이 판단
    decide: async (deptId, prompt) => {
      const d = company.listDepartments().find((x) => x.id === deptId);
      const agent = company.findAgent(d?.memberIds?.[0]);
      if (!agent) throw new Error('부서에 직원이 없어요');
      return (await company.ask(agent, prompt, 600)).text;
    },
  });
  lab.init({ dataDir: COMPANY_DIR, getSettings: settings.getSettings, bus: company.bus, platform: process.env.MYCO_TEST_PLATFORM || undefined });
  homeserver.init({ platform: process.env.MYCO_TEST_PLATFORM || undefined, portalDir: PORTAL_DIR, bus: company.bus, getSettings: settings.getSettings, setSettings: (p) => settings.setSettings(p), applyCode: applyConnectCode, app });
  homeserver.boot();
  // 🧑‍🏫 자동 학습: 새 데이터 → 정답 만들기, 매주 학습 (도는 동안 잠들지 않게)
  trainer.init({ companyDir: COMPANY_DIR, datastore, localAI: { chat: (a) => localAI.chat(a), importModel: (f, l) => localAI.importModel(f, l), installedModels: () => localAI.installedModels(), defaultModel: () => localAI.defaultModel() }, bus: company.bus, getSettings: settings.getSettings, saveSettings: (p) => settings.setSettings(p) });
  company.bus.on('datastore-added', ({ ids }) => trainer.onDataAdded(ids).catch(() => {}));
  setInterval(() => trainer.weeklyTick().catch(() => {}), 30 * 60 * 1000);
  let trBlocker = null;
  company.bus.on('trainer-progress', (p) => {
    const { powerSaveBlocker } = require('electron');
    if (!p.finished && trBlocker === null) trBlocker = powerSaveBlocker.start('prevent-app-suspension');
    if (p.finished && trBlocker !== null) { try { powerSaveBlocker.stop(trBlocker); } catch {} trBlocker = null; }
  });
  // 🤖 자율 모드 (도는 동안 PC가 잠들지 않게)
  autopilot.init({ companyDir: COMPANY_DIR, company, prs, usage: require('./usage'), versions: company.versions, bus: company.bus, getSettings: settings.getSettings, getDepartments: require('../src/agents').getDepartments });
  let apBlocker = null;
  company.bus.on('autopilot-power', ({ on }) => {
    const { powerSaveBlocker } = require('electron');
    if (on && apBlocker === null) apBlocker = powerSaveBlocker.start('prevent-app-suspension');
    if (!on && apBlocker !== null) { try { powerSaveBlocker.stop(apBlocker); } catch {} apBlocker = null; }
  });
  company.bus.on('autopilot-report', (d) => notifyIfAway(d.title, d.text));
  // 🔀 PR
  market.setProjectResolver((name) => prs.byBranchName(name)?.path || null);
  prs.init({
    companyDir: COMPANY_DIR,
    projectsDir: () => company.projectsDir(),
    versions: company.versions,
    bus: company.bus,
    getSettings: settings.getSettings,
    secretRules: require('./secscan').SECRET_RULES,
    npmRunner: () => require('./runtimes').npmRunner(),
    buildEnv: (extra) => require('./runtimes').buildEnv(extra),
    dataGuard: (dir, files) => datastore.guardFiles(dir, files),
  });
  // ☁️ GitHub 동기화
  gitsync.init({
    companyDir: COMPANY_DIR,
    projectsDir: () => company.projectsDir(),
    getSettings: settings.getSettings,
    getToken: () => process.env.MYCO_GITHUB_SYNC_TOKEN || '',
    versions: company.versions,
    bus: company.bus,
    secretRules: require('./secscan').SECRET_RULES,
    dataGuard: (dir, files) => datastore.guardFiles(dir, files),
    ...(!app.isPackaged && process.env.MYCO_SYNC_TEST_API ? { ghApi: process.env.MYCO_SYNC_TEST_API, gitBase: process.env.MYCO_SYNC_TEST_GIT } : {}), // 개발용 가짜 GitHub
  });
  // 다른 PC에서 올린 새 변경 확인 (켠 뒤 15초, 이후 10분마다)
  const syncCheck = async () => {
    if (settings.getSettings().syncAutoCheck === false || !process.env.MYCO_GITHUB_SYNC_TOKEN) return;
    const before = gitsync.summary().projects;
    const res = await gitsync.checkAll().catch(() => ({}));
    for (const [name, newer] of Object.entries(res)) {
      if (newer && !before[name]?.remoteNewer) {
        const msg = gitsync.summary().projects[name]?.remoteMessage || '';
        company.bus.emit('sync-notice', { project: name, text: `☁️ 「${name}」에 다른 PC에서 올린 새 변경이 있어요${msg ? `: ${msg}` : ''} — ☁️ GitHub 탭에서 ⬇️ 받기` });
        const win = BrowserWindow.getAllWindows()[0];
        if (!win || !win.isFocused()) {
          try { const { Notification } = require('electron'); if (Notification.isSupported()) new Notification({ title: `☁️ ${name}: 새 변경 있음`, body: '다른 PC에서 올린 변경이 있어요. 이어서 하기 전에 ⬇️ 받기를 하세요.' }).show(); } catch {}
        }
      }
    }
  };
  setTimeout(syncCheck, 15000);
  setInterval(syncCheck, 10 * 60 * 1000);
  // ▶ 이 PC에서 고객 포털 실행
  portalHost.init({
    userDataDir: app.getPath('userData'),
    companyDir: COMPANY_DIR,
    portalDir: PORTAL_DIR,
    getSettings: settings.getSettings,
    getSecret: (k) => process.env[k] || '',
    saveSecret: (k, v) => settings.saveValue(k, v),
    bus: company.bus,
    download: require('./llama-engine')._download,
  });
  let lastRunning = false;
  company.bus.on('portal-host', (h) => { if (h.running !== lastRunning) { lastRunning = h.running; customers.setUrlChanged(); } });
  // 🤝 고객팀: 고객 포털 서버 연결
  customers.init({
    companyDir: COMPANY_DIR,
    getSettings: settings.getSettings,
    company,
    usage: require('./usage'),
    renderPdf,
    bus: company.bus,
    portalDir: PORTAL_DIR,
    host: portalHost,
    saveSecret: (name, value) => settings.saveValue(name, value),
    notify: (title, body) => {
      company.bus.emit('customer-notice', { title, body });
      const win = BrowserWindow.getAllWindows()[0];
      if (win && win.isFocused()) return;
      try {
        const { Notification } = require('electron');
        if (!Notification.isSupported()) return;
        const n = new Notification({ title, body: String(body || '').slice(0, 140) });
        n.on('click', () => { if (win) { win.show(); win.focus(); } });
        n.show();
      } catch {}
    },
  });
  company.bus.on('loop-report', (r) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win && win.isFocused()) return;
    try {
      const { Notification } = require('electron');
      if (Notification.isSupported()) {
        const n = new Notification({ title: `⏰ ${r.name} ${r.ok ? '완료' : '실패'}`, body: (r.stopped ? r.stopped + ' · ' : '') + String(r.summary || '').slice(0, 120) });
        n.on('click', () => { if (win) { win.show(); win.focus(); } });
        n.show();
      }
    } catch {}
  });
  {
    const localAi = require('./local-ai');
    localAi.init({ settings: settings.getSettings, setSettings: (p) => settings.setSettings(p), bus: company.bus, userDataDir: app.getPath('userData') });
    // 처음 받은 모델을 자동으로 기본 모델로
    company.bus.on('local-default', (name) => { if (!settings.getSettings().localModel) { settings.setSettings({ localModel: name }); localAi.publish(); } });
    company.bus.on('models-changed', () => company.bus.emit('agents-changed'));
    localAi.boot(); // 받아 둔 모델 목록 불러오기 (+ 공유가 켜져 있으면 엔진 미리 켜기)
  }
  market.init(COMPANY_DIR);
  runtimes.init({ resourcesPath: process.resourcesPath, userDataDir: app.getPath('userData'), execPath: process.execPath }); // 내장 Node·npm·Python 준비
  codexEngine.init(app.getPath('userData'));
  codexEngine.publish(); // GPT 엔진 위치 알리기
  process.env.MYCO_GPT_SCRATCH = path.join(app.getPath('userData'), 'gpt-chat');
  await Promise.all([settings.claudeAuthStatus(), codexEngine.authStatus()]); // Claude · ChatGPT 로그인 여부 확인
  createWindow();
  syncHotkey();
  syncRemote();
  updater.init({ onStatus: (st) => broadcast('company:update-status', st) });
  // ▶ 고객 포털 자동 켜기 (이 PC 실행 모드, 고객팀을 쓰기 시작한 경우에만)
  const ps = settings.getSettings();
  if (ps.portalMode !== 'remote' && ps.portalAutoStart !== false && process.env.MYCO_PORTAL_TOKEN) {
    setTimeout(() => portalHost.start().catch(() => {}), 4000);
  }
});
// ☁️ 끄기 전에: GitHub에 안 올린 변경이 있으면 물어본다 (데스크탑 → 노트북으로 옮길 때 잊지 않게)
let quitChecked = false;
app.on('before-quit', (e) => {
  if (quitChecked || global.__mycoUpdating || settings.getSettings().syncRemindOnQuit === false || !process.env.MYCO_GITHUB_SYNC_TOKEN) return;
  e.preventDefault();
  (async () => {
    const list = await Promise.race([gitsync.dirtyLinked(), new Promise((r) => setTimeout(() => r([]), 4000))]).catch(() => []);
    if (list.length) {
      const r = await dialog.showMessageBox({
        type: 'question',
        buttons: ['☁️ 올리고 끄기', '그냥 끄기', '취소'],
        defaultId: 0,
        cancelId: 2,
        title: 'GitHub에 안 올린 변경',
        message: `GitHub에 아직 안 올린 변경이 있어요 (${list.length}개 프로젝트)`,
        detail: list.map((p) => `• ${p.name}${p.changes ? ` — 파일 ${p.changes}개` : ''}`).join('\n') + '\n\n다른 PC에서 이어서 하려면 올려 두세요.',
      });
      if (r.response === 2) return;
      if (r.response === 0) {
        const fails = [];
        for (const p of list) {
          const res = await gitsync.push(p.name).catch((err) => ({ ok: false, error: err.message }));
          if (!res || res.ok === false || res.conflict) fails.push(`• ${p.name}: ${res?.error || (res?.conflict ? '충돌 (프로그램에서 해결 필요)' : '실패')}`);
        }
        if (fails.length) {
          const r2 = await dialog.showMessageBox({ type: 'warning', buttons: ['그래도 끄기', '취소'], defaultId: 1, cancelId: 1, title: '올리지 못한 프로젝트', message: '일부 프로젝트를 올리지 못했어요', detail: fails.join('\n') });
          if (r2.response === 1) return;
        }
      }
    }
    quitChecked = true;
    app.quit();
  })().catch(() => { quitChecked = true; app.quit(); });
});
app.on('before-quit', () => {
  if (!quitChecked && !global.__mycoUpdating && settings.getSettings().syncRemindOnQuit !== false && process.env.MYCO_GITHUB_SYNC_TOKEN) return; // 위에서 물어보는 중
  company.flushAll(); // 꺼지기 전에 기록 저장
  market.stopAll(); // 실행 중인 마켓 앱 정리
  require('./local-ai').stopAll(); // 내장 사내 AI 엔진 끄기
  loops.stopAll();
  try { require('./homeserver').stopAll(); } catch {}
  game.stop();
  portalHost.stopAll(); // 고객 포털·터널 끄기
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
