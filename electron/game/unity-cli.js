// 🧩 Unity 원클릭 설치: Unity 공식 명령줄 도구(Unity CLI, `unity`)로 프로그램 안에서 에디터를 설치한다.
// Unity 에디터 자체는 Unity 약관·계정 인증 때문에 이 프로그램에 넣어서 배포할 수 없다.
// 대신 ① Unity CLI 설치(winget) ② Unity 계정 로그인(브라우저, 한 번) ③ `unity install lts`(진행률 표시) 를 버튼으로 해 준다.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

const isWin = process.platform === 'win32';
let emit = () => {};
let installing = null; // { child }
let extraEditors = [];
let cache = null;

function init({ bus }) {
  if (bus) emit = (e, d) => bus.emit(e, d);
}

function run(cmd, args, timeout = 20000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, UNITY_NON_INTERACTIVE: '1', NO_COLOR: '1' } }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: String(stdout || ''), err: String(stderr || '') });
    });
  });
}

// `unity` 실행 파일 찾기 (PATH, winget 링크 폴더, UNITY_CLI_HOME)
async function cliPath() {
  if (process.env.MYCO_UNITY_CLI && fs.existsSync(process.env.MYCO_UNITY_CLI)) return process.env.MYCO_UNITY_CLI; // 테스트용
  const cands = [];
  if (process.env.UNITY_CLI_HOME) cands.push(path.join(process.env.UNITY_CLI_HOME, 'bin', isWin ? 'unity.exe' : 'unity'));
  if (isWin) {
    cands.push(path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links', 'unity.exe'));
    cands.push(path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Unity', 'bin', 'unity.exe'));
    cands.push(path.join(os.homedir(), '.unity', 'bin', 'unity.exe'));
  } else {
    cands.push(path.join(os.homedir(), '.unity', 'bin', 'unity'), '/usr/local/bin/unity');
  }
  const hit = cands.find((p) => p && fs.existsSync(p));
  if (hit) return hit;
  const w = await run(isWin ? 'where' : 'which', ['unity'], 5000);
  const first = w.code === 0 ? w.out.split(/\r?\n/).map((s) => s.trim()).find(Boolean) : null;
  return first || null;
}

// --json 응답(봉투: success, data, errors)에서 data 꺼내기
function parseEnvelope(text) {
  try {
    const j = JSON.parse(text);
    return j && typeof j === 'object' && 'data' in j ? j : { success: true, data: j };
  } catch {
    return null;
  }
}

// 설치된 에디터 목록에서 버전·경로를 최대한 찾아낸다 (필드 이름이 바뀌어도 동작하게)
function editorsFrom(data) {
  const list = Array.isArray(data) ? data : Array.isArray(data?.editors) ? data.editors : [];
  return list.map((e) => {
    const version = e.version || e.editorVersion || e.name || '';
    let p = e.path || e.location || e.installPath || e.executable || e.exe || '';
    if (p && !/Unity(\.exe)?$/i.test(p)) {
      const exe = isWin ? path.join(p, 'Editor', 'Unity.exe') : path.join(p, 'Editor', 'Unity');
      if (fs.existsSync(exe)) p = exe;
      else if (fs.existsSync(path.join(p, isWin ? 'Unity.exe' : 'Unity'))) p = path.join(p, isWin ? 'Unity.exe' : 'Unity');
    }
    return { version: String(version), exe: p };
  }).filter((e) => e.version && e.exe && fs.existsSync(e.exe));
}

async function status() {
  const cli = await cliPath();
  const s = { cli, version: null, loggedIn: false, user: '', editors: [], installing: !!installing };
  if (!cli) { cache = s; return s; }
  const v = await run(cli, ['--version'], 8000);
  s.version = (v.out || v.err).trim().split(/\r?\n/)[0] || null;
  const a = await run(cli, ['auth', 'status', '--json'], 15000);
  const env = parseEnvelope(a.out);
  if (env) {
    const d = env.data || {};
    s.loggedIn = env.success !== false && (d.loggedIn === true || d.authenticated === true || !!(d.user || d.email || d.username || d.name));
    s.user = d.email || d.user?.email || d.username || d.user || d.name || '';
    if (typeof s.user !== 'string') s.user = '';
  } else {
    s.loggedIn = a.code === 0 && !/not (logged|signed) in/i.test(a.out + a.err);
  }
  const e = await run(cli, ['editors', '-i', '--json'], 15000);
  const env2 = parseEnvelope(e.out);
  s.editors = env2 ? editorsFrom(env2.data).map(({ version, exe }) => ({ version, exe })) : [];
  extraEditors = s.editors;
  cache = s;
  return s;
}

// ① Unity CLI 설치 (보이는 창에서 winget)
function installCli() {
  if (!isWin) return { opened: false, url: 'https://docs.unity.com/hub/use-unity-cli' };
  spawn('cmd.exe', ['/c', 'start', '"Unity CLI 설치"', 'cmd', '/k', 'winget install --id Unity.CLI -e --accept-package-agreements && echo. && echo 설치가 끝났어요. 이 창을 닫고 My AI Company로 돌아가세요.'], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
  return { opened: true };
}

// ② Unity 계정 로그인 (브라우저가 열린다)
async function login() {
  const cli = await cliPath();
  if (!cli) throw new Error('Unity CLI가 없어요. 먼저 ① Unity CLI 설치를 해 주세요.');
  const child = spawn(cli, ['auth', 'login'], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  return { started: true };
}

// ③ Unity 에디터(LTS) 설치: ndjson 진행 상황을 읽어서 화면에 보낸다
async function installEditor(version = 'lts') {
  if (installing) throw new Error('이미 설치 중이에요');
  const cli = await cliPath();
  if (!cli) throw new Error('Unity CLI가 없어요. 먼저 ① Unity CLI 설치를 해 주세요.');
  if (!/^(lts|latest|default|6|[\d.]+[abfp]\d+)$/.test(String(version))) throw new Error('버전 형식이 이상해요');
  const child = spawn(cli, ['install', version, '--format', 'ndjson', '--non-interactive'], { windowsHide: true, env: { ...process.env, UNITY_NON_INTERACTIVE: '1' } });
  installing = { child, startedAt: Date.now() };
  emit('unity-install', { status: '시작', percent: 0 });
  let buf = '';
  let last = { status: '준비 중', percent: null };
  let result = null;
  const tail = [];
  const onLine = (line) => {
    if (!line.trim()) return;
    let f;
    try { f = JSON.parse(line); } catch { tail.push(line); if (tail.length > 20) tail.shift(); return; }
    if (f.type === 'result') { result = f; return; } // 마지막 결과 프레임
    // 진행 프레임: 이름이 달라도 숫자를 찾아서 % 계산
    const num = (...ks) => { for (const k of ks) { const v = k.split('.').reduce((o, x) => (o == null ? o : o[x]), f); if (typeof v === 'number') return v; } return null; };
    let pct = num('percent', 'percentage', 'progress.percent', 'data.percent');
    if (pct == null) { const p = num('progress', 'data.progress'); if (p != null) pct = p <= 1 ? p * 100 : p; }
    if (pct == null) { const d = num('downloadedBytes', 'bytesDownloaded', 'data.downloadedBytes', 'current'); const t = num('totalBytes', 'data.totalBytes', 'total'); if (d != null && t) pct = (d / t) * 100; }
    const msg = f.message || f.phase || f.stage || f.status || f.step || f.data?.message || f.type || '';
    last = { status: String(msg).slice(0, 80) || last.status, percent: pct != null ? Math.max(0, Math.min(100, Math.floor(pct))) : last.percent };
    emit('unity-install', last);
  };
  child.stdout.on('data', (d) => {
    buf += String(d);
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, nl)); buf = buf.slice(nl + 1); }
  });
  child.stderr.on('data', (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) { tail.push(l); if (tail.length > 20) tail.shift(); } });
  return new Promise((resolve) => {
    child.on('exit', async (code) => {
      if (buf.trim()) onLine(buf);
      installing = null;
      const ok = code === 0 && (!result || result.success !== false);
      const reason =
        code === 3 ? 'Unity 계정 로그인이 필요해요 (② 로그인)' :
        code === 7 ? 'Unity 서버에 연결하지 못했어요. 잠시 뒤 다시 시도하세요' :
        code === 143 || code === null ? '취소했어요' :
        (result?.errors?.[0]?.message || tail.slice(-2).join(' ') || `종료 코드 ${code}`);
      emit('unity-install', ok ? { status: 'success', percent: 100, done: true } : { status: 'error', error: reason, done: true });
      await status().catch(() => {});
      resolve({ ok, error: ok ? null : reason });
    });
    child.on('error', (err) => { installing = null; emit('unity-install', { status: 'error', error: err.message, done: true }); resolve({ ok: false, error: err.message }); });
  });
}

function cancel() {
  try { installing?.child.kill(); } catch {}
  return true;
}

// unity.js가 Hub 경로 말고도 CLI로 설치한 에디터를 찾게
function getExtraEditors() {
  return extraEditors;
}

function cached() {
  return cache;
}
module.exports = { cached, init, status, installCli, login, installEditor, cancel, getExtraEditors, cliPath, _editorsFrom: editorsFrom, _parseEnvelope: parseEnvelope };
