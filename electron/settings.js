// 설정 관리: PC 환경변수 읽기, 앱 안에서 입력한 키 암호화 저장, Claude 계정 로그인
const { app, safeStorage } = require('electron');
const { execFile, execFileSync, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

// 설정 화면에서 다루는 값들
const FIELDS = [
  { name: 'ANTHROPIC_API_KEY', label: 'Claude API 키', secret: true },
  { name: 'OPENAI_API_KEY', label: 'GPT API 키', secret: true },
  { name: 'MYCO_GITHUB_SYNC_TOKEN', label: '☁️ GitHub 동기화 토큰 (프로젝트 올리기·받기)', secret: true, placeholder: 'github_pat_... (Administration·Contents: Read and write)' },
  { name: 'MYCO_TUNNEL_TOKEN', label: 'Cloudflare 터널 토큰 (🌐 내 도메인으로 포털 공개)', secret: true, placeholder: 'Cloudflare Zero Trust → Tunnels에서 받은 토큰' },
  { name: 'MYCO_PORTAL_TOKEN', label: '고객 포털 관리자 토큰 (🤝 고객팀)', secret: true, placeholder: '서버 .env의 ADMIN_TOKEN' },
  { name: 'GITHUB_TOKEN', label: 'GitHub 토큰 (자동 업데이트 · 앱 마켓 검색 한도)', secret: true, placeholder: 'github_pat_... (권한 없이 만든 토큰이면 충분)' },
];

const dataDir = () => app.getPath('userData');
const secretsFile = () => path.join(dataDir(), 'secrets.json');
const settingsFile = () => path.join(dataDir(), 'settings.json');

// 프로그램이 켜질 때의 원래 환경변수 (나중에 다시 계산할 때 기준)
const originalEnv = Object.fromEntries(FIELDS.map((f) => [f.name, process.env[f.name]]));

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

// ── 1. 앱 안에 저장한 값 (Windows 보안 저장소로 암호화) ─────────────────
function loadSaved() {
  const raw = readJson(secretsFile(), {});
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    try {
      out[k] = v.enc ? safeStorage.decryptString(Buffer.from(v.value, 'base64')) : v.value;
    } catch {
      /* 복호화 실패(다른 PC에서 복사한 파일 등)는 무시 */
    }
  }
  return out;
}

function saveValue(name, value) {
  if (!FIELDS.some((f) => f.name === name)) throw new Error('알 수 없는 설정입니다');
  const raw = readJson(secretsFile(), {});
  const v = String(value || '').trim();
  if (!v) delete raw[name];
  else if (safeStorage.isEncryptionAvailable()) {
    raw[name] = { enc: true, value: safeStorage.encryptString(v).toString('base64') };
  } else {
    raw[name] = { enc: false, value: v };
  }
  writeJson(secretsFile(), raw);
  applyToProcessEnv();
}

// ── 2. PC 환경변수 (Windows는 레지스트리에서 최신 값을 바로 읽어서 재로그인 불필요) ──
function readPcEnv(name) {
  if (process.platform === 'win32') {
    for (const hive of ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment']) {
      try {
        const out = execFileSync('reg', ['query', hive, '/v', name], { encoding: 'utf8', windowsHide: true });
        const m = out.match(new RegExp(`${name}\\s+REG_(?:EXPAND_)?SZ\\s+(.*)`));
        if (m && m[1].trim()) return m[1].trim();
      } catch {
        /* 해당 위치에 값 없음 */
      }
    }
  }
  return originalEnv[name];
}

// ── 우선순위: 앱에 저장한 값 > PC 환경변수 ───────────────────────────
function applyToProcessEnv() {
  const saved = loadSaved();
  for (const f of FIELDS) {
    const value = saved[f.name] || readPcEnv(f.name);
    if (value) process.env[f.name] = value;
    else delete process.env[f.name];
  }
  process.env.MYCO_CLAUDE_AUTH = getSettings().claudeAuth;
  process.env.MYCO_OPENAI_AUTH = getSettings().openaiAuth;
}

function fieldStatus() {
  const saved = loadSaved();
  return FIELDS.map((f) => {
    const value = saved[f.name] || readPcEnv(f.name);
    const source = saved[f.name] ? 'app' : value ? 'pc' : 'none';
    let preview = '';
    if (value) preview = f.secret ? `••••${value.slice(-4)}` : value;
    return { ...f, source, preview };
  });
}

// ── 일반 설정 ──────────────────────────────────────────────────────
const DEFAULTS = {
  claudeAuth: 'auto',
  openaiAuth: 'auto', // GPT 연결: auto(구독 로그인 우선) | subscription | apikey
  monthlyBudgetUsd: 0, // 월 API 예산 (0 = 한도 없음)
  autoReview: false, // 프로젝트 작업 후 짝꿍 리뷰 자동 실행
  reviewerId: 'qa', // 리뷰어 (기본: QA팀장)
  teacherModel: '', // 🧑‍🏫 정답을 만들 선생님 모델 (비우면 기본 사내 AI 모델)
  trainAutoGenerate: true, // 🧑‍🏫 학습용 데이터(🔒 아님)를 넣으면 자동으로 정답 만들기
  trainWeekly: false, // 🎓 매주 일요일 새벽 자동 학습 → 시험 → 좋아지면 교체
  trainBase: '8b', // 🎓 학습 베이스 모델 4b | 8b
  dataForLocal: true, // 🗄️ 사내 AI가 대화할 때 「참고」로 켠 사내 데이터를 찾아서 근거로 씀
  prMode: true, // 🔀 직원은 PR 작업 폴더에서 일하고, ✅ 합치기 전까지 본 프로젝트는 그대로
  prAutoChecks: true, // 🔀 PR이 올라오면 🧪 자동 검사
  prAutoReview: true, // 🔀 PR이 올라오면 🔁 리뷰어가 리뷰
  motto: '나답게, 당당하게, 줏대 있게 — 체계적으로 하나씩', // ✨ 회사 문구 (맨 위·시작 화면)
  mottoSplash: true, // 켤 때 문구를 크게 잠깐 보여 주기
  syncRemindOnQuit: true, // ☁️ 끌 때 GitHub에 안 올린 변경이 있으면 물어보기
  syncAutoCheck: true, // ☁️ 다른 PC에서 올린 새 변경이 있는지 10분마다 확인
  portalMode: 'local', // 🤝 고객 포털: local(이 PC에서 프로그램이 직접 실행) | remote(다른 서버에 연결)
  portalPort: 8080,
  portalAutoStart: true, // 프로그램을 켜면 포털도 자동으로 켜기 (local 모드)
  portalTunnel: 'off', // 🌐 인터넷 공개: off | quick(임시 주소) | token(내 도메인)
  portalPublicUrl: '', // token 모드일 때 내 도메인 주소
  portalName: '',
  portalUrl: '', // 🤝 고객 포털 서버 주소 (예: https://portal.내도메인.com 또는 http://192.168.0.50:8080)
  customerAutoTriage: true, // 새 고객 요청이 오면 고객팀이 요약 + 확인 질문 초안 작성
  customerDayRate: 300000, // 견적서 1인일 단가 (원)
  crossReview: true, // 🥊 교차 검토: 같은 회사 모델이면 다른 회사 모델로 검토
  failover: 'auto', // 🔁 한도 자동 전환: auto(다른 회사→사내 AI) | other | local | off
  doneAlert: true, // 🔔 작업 완료 알림 (소리 + 창이 안 보일 때 Windows 알림)
  doneVoice: true, // 🔔 완료를 목소리로 읽기
  remoteEnabled: false, // 폰 리모컨 서버
  remotePort: 4321,
  localEngine: 'builtin', // 🏠 사내 AI 엔진: builtin(내장) | remote(다른 PC)
  remoteUrl: '', // 다른 PC의 사내 AI 주소 (예: http://192.168.0.10:11435)
  remoteKey: '', // 다른 PC의 공유 키
  localShare: false, // 이 PC의 내장 엔진을 같은 공유기의 다른 PC와 공유
  localShareKey: '',
  localModel: '', // 🏠 사내 AI 기본 모델 (예: qwen3:8b)
  voiceModel: '', // 🎙️ 받아쓰기 모델 (base | small | turbo)
  voiceReadAloud: false, // 🔊 답변을 소리로 읽기
  voiceAutoSend: true, // 받아쓴 말을 바로 보내기
  voiceName: '', // 읽어 줄 Windows 음성 이름
  voiceHotkey: true, // Ctrl+Shift+Space로 어디서든 말하기
  codeMap: true, // 🗺️ 프로젝트 작업할 때 코드 지도를 먼저 전달
  autoRoute: true, // 🔀 쉬운 질문은 사내 AI가 대신 답하기 (사내 AI 모델이 있을 때만 동작)
  knowledgeForAll: false, // 📚 지식 창고를 Claude·GPT 직원에게도 사용 (입력 토큰이 조금 늘어남)
};

function newToken() {
  return require('crypto').randomBytes(18).toString('base64url');
}

let cache = null; // 자주 읽으므로 메모리에 보관
function getSettings() {
  if (!cache) {
    cache = { ...DEFAULTS, ...readJson(settingsFile(), {}) };
    if (!cache.remoteToken) {
      cache.remoteToken = newToken(); // 폰 접속용 비밀 토큰 (처음 한 번 생성)
      writeJson(settingsFile(), cache);
    }
  }
  return { ...cache };
}
function setSettings(patch) {
  const next = { ...getSettings(), ...patch };
  if (!['auto', 'apikey', 'subscription'].includes(next.claudeAuth)) throw new Error('잘못된 연결 방식');
  if (!['auto', 'apikey', 'subscription'].includes(next.openaiAuth)) throw new Error('잘못된 GPT 연결 방식');
  next.monthlyBudgetUsd = Math.max(0, Number(next.monthlyBudgetUsd) || 0);
  next.autoReview = !!next.autoReview;
  next.crossReview = next.crossReview !== false;
  next.portalUrl = String(next.portalUrl || '').trim().replace(/\/+$/, '').slice(0, 200);
  if (next.portalUrl && !/^https?:\/\//.test(next.portalUrl)) next.portalUrl = 'https://' + next.portalUrl;
  next.customerAutoTriage = next.customerAutoTriage !== false;
  next.dataForLocal = next.dataForLocal !== false;
  next.trainAutoGenerate = next.trainAutoGenerate !== false;
  next.trainWeekly = !!next.trainWeekly;
  next.trainBase = next.trainBase === '4b' ? '4b' : '8b';
  next.teacherModel = String(next.teacherModel || '').slice(0, 80);
  next.prMode = next.prMode !== false;
  next.prAutoChecks = next.prAutoChecks !== false;
  next.prAutoReview = next.prAutoReview !== false;
  next.motto = String(next.motto ?? '').replace(/[\r\n]+/g, ' ').slice(0, 80);
  next.mottoSplash = next.mottoSplash !== false;
  next.syncRemindOnQuit = next.syncRemindOnQuit !== false;
  next.syncAutoCheck = next.syncAutoCheck !== false;
  next.portalMode = next.portalMode === 'remote' ? 'remote' : 'local';
  next.portalPort = Math.min(Math.max(Math.round(Number(next.portalPort) || 8080), 1024), 65535);
  next.portalAutoStart = next.portalAutoStart !== false;
  next.portalTunnel = ['off', 'quick', 'token'].includes(next.portalTunnel) ? next.portalTunnel : 'off';
  next.portalPublicUrl = String(next.portalPublicUrl || '').trim().replace(/\/+$/, '').slice(0, 200);
  if (next.portalPublicUrl && !/^https:\/\//.test(next.portalPublicUrl)) next.portalPublicUrl = 'https://' + next.portalPublicUrl.replace(/^http:\/\//, '');
  next.portalName = String(next.portalName || '').replace(/[\r\n]/g, ' ').slice(0, 60);
  next.customerDayRate = Math.min(Math.max(Math.round(Number(next.customerDayRate) || 300000), 0), 100000000);
  next.failover = ['auto', 'other', 'local', 'off'].includes(next.failover) ? next.failover : 'auto';
  next.doneAlert = next.doneAlert !== false;
  next.doneVoice = next.doneVoice !== false;
  next.remoteEnabled = !!next.remoteEnabled;
  next.remotePort = Math.min(65535, Math.max(1024, parseInt(next.remotePort, 10) || DEFAULTS.remotePort));
  next.reviewerId = String(next.reviewerId || DEFAULTS.reviewerId);
  next.knowledgeForAll = !!next.knowledgeForAll;
  next.autoRoute = !!next.autoRoute;
  next.codeMap = next.codeMap !== false;
  next.voiceReadAloud = !!next.voiceReadAloud;
  next.voiceAutoSend = next.voiceAutoSend !== false;
  next.voiceHotkey = next.voiceHotkey !== false;
  if (!['', 'base', 'small', 'turbo'].includes(next.voiceModel)) next.voiceModel = '';
  next.voiceName = String(next.voiceName || '').slice(0, 120);
  next.localModel = String(next.localModel || '').trim().slice(0, 80);
  delete next.ollamaUrl; // Ollama 모드는 v0.28에서 정리 (내장 엔진으로 대체)
  if (!['builtin', 'remote'].includes(next.localEngine)) next.localEngine = 'builtin';
  next.remoteUrl = String(next.remoteUrl || '').trim().replace(/\/+$/, '');
  if (next.remoteUrl && !/^https?:\/\/[\w.\-]+(:\d+)?$/.test(next.remoteUrl)) throw new Error('다른 PC 주소 형식이 올바르지 않아요 (예: http://192.168.0.10:11435)');
  next.remoteKey = String(next.remoteKey || '').trim().slice(0, 100);
  next.localShare = !!next.localShare;
  if (!next.remoteToken || String(next.remoteToken).length < 16) next.remoteToken = newToken();
  writeJson(settingsFile(), next);
  cache = next;
  applyToProcessEnv();
  return { ...next };
}

// ── 3. Claude 계정 로그인 (Claude Agent SDK에 들어 있는 claude 프로그램 사용) ──
// Claude 실행 파일 찾기: 여러 후보 위치를 차례로 확인한다
// ① 앱에 들어 있는 것 (app.asar.unpacked) ② node_modules (개발 모드) ③ PC에 설치된 Claude Code
let lastSearched = [];
function claudeCandidates() {
  const exeName = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const pkgName = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
  const out = [];
  try {
    const dir = path.dirname(require.resolve(`${pkgName}/package.json`));
    out.push(path.join(dir, exeName).replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`));
    out.push(path.join(dir, exeName));
  } catch {
    /* 모듈 경로로 못 찾으면 아래 고정 경로로 */
  }
  // 설치 버전에서는 SDK 폴더 안쪽(node_modules/@anthropic-ai/claude-agent-sdk/node_modules/...)에 들어가기도 한다
  try {
    const sdkDir = path.dirname(require.resolve('@anthropic-ai/claude-agent-sdk/package.json'));
    const nested = require('module').createRequire(path.join(sdkDir, 'package.json'));
    const dir = path.dirname(nested.resolve(`${pkgName}/package.json`));
    out.push(path.join(dir, exeName).replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`));
  } catch {
    /* SDK 기준으로도 못 찾으면 고정 경로로 */
  }
  if (process.resourcesPath) {
    const base = path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules');
    out.push(path.join(base, ...pkgName.split('/'), exeName));
    out.push(path.join(base, '@anthropic-ai', 'claude-agent-sdk', 'node_modules', ...pkgName.split('/'), exeName));
  }
  const home = require('os').homedir();
  out.push(path.join(home, '.local', 'bin', exeName)); // Claude Code 공식 설치 위치
  if (process.platform === 'win32' && process.env.APPDATA) out.push(path.join(process.env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', exeName));
  return [...new Set(out)];
}
function claudeExe() {
  lastSearched = claudeCandidates();
  // asar 안의 경로는 Electron이 "있다"고 답하지만 실행은 안 되므로 제외
  return lastSearched.find((p) => !p.includes(`app.asar${path.sep}`) && fs.existsSync(p)) || null;
}

function envWithoutKey() {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  return env;
}

function claudeAuthStatus() {
  return new Promise((resolve) => {
    const exe = claudeExe();
    if (!exe || !fs.existsSync(exe)) {
      process.env.MYCO_CLAUDE_LOGGED_IN = '0';
      return resolve({
        available: false,
        loggedIn: false,
        error: 'Claude 실행 파일을 찾지 못했어요',
        searched: lastSearched, // 화면에 찾아본 위치를 보여줘서 원인 파악을 돕는다
      });
    }
    process.env.MYCO_CLAUDE_EXE = exe;
    execFile(exe, ['auth', 'status', '--json'], { env: envWithoutKey(), timeout: 20000, windowsHide: true }, (err, stdout) => {
      let info = {};
      try {
        info = JSON.parse(stdout);
      } catch {
        /* 출력이 JSON이 아니면 로그인 안 된 것으로 처리 */
      }
      const loggedIn = !!info.loggedIn;
      process.env.MYCO_CLAUDE_LOGGED_IN = loggedIn ? '1' : '0';
      resolve({
        available: true,
        loggedIn,
        authMethod: info.authMethod,
        email: info.email || info.account?.email,
        plan: info.subscriptionType || info.plan,
        error: !loggedIn && err ? String(err.message).split('\n')[0] : undefined,
      });
    });
  });
}

// 로그인은 브라우저 인증이 필요해서 별도 콘솔 창으로 띄운다
function claudeLogin() {
  const exe = claudeExe();
  if (!exe || !fs.existsSync(exe)) throw new Error('Claude 실행 파일을 찾지 못했어요');
  if (process.platform === 'win32') {
    spawn('cmd.exe', ['/c', 'start', '"Claude 로그인"', `"${exe}"`, 'auth', 'login', '--claudeai'], {
      windowsVerbatimArguments: true,
      detached: true,
      stdio: 'ignore',
      env: envWithoutKey(),
    }).unref();
    return { opened: true };
  }
  return { opened: false, command: `"${exe}" auth login --claudeai` };
}

function claudeLogout() {
  return new Promise((resolve) => {
    const exe = claudeExe();
    if (!exe) return resolve({ ok: false });
    execFile(exe, ['auth', 'logout'], { env: envWithoutKey(), timeout: 20000, windowsHide: true }, () => {
      process.env.MYCO_CLAUDE_LOGGED_IN = '0';
      resolve({ ok: true });
    });
  });
}

module.exports = {
  newToken,
  applyToProcessEnv,
  fieldStatus,
  saveValue,
  getSettings,
  setSettings,
  claudeAuthStatus,
  claudeLogin,
  claudeLogout,
};
