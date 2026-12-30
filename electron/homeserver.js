// 🏠 집 PC를 서버로: 작업 프로그램에서 버튼만으로 고객 포털 서버 설치·관리 (Windows + WSL2)
//   - 서버 파일은 프로그램 안에 들어 있는 portal/ 을 그대로 쓴다 (git·GitHub 토큰 필요 없음)
//   - WSL 안에서 root로 실행해서 sudo 비밀번호를 묻지 않는다 (/opt/myco-portal)
//   - Docker: Docker Desktop(WSL 연동)이 있으면 그걸, 없으면 WSL 안에 Docker를 설치 (systemd 자동 켜기)
//   - 설치가 끝나면 이 프로그램은 자동 연결(localhost), 노트북용 🔗 연결 코드를 보여 준다
//   - 부수 설정: 전원 연결 시 절전 끄기, Windows 시작 시 프로그램 자동 실행, WSL 깨워 두기
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

let deps = {}; // { portalDir, bus, getSettings, setSettings, applyCode(code, urlOverride), app, runner? }
const INSTALL_DIR = '/opt/myco-portal';
const D = () => deps.installDir || INSTALL_DIR;
const st = { busy: '', log: [], keep: null, lastCode: '' };

function init(d) { deps = d; }
const isWin = () => (deps.platform || process.platform) === 'win32';
function emit() { deps.bus?.emit('homeserver-changed', { busy: st.busy }); }
function addLog(t) {
  const clean = String(t).replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, '');
  for (const line of clean.split('\n')) if (line.trim()) st.log.push(line.slice(0, 400));
  st.log = st.log.slice(-200);
  deps.bus?.emit('homeserver-log', { line: clean.slice(-400) });
}

// ── 명령 실행 ────────────────────────────────────────────────────
// wsl.exe 출력은 UTF-16LE일 때가 많다 (wsl -l 등)
function decodeOut(buf) {
  if (buf.length >= 2 && buf.includes(0) && buf[1] === 0) return buf.toString('utf16le').replace(/\u0000/g, '');
  return buf.toString('utf8');
}
function run(cmd, args, { timeout = 120000, input, stream = false } = {}) {
  if (deps.runner) return deps.runner(cmd, args, { timeout, input, stream, onData: stream ? addLog : null });
  return new Promise((resolve) => {
    let out = Buffer.alloc(0);
    let child;
    try { child = spawn(cmd, args, { windowsHide: true }); } catch (err) { return resolve({ code: -1, out: err.message }); }
    const add = (b) => { out = Buffer.concat([out, b]); if (stream) addLog(decodeOut(b)); };
    child.stdin.on('error', () => {});
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    if (input !== undefined) { child.stdin.write(input); }
    child.stdin.end();
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeout);
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: -1, out: err.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out: decodeOut(out) }); });
  });
}
const wsl = (distro, script, opts) => run('wsl.exe', ['-d', distro, '-u', 'root', '--', 'bash', '-lc', script], opts);
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// 윈도우 경로 → WSL 경로 (C:\a\b → /mnt/c/a/b)
function wslPath(p) {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(p);
  return m ? `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}` : p.replace(/\\/g, '/');
}
function pickDistro(list) {
  const ok = list.filter((n) => n && !/^docker-desktop/i.test(n));
  return ok.find((n) => /ubuntu/i.test(n)) || ok[0] || '';
}
function parseCode(out) { return (/MYCO1-[A-Za-z0-9_-]+/.exec(String(out)) || [])[0] || ''; }
function parsePowerIndex(out) {
  // powercfg /q … : "Current AC Power Setting Index: 0x00000000" (한국어 Windows: "현재 AC 전원 설정 인덱스")
  const m = /(?:AC Power Setting Index|AC 전원 설정 인덱스)\s*:\s*0x([0-9a-f]+)/i.exec(String(out));
  return m ? parseInt(m[1], 16) : null;
}

// ── 상태 확인 ────────────────────────────────────────────────────
async function check() {
  const r = { windows: isWin(), wsl: false, distros: [], distro: '', systemd: false, docker: 'unknown', dockerDesktop: false, installed: false, running: false, sleepOff: null, autoStart: false, code: st.lastCode, busy: st.busy, keepAlive: !!st.keep };
  if (!r.windows) return r;
  const l = await run('wsl.exe', ['-l', '-q'], { timeout: 15000 });
  if (l.code === 0) {
    r.wsl = true;
    r.distros = l.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    r.distro = deps.getSettings().homeDistro && r.distros.includes(deps.getSettings().homeDistro) ? deps.getSettings().homeDistro : pickDistro(r.distros);
  }
  r.dockerDesktop = fs.existsSync(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Docker', 'Docker', 'Docker Desktop.exe'));
  if (r.distro) {
    const q = await wsl(r.distro, `ps -p 1 -o comm= 2>/dev/null; docker info >/dev/null 2>&1 && echo DOCKER_OK || (command -v docker >/dev/null && echo DOCKER_CLI || echo DOCKER_NONE); [ -f ${D()}/.env ] && echo INSTALLED; curl -fsS -m 3 http://127.0.0.1:$(grep -E '^PORT=' ${D()}/.env 2>/dev/null | cut -d= -f2 | grep . || echo 8080)/api/health >/dev/null 2>&1 && echo RUNNING; true`, { timeout: 30000 });
    r.systemd = /^systemd/m.test(q.out);
    r.docker = /DOCKER_OK/.test(q.out) ? 'ok' : /DOCKER_CLI/.test(q.out) ? 'stopped' : 'none';
    r.installed = /INSTALLED/.test(q.out);
    r.running = /RUNNING/.test(q.out);
  }
  const p = await run('powercfg', ['/q', 'SCHEME_CURRENT', 'SUB_SLEEP', 'STANDBYIDLE'], { timeout: 10000 });
  const idx = parsePowerIndex(p.out);
  r.sleepOff = idx === null ? null : idx === 0;
  try { r.autoStart = !!deps.app?.getLoginItemSettings().openAtLogin; } catch {}
  return r;
}

// ── 단계별 버튼 ──────────────────────────────────────────────────
function busy(label, fn) {
  if (st.busy) return Promise.reject(new Error(`지금 「${st.busy}」 중이에요. 끝난 뒤에 해 주세요`));
  st.busy = label;
  emit();
  return Promise.resolve().then(fn).finally(() => { st.busy = ''; emit(); });
}

// WSL이 없을 때: 관리자 PowerShell로 설치 (UAC 확인 → 재부팅 → Ubuntu 한 번 열어 사용자 만들기)
function installWsl() {
  return busy('WSL 설치', async () => {
    const r = await run('powershell.exe', ['-NoProfile', '-Command', "Start-Process wsl.exe -ArgumentList '--install','-d','Ubuntu' -Verb RunAs"], { timeout: 30000 });
    if (r.code !== 0) throw new Error('관리자 권한 창을 열지 못했어요: ' + r.out.slice(0, 200));
    return { message: '관리자 확인 창에서 「예」를 누르면 설치가 시작돼요. 끝나면 PC를 다시 시작하고, 시작 메뉴의 Ubuntu를 한 번 열어 사용자 이름·비밀번호를 만든 뒤 여기서 「다시 확인」을 누르세요.' };
  });
}

// Docker Desktop이 없거나 꺼져 있을 때: WSL 안에 systemd 켜기 (Docker 엔진은 설치 단계에서 portal.sh가 설치)
async function ensureSystemd(distro) {
  const q = await wsl(distro, 'ps -p 1 -o comm=', { timeout: 20000 });
  if (/^systemd/m.test(q.out)) return false;
  addLog('⚙️ WSL에서 systemd를 켜요 (Docker 서비스가 자동으로 돌게)');
  await wsl(distro, "touch /etc/wsl.conf; grep -q '^systemd=true' /etc/wsl.conf || printf '\\n[boot]\\nsystemd=true\\n' >> /etc/wsl.conf", { timeout: 20000 });
  await run('wsl.exe', ['--terminate', distro], { timeout: 30000 });
  await new Promise((r) => setTimeout(r, 3000));
  const again = await wsl(distro, 'ps -p 1 -o comm=', { timeout: 60000 });
  if (!/^systemd/m.test(again.out)) throw new Error('systemd를 켜지 못했어요. WSL을 최신으로 업데이트하세요: PowerShell에서 wsl --update');
  return true;
}

// 프로그램 안의 서버 파일 → WSL /opt/myco-portal (설정·데이터는 그대로)
async function copyFiles(distro) {
  const src = wslPath(deps.portalDir);
  addLog(`📦 서버 파일 복사: ${deps.portalDir} → ${D()}`);
  const r = await wsl(distro, `set -e; mkdir -p ${D()}; tar -C ${shq(src)} --exclude=node_modules --exclude=data --exclude=.env --exclude=test -cf - . | tar -C ${D()} --no-same-owner -xf -; sed -i 's/\\r$//' ${D()}/portal.sh; chmod +x ${D()}/portal.sh; echo COPIED`, { timeout: 120000, stream: true });
  if (!/COPIED/.test(r.out)) throw new Error('서버 파일을 복사하지 못했어요');
}

async function connectThisApp(code) {
  if (!code) return null;
  st.lastCode = code;
  // 이 PC의 프로그램은 localhost로 (방화벽·와이파이 상관없이 가장 빠르고 확실)
  const port = deps.getSettings().homePort || 8080;
  return deps.applyCode(code, `http://localhost:${port}`);
}

function install({ name = '', distro: want = '' } = {}) {
  return busy('서버 설치', async () => {
    st.log = [];
    const c = await check();
    if (!c.windows) throw new Error('Windows에서만 쓸 수 있어요. Linux 서버는 ./portal.sh install 을 쓰세요');
    if (!c.wsl || !c.distros.length) throw new Error('WSL(Ubuntu)이 없어요. 먼저 「WSL 설치」를 누르세요');
    const distro = want && c.distros.includes(want) ? want : c.distro;
    deps.setSettings({ homeDistro: distro });
    if (c.docker !== 'ok' && c.dockerDesktop) {
      // Docker Desktop이 있으면 먼저 켜 본다 (최대 2분)
      addLog('🐳 Docker Desktop을 켜요...');
      try { spawn(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Docker', 'Docker', 'Docker Desktop.exe'), [], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); } catch {}
      for (let i = 0; i < 24 && c.docker !== 'ok'; i++) {
        await new Promise((r) => setTimeout(r, deps.waitMs ?? 5000));
        const q = await wsl(distro, 'docker info >/dev/null 2>&1 && echo DOCKER_OK; true', { timeout: 20000 });
        if (/DOCKER_OK/.test(q.out)) c.docker = 'ok';
      }
      if (c.docker === 'ok') addLog('✅ Docker Desktop 켜짐');
      else if (c.docker === 'stopped') throw new Error('Docker Desktop이 켜지지 않았어요. Docker Desktop을 직접 열어 고래 아이콘이 초록색(Running)이 된 뒤 다시 설치를 누르세요');
    }
    if (c.docker !== 'ok') {
      if (c.dockerDesktop) addLog('ℹ️ Docker Desktop이 꺼져 있거나 WSL 연동이 꺼져 있어요. Docker Desktop 없이 WSL 안에 Docker를 설치해서 써요 (Docker Desktop을 쓰려면: Settings → Resources → WSL integration → Ubuntu 켜기 후 다시 설치)');
      await ensureSystemd(distro);
    }
    await copyFiles(distro);
    addLog('🚀 설치 시작 (처음엔 Docker 설치·빌드로 3~10분)');
    const r = await wsl(distro, `cd ${D()} && PORTAL_NAME=${shq(name || deps.getSettings().portalName || 'My AI Company 고객 포털')} ./portal.sh install </dev/null`, { timeout: 30 * 60 * 1000, stream: true });
    const code = parseCode(r.out);
    if (r.code !== 0 || !code) throw new Error('설치가 끝나지 않았어요. 아래 기록의 마지막 줄을 확인하세요');
    const applied = await connectThisApp(code);
    keepAlive(true);
    return { code, applied };
  });
}

function portalCmd(label, sub) {
  return busy(label, async () => {
    const distro = deps.getSettings().homeDistro || (await check()).distro;
    if (!distro) throw new Error('WSL(Ubuntu)을 찾지 못했어요');
    const r = await wsl(distro, `cd ${D()} && ./portal.sh ${sub} </dev/null`, { timeout: 15 * 60 * 1000, stream: true });
    const code = parseCode(r.out);
    if (code) st.lastCode = code;
    if (r.code !== 0) throw new Error('실패했어요. 아래 기록을 확인하세요');
    return { code, out: r.out.slice(-3000) };
  });
}
const tunnel = () => portalCmd('인터넷 공개', 'tunnel');
const connectCode = () => portalCmd('연결 코드', 'connect');
const status = () => portalCmd('상태 확인', 'status');
async function update() {
  const distro = deps.getSettings().homeDistro || (await check()).distro;
  await busy('파일 복사', () => copyFiles(distro));
  const r = await portalCmd('서버 업데이트', 'update');
  return r;
}
const restart = () => portalCmd('다시 켜기', 'start');

// ── 부수 설정 ────────────────────────────────────────────────────
// 전원 연결 시 절전·최대 절전 안 함 (끄면 30분으로 되돌림)
async function setSleepOff(on) {
  const v = on ? '0' : '30';
  for (const k of ['standby-timeout-ac', 'hibernate-timeout-ac']) {
    const r = await run('powercfg', ['/change', k, v], { timeout: 10000 });
    if (r.code !== 0) throw new Error('전원 설정을 바꾸지 못했어요: ' + r.out.slice(0, 200));
  }
  return { sleepOff: on };
}
// Windows에 로그인하면 이 프로그램 자동 실행
function setAutoStart(on) {
  deps.app.setLoginItemSettings({ openAtLogin: !!on });
  return { autoStart: !!on };
}
// Docker Desktop 없이 WSL 안 Docker를 쓸 때: 프로그램이 켜져 있는 동안 WSL이 잠들지 않게
function keepAlive(on) {
  if (!isWin()) return false;
  if (on && !st.keep) {
    const distro = deps.getSettings().homeDistro;
    if (!distro) return false;
    try {
      st.keep = spawn('wsl.exe', ['-d', distro, '-u', 'root', '--', 'sleep', 'infinity'], { windowsHide: true, stdio: 'ignore' });
      st.keep.on('exit', () => { st.keep = null; });
      st.keep.on('error', () => { st.keep = null; });
    } catch { st.keep = null; }
  } else if (!on && st.keep) { try { st.keep.kill(); } catch {} st.keep = null; }
  return !!st.keep;
}
function boot() {
  const s = deps.getSettings();
  if (isWin() && s.homeDistro && s.homeKeepAlive !== false) keepAlive(true);
}
const logs = () => st.log.slice(-200);
function stopAll() { keepAlive(false); }

module.exports = { init, check, installWsl, install, tunnel, connectCode, status, update, restart, setSleepOff, setAutoStart, keepAlive, boot, logs, stopAll, _wslPath: wslPath, _pickDistro: pickDistro, _parseCode: parseCode, _parsePowerIndex: parsePowerIndex, _decodeOut: decodeOut, INSTALL_DIR };
