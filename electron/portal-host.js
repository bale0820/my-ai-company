// ▶ 이 PC에서 고객 포털 바로 실행 — Docker·서버 설치 없이 프로그램이 직접 켠다.
//   - 포털은 Node.js 22 이상이 필요(내장 SQLite) → 컴퓨터에 없으면 공식 Node.js를 자동으로 받는다 (SHA-256 확인)
//   - 🌐 인터넷 공개: Cloudflare Tunnel(cloudflared)을 자동으로 받아 연결
//       quick : 계정 없이 임시 https 주소 (켤 때마다 주소가 바뀜, 테스트·시연용)
//       token : 내 도메인 고정 주소 (Cloudflare에서 만든 터널 토큰)
//   - 데이터는 회사 폴더의 portal-data/ 에 저장 → 나중에 서버(미니 PC·클라우드)로 옮길 때 이 폴더만 복사
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

let deps = {}; // { userDataDir, companyDir, portalDir, getSettings, getSecret, saveSecret, bus, download }
let NODE_DIST = 'https://nodejs.org/dist';
let GH_API = 'https://api.github.com';
const st = { portal: null, tunnel: null, publicUrl: '', logs: [], tunnelLogs: [], error: '', busy: '', startedAt: 0 };
const isWin = process.platform === 'win32';

function init(d) {
  deps = d;
  if (d.nodeDist) NODE_DIST = d.nodeDist;
  if (d.ghApi) GH_API = d.ghApi;
}
const emit = () => deps.bus?.emit('portal-host', status());
const root = () => path.join(deps.userDataDir, 'engines');
const dataDir = () => path.join(deps.companyDir, 'portal-data');
const port = () => Number(deps.getSettings().portalPort) || 8080;
const localUrl = () => `http://127.0.0.1:${port()}`;
function log(list, line) {
  for (const l of String(line).split(/\r?\n/)) if (l.trim()) list.push(l.slice(0, 400));
  while (list.length > 200) list.shift();
}

// ── Node.js 22+ 준비 ─────────────────────────────────────────────
const MIN = [22, 13];
const verOk = (v) => { const m = /^v?(\d+)\.(\d+)/.exec(v || ''); return !!m && (+m[1] > MIN[0] || (+m[1] === MIN[0] && +m[2] >= MIN[1])); };
function run(cmd, args, opts = {}) {
  return new Promise((resolve) => execFile(cmd, args, { timeout: 15000, windowsHide: true, ...opts }, (err, out) => resolve(err ? null : String(out).trim())));
}
function bundledNode() {
  const d = path.join(root(), 'node');
  const info = (() => { try { return JSON.parse(fs.readFileSync(path.join(d, 'current.json'), 'utf8')); } catch { return null; } })();
  if (!info) return null;
  const exe = path.join(d, info.folder, isWin ? 'node.exe' : 'bin/node');
  return fs.existsSync(exe) ? { exe, version: info.version, source: '자동 설치' } : null;
}
async function findNode() {
  const b = bundledNode();
  if (b) return b;
  const v = await run('node', ['-v']);
  if (verOk(v)) return { exe: 'node', version: v, source: '컴퓨터에 설치됨' };
  return null;
}
async function installNode() {
  const plat = isWin ? 'win-x64' : process.platform === 'darwin' ? (process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64') : (process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64');
  const ext = isWin ? 'zip' : 'tar.gz';
  const idx = await (await fetch(`${NODE_DIST}/index.json`, { signal: AbortSignal.timeout(20000) })).json();
  const rel = idx.find((r) => /^v22\./.test(r.version) && r.lts && verOk(r.version));
  if (!rel) throw new Error('받을 수 있는 Node.js 22 LTS를 찾지 못했어요');
  const file = `node-${rel.version}-${plat}.${ext}`;
  const sums = await (await fetch(`${NODE_DIST}/${rel.version}/SHASUMS256.txt`, { signal: AbortSignal.timeout(20000) })).text();
  const line = sums.split('\n').find((l) => l.trim().endsWith(' ' + file));
  if (!line) throw new Error(`Node.js 확인 값(SHA-256)을 찾지 못했어요: ${file}`);
  const sha256 = line.trim().split(/\s+/)[0];
  const d = path.join(root(), 'node');
  fs.mkdirSync(d, { recursive: true });
  const dest = path.join(d, file);
  st.busy = `Node.js ${rel.version} 받는 중...`;
  emit();
  await deps.download(`${NODE_DIST}/${rel.version}/${file}`, dest, { id: 'node', sha256, onProgress: (p) => { st.busy = `Node.js ${rel.version} 받는 중 ${p.percent ?? ''}%`; emit(); } });
  const folder = file.replace(`.${ext}`, '');
  fs.rmSync(path.join(d, folder), { recursive: true, force: true });
  if (isWin) {
    const AdmZip = require('adm-zip');
    new AdmZip(dest).extractAllTo(d, true);
  } else {
    await new Promise((res, rej) => execFile('tar', ['-xzf', dest, '-C', d], (e) => (e ? rej(e) : res())));
  }
  fs.rmSync(dest, { force: true });
  fs.writeFileSync(path.join(d, 'current.json'), JSON.stringify({ version: rel.version, folder }));
  return bundledNode();
}

// ── cloudflared 준비 ─────────────────────────────────────────────
function cloudflaredPath() {
  const exe = path.join(root(), 'cloudflared', isWin ? 'cloudflared.exe' : 'cloudflared');
  return fs.existsSync(exe) ? exe : null;
}
async function installCloudflared() {
  const want = isWin ? 'cloudflared-windows-amd64.exe' : process.platform === 'darwin' ? null : (process.arch === 'arm64' ? 'cloudflared-linux-arm64' : 'cloudflared-linux-amd64');
  if (!want) throw new Error('이 운영체제에서는 자동 설치를 지원하지 않아요');
  const res = await fetch(`${GH_API}/repos/cloudflare/cloudflared/releases/latest`, { headers: { 'User-Agent': 'my-ai-company', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`cloudflared 정보를 가져오지 못했어요 (HTTP ${res.status})`);
  const rel = await res.json();
  const a = (rel.assets || []).find((x) => x.name === want);
  if (!a) throw new Error('cloudflared 설치 파일을 찾지 못했어요');
  const sha256 = String(a.digest || '').replace(/^sha256:/, '') || null;
  const d = path.join(root(), 'cloudflared');
  fs.mkdirSync(d, { recursive: true });
  const dest = path.join(d, isWin ? 'cloudflared.exe' : 'cloudflared');
  st.busy = `Cloudflare Tunnel ${rel.tag_name} 받는 중...`;
  emit();
  await deps.download(a.browser_download_url, dest, { id: 'cloudflared', sha256, size: a.size, onProgress: (p) => { st.busy = `Cloudflare Tunnel 받는 중 ${p.percent ?? ''}%`; emit(); } });
  if (!isWin) fs.chmodSync(dest, 0o755);
  return dest;
}

// ── 포털 켜기·끄기 ───────────────────────────────────────────────
function token() {
  let t = deps.getSecret('MYCO_PORTAL_TOKEN');
  if (!t || t.length < 32) {
    t = crypto.randomBytes(36).toString('base64url');
    deps.saveSecret('MYCO_PORTAL_TOKEN', t);
  }
  return t;
}

async function waitHealthy(ms = 15000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(localUrl() + '/api/health', { signal: AbortSignal.timeout(1500) });
      if (r.ok) return true;
    } catch {}
    if (!st.portal) return false;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function start() {
  if (st.portal) return status();
  if (st.busy) throw new Error(st.busy);
  st.error = '';
  try {
    let node = await findNode();
    if (!node) node = await installNode();
    const s = deps.getSettings();
    const tunnelOn = s.portalTunnel === 'quick' || s.portalTunnel === 'token';
    fs.mkdirSync(path.join(dataDir(), 'files'), { recursive: true });
    const env = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: undefined,
      PORT: String(port()),
      DATA_DIR: dataDir(),
      ADMIN_TOKEN: token(),
      PORTAL_NAME: String(s.portalName || `${s.companyName || 'My AI Company'} 고객 포털`).slice(0, 60),
      COOKIE_SECURE: tunnelOn ? 'true' : 'false', // https(터널)로 공개할 때만 Secure 쿠키
      TRUST_PROXY: 'loopback', // 같은 PC의 cloudflared만 믿는다 (다른 기기가 IP를 속일 수 없게)
      OPEN_SIGNUP: 'false',
    };
    for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GITHUB_TOKEN', 'MYCO_PORTAL_TOKEN', 'MYCO_TUNNEL_TOKEN', 'ELECTRON_RUN_AS_NODE']) delete env[k];
    env.ADMIN_TOKEN = token();
    st.busy = '고객 포털 켜는 중...';
    emit();
    await killOrphan();
    st.logs = [];
    const proc = spawn(node.exe, ['--no-warnings=ExperimentalWarning', path.join(deps.portalDir, 'server.js')], { cwd: deps.portalDir, env, windowsHide: true });
    st.portal = { proc, node: node.version, source: node.source };
    try { fs.writeFileSync(pidFile(), String(proc.pid)); } catch {}
    st.startedAt = Date.now();
    proc.stdout.on('data', (b) => log(st.logs, b));
    proc.stderr.on('data', (b) => log(st.logs, b));
    proc.on('exit', (code) => {
      if (st.portal?.proc === proc) {
        st.portal = null;
        if (code && !st.stopping) st.error = `고객 포털이 멈췄어요 (코드 ${code}). ${st.logs.slice(-2).join(' / ')}`;
        stopTunnel();
        emit();
      }
    });
    const ok = await waitHealthy();
    if (!ok) {
      const all = st.logs.join('\n');
      const why = st.logs.slice(-3).join(' / ');
      await stop();
      throw new Error(/EADDRINUSE/.test(all) ? `포트 ${port()}을(를) 다른 프로그램이 쓰고 있어요. 설정에서 포트를 바꿔 주세요.` : `고객 포털을 켜지 못했어요. ${why}`);
    }
    st.busy = '';
    emit();
    if (tunnelOn) await startTunnel().catch((e) => { st.error = '🌐 인터넷 공개 실패: ' + e.message; });
    return status();
  } catch (err) {
    st.error = err.message;
    throw err;
  } finally {
    st.busy = '';
    emit();
  }
}

// 프로그램이 강제로 꺼졌을 때 남은 포털 정리: 우리 토큰으로 응답하는 포털일 때만 그 pid를 끈다
const pidFile = () => path.join(dataDir(), 'portal.pid');
async function killOrphan() {
  let pid = 0;
  try { pid = Number(fs.readFileSync(pidFile(), 'utf8')) || 0; } catch { return; }
  if (!pid) return;
  try {
    const r = await fetch(localUrl() + '/api/admin/stats', { headers: { Authorization: `Bearer ${token()}` }, signal: AbortSignal.timeout(1500) });
    if (r.ok) {
      process.kill(pid);
      for (let i = 0; i < 20; i++) {
        await new Promise((res) => setTimeout(res, 150));
        try { await fetch(localUrl() + '/api/health', { signal: AbortSignal.timeout(500) }); } catch { break; }
      }
    }
  } catch {}
  try { fs.rmSync(pidFile(), { force: true }); } catch {}
}

async function stop() {
  st.stopping = true;
  stopTunnel();
  const p = st.portal?.proc;
  st.portal = null;
  if (p) {
    p.kill();
    await new Promise((r) => { const t = setTimeout(r, 3000); p.once('exit', () => { clearTimeout(t); r(); }); });
  }
  st.stopping = false;
  try { fs.rmSync(pidFile(), { force: true }); } catch {}
  emit();
  return status();
}

async function restart() {
  await stop();
  return start();
}

// ── 🌐 Cloudflare Tunnel ────────────────────────────────────────
async function startTunnel() {
  const s = deps.getSettings();
  if (st.tunnel) return;
  const mode = s.portalTunnel;
  if (mode !== 'quick' && mode !== 'token') return;
  let exe = cloudflaredPath();
  if (!exe) exe = await installCloudflared();
  const args = mode === 'quick'
    ? ['tunnel', '--no-autoupdate', '--url', localUrl()]
    : ['tunnel', '--no-autoupdate', 'run'];
  const env = { ...process.env };
  for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GITHUB_TOKEN', 'MYCO_PORTAL_TOKEN']) delete env[k];
  if (mode === 'token') {
    const t = deps.getSecret('MYCO_TUNNEL_TOKEN');
    if (!t) throw new Error('Cloudflare 터널 토큰을 먼저 저장하세요');
    env.TUNNEL_TOKEN = t; // 명령줄에 토큰이 보이지 않게 환경변수로 전달
  }
  st.tunnelLogs = [];
  st.publicUrl = mode === 'token' ? String(s.portalPublicUrl || '') : '';
  const proc = spawn(exe, args, { env, windowsHide: true });
  st.tunnel = { proc, mode };
  const onData = (b) => {
    log(st.tunnelLogs, b);
    const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(String(b));
    if (m && mode === 'quick' && st.publicUrl !== m[0]) { st.publicUrl = m[0]; emit(); }
  };
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);
  proc.on('exit', () => {
    if (st.tunnel?.proc === proc) { st.tunnel = null; if (mode === 'quick') st.publicUrl = ''; emit(); }
  });
  if (mode === 'quick') {
    const until = Date.now() + 30000;
    while (!st.publicUrl && st.tunnel && Date.now() < until) await new Promise((r) => setTimeout(r, 300));
    if (!st.publicUrl) {
      stopTunnel();
      throw new Error(`임시 주소를 받지 못했어요. ${st.tunnelLogs.slice(-2).join(' / ')}`);
    }
  }
  emit();
}
function stopTunnel() {
  const t = st.tunnel?.proc;
  st.tunnel = null;
  if (t) t.kill();
  if (deps.getSettings().portalTunnel !== 'token') st.publicUrl = '';
}

// 같은 와이파이의 다른 기기에서 들어올 주소
function lanUrls() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal && !/^169\.254\./.test(a.address)) out.push(`http://${a.address}:${port()}`);
  }
  return out;
}

function status() {
  const s = deps.getSettings?.() || {};
  return {
    running: !!st.portal,
    node: st.portal?.node || bundledNode()?.version || '',
    startedAt: st.portal ? st.startedAt : 0,
    port: port(),
    localUrl: localUrl(),
    lanUrls: st.portal ? lanUrls() : [],
    tunnel: s.portalTunnel || 'off',
    tunnelRunning: !!st.tunnel,
    publicUrl: st.publicUrl,
    hasCloudflared: !!(deps.userDataDir && cloudflaredPath()),
    dataDir: deps.companyDir ? dataDir() : '',
    busy: st.busy,
    error: st.error,
    logs: st.logs.slice(-40),
    tunnelLogs: st.tunnelLogs.slice(-20),
  };
}

// 고객에게 알려 줄 주소: 인터넷 공개 주소 > 같은 와이파이 주소 > 이 PC
function shareUrl() {
  return st.publicUrl || (st.portal ? lanUrls()[0] : '') || localUrl();
}

function stopAll() {
  stopTunnel();
  if (st.portal?.proc) { st.stopping = true; st.portal.proc.kill(); st.portal = null; }
}

module.exports = { init, start, stop, restart, startTunnel, stopTunnel, status, localUrl, shareUrl, stopAll, _verOk: verOk };
