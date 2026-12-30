// 🧪 실험실: Docker 컨테이너로 만든 격리된 가상 공간
//   - 내 PC 파일·프로그램 설정·비밀 데이터·토큰이 들어가지 않는다 (호스트 폴더 연결 없음)
//   - 컨테이너 안의 /work 는 실험실 전용 저장 공간(Docker 볼륨)
//   - 메모리 4GB · CPU 2개 · 프로세스 1024개 제한, 권한 상승 금지
//   - 🌐 인터넷 켜기/끄기 (끄면 밖으로 아무것도 못 보냄)
//   - 직원 AI는 실험실 안에서만 명령을 실행한다 (lab-agent.js) → 결재 없이 마음껏 실험
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { randomUUID } = require('crypto');

let deps = {}; // { dataDir, getSettings, platform?, runner?, bus? }
const LABEL = 'myco-lab=1';
const IMAGES = [
  { id: 'ubuntu:24.04', label: '🐧 우분투 (기본, 뭐든 설치)' },
  { id: 'node:22', label: '🟩 Node.js 22' },
  { id: 'python:3.12', label: '🐍 Python 3.12' },
];
const LIMITS = ['--memory', '4g', '--cpus', '2', '--pids-limit', '1024', '--security-opt', 'no-new-privileges'];
const MAX_OUT = 200 * 1024;

function init(d) { deps = d; }
const isWin = () => (deps.platform || process.platform) === 'win32';
const file = () => path.join(deps.dataDir, 'labs', 'labs.json');
function load() { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return []; } }
function save(list) { fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(file(), JSON.stringify(list, null, 2)); deps.bus?.emit('lab-changed', {}); }
const cname = (id) => `myco-lab-${id}`;
function get(id) { const l = load().find((x) => x.id === id); if (!l) throw new Error('실험실을 찾지 못했어요'); return l; }

// ── docker 실행 (Windows: Docker Desktop의 docker → 없으면 WSL 안 docker) ──
function spawnRun(cmd, args, { timeout = 120000, input, onData, signal } = {}) {
  if (deps.runner) return deps.runner(cmd, args, { timeout, input, onData });
  return new Promise((resolve) => {
    let out = '';
    let cut = false;
    let child;
    try { child = spawn(cmd, args, { windowsHide: true }); } catch (err) { return resolve({ code: -1, out: err.message }); }
    const add = (b) => {
      const t = b.toString('utf8');
      onData?.(t);
      if (out.length < MAX_OUT) out += t; else cut = true;
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    child.stdin.on('error', () => {});
    if (input !== undefined) child.stdin.write(input);
    child.stdin.end();
    const kill = () => { try { child.kill(); } catch {} };
    const timer = setTimeout(() => { out += `\n⏱️ ${Math.round(timeout / 1000)}초가 지나서 멈췄어요`; kill(); }, timeout);
    signal?.addEventListener?.('abort', kill, { once: true });
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: -1, out: err.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out: cut ? out + '\n…(출력이 너무 길어 잘랐어요)' : out }); });
  });
}
let via = null; // 'docker' | 'wsl'
async function docker(args, opts) {
  if (!via) await check();
  if (via === 'wsl') {
    const distro = deps.getSettings().homeDistro || 'Ubuntu';
    return spawnRun('wsl.exe', ['-d', distro, '-u', 'root', '--', 'docker', ...args], opts);
  }
  return spawnRun('docker', args, opts);
}
async function check() {
  const r = await spawnRun('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 20000 });
  if (r.code === 0) { via = 'docker'; return { ok: true, via, version: r.out.trim() }; }
  if (isWin()) {
    const distro = deps.getSettings().homeDistro || 'Ubuntu';
    const w = await spawnRun('wsl.exe', ['-d', distro, '-u', 'root', '--', 'docker', 'info', '--format', '{{.ServerVersion}}'], { timeout: 30000 });
    if (w.code === 0) { via = 'wsl'; return { ok: true, via, version: w.out.trim() }; }
  }
  via = null;
  return { ok: false, error: 'Docker가 켜져 있지 않아요. Docker Desktop을 켜거나, 🤝 고객 → 서버 연결 → 🏠 이 PC를 서버로에서 먼저 설치하세요 (그때 Docker도 같이 준비돼요)' };
}
// WSL docker로 docker cp 할 때 윈도우 경로 → /mnt/c/...
function hostPath(p) {
  if (via !== 'wsl') return p;
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(p);
  return m ? `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}` : p;
}
async function must(args, opts, msg) {
  const r = await docker(args, opts);
  if (r.code !== 0) throw new Error(`${msg}: ${r.out.trim().split('\n').slice(-3).join(' ').slice(0, 300)}`);
  return r;
}

// ── 실험실 관리 ──────────────────────────────────────────────────
async function list() {
  const labs = load();
  let states = {};
  try {
    const r = await docker(['ps', '-a', '--filter', `label=${LABEL}`, '--format', '{{.Names}}|{{.State}}'], { timeout: 20000 });
    for (const line of r.out.split('\n')) { const [n, s] = line.trim().split('|'); if (n) states[n] = s; }
  } catch {}
  return labs.map((l) => ({ ...l, state: states[cname(l.id)] || 'missing' }));
}

async function runContainer(lab) {
  await must(['volume', 'create', '--label', LABEL, cname(lab.id)], { timeout: 30000 }, '저장 공간을 만들지 못했어요');
  await must(['run', '-d', '--name', cname(lab.id), '--hostname', 'lab', '--label', LABEL, ...LIMITS,
    ...(lab.network ? [] : ['--network', 'none']),
    '-v', `${cname(lab.id)}:/work`, '-w', '/work', '-e', 'TERM=xterm', '-e', 'DEBIAN_FRONTEND=noninteractive',
    lab.image, 'sleep', 'infinity'], { timeout: 15 * 60 * 1000, onData: (t) => deps.bus?.emit('lab-log', { id: lab.id, text: t }) }, '실험실을 만들지 못했어요');
}

async function create({ name = '', image = 'ubuntu:24.04', network = true } = {}) {
  if (!IMAGES.some((i) => i.id === image)) throw new Error('지원하지 않는 이미지예요');
  const c = await check();
  if (!c.ok) throw new Error(c.error);
  const lab = { id: randomUUID().slice(0, 8), name: String(name).trim().slice(0, 40) || `실험실 ${load().length + 1}`, image, network: !!network, created: Date.now(), history: [] };
  deps.bus?.emit('lab-log', { id: lab.id, text: `📦 ${image} 내려받는 중 (처음 한 번만, 1~3분)...\n` });
  await runContainer(lab);
  save([...load(), lab]);
  return lab;
}

async function start(id) { get(id); await must(['start', cname(id)], {}, '켜지 못했어요'); return { ok: true }; }
async function stop(id) { get(id); await must(['stop', '-t', '2', cname(id)], {}, '끄지 못했어요'); return { ok: true }; }

async function remove(id) {
  get(id);
  await docker(['rm', '-f', cname(id)], { timeout: 60000 });
  await docker(['volume', 'rm', '-f', cname(id)], { timeout: 60000 });
  save(load().filter((l) => l.id !== id));
  return { ok: true };
}

// 🧹 처음 상태로: 컨테이너·저장 공간을 지우고 같은 설정으로 새로 만든다
async function reset(id) {
  const lab = get(id);
  await docker(['rm', '-f', cname(id)], { timeout: 60000 });
  await docker(['volume', 'rm', '-f', cname(id)], { timeout: 60000 });
  await runContainer(lab);
  save(load().map((l) => (l.id === id ? { ...l, history: [] } : l)));
  return { ok: true };
}

async function setNetwork(id, on) {
  const lab = get(id);
  if (!!on === !!lab.network) return { network: lab.network };
  if (on) {
    await docker(['network', 'disconnect', 'none', cname(id)], { timeout: 20000 });
    await must(['network', 'connect', 'bridge', cname(id)], { timeout: 20000 }, '인터넷을 켜지 못했어요');
  } else {
    await must(['network', 'disconnect', 'bridge', cname(id)], { timeout: 20000 }, '인터넷을 끄지 못했어요');
    await docker(['network', 'connect', 'none', cname(id)], { timeout: 20000 });
  }
  save(load().map((l) => (l.id === id ? { ...l, network: !!on } : l)));
  return { network: !!on };
}

async function ensureRunning(id) {
  get(id);
  const r = await docker(['inspect', '-f', '{{.State.Running}}', cname(id)], { timeout: 20000 });
  if (r.code !== 0) throw new Error('실험실 컨테이너가 없어요. 🧹 처음 상태로를 누르면 다시 만들어요');
  if (r.out.trim() !== 'true') await must(['start', cname(id)], {}, '실험실을 켜지 못했어요');
}

// ⌨️ 명령 실행 (실험실 안에서만)
async function exec(id, command, { timeout = 10 * 60 * 1000, onData, signal, record = true } = {}) {
  const cmd = String(command || '').trim();
  if (!cmd) throw new Error('명령이 비었어요');
  await ensureRunning(id);
  const emit = (t) => { onData?.(t); deps.bus?.emit('lab-log', { id, text: t }); };
  emit(`\n$ ${cmd}\n`);
  let r = await docker(['exec', '-i', '-w', '/work', cname(id), 'bash', '-lc', cmd], { timeout, onData: emit, signal });
  if (r.code !== 0 && /executable file not found|"bash": /.test(r.out)) r = await docker(['exec', '-i', '-w', '/work', cname(id), 'sh', '-c', cmd], { timeout, onData: emit, signal });
  if (record) {
    save(load().map((l) => (l.id === id ? { ...l, history: [...(l.history || []), { cmd, code: r.code, at: Date.now() }].slice(-100) } : l)));
  }
  return { code: r.code, out: r.out };
}

async function readFile(id, p) {
  await ensureRunning(id);
  const r = await docker(['exec', cname(id), 'sh', '-c', 'head -c 100000 -- "$1"', '_', String(p)], { timeout: 30000 });
  if (r.code !== 0) throw new Error(r.out.trim() || '읽지 못했어요');
  return r.out;
}
async function writeFile(id, p, content) {
  await ensureRunning(id);
  const r = await docker(['exec', '-i', '-w', '/work', cname(id), 'sh', '-c', 'mkdir -p -- "$(dirname -- "$1")" && cat > "$1"', '_', String(p)], { timeout: 30000, input: String(content) });
  if (r.code !== 0) throw new Error(r.out.trim() || '쓰지 못했어요');
  return { ok: true };
}
async function listFiles(id, p = '/work') {
  await ensureRunning(id);
  const r = await docker(['exec', '-w', '/work', cname(id), 'sh', '-c', 'cd -- "$1" && find . -maxdepth 2 \\( -name node_modules -o -name .git -o -name .venv \\) -prune -o -print | head -300', '_', String(p)], { timeout: 30000 });
  return r.out;
}

// 🐙 깃허브 저장소 가져오기 (인터넷 필요) → 읽어 볼 안내 파일 찾기
function checkRepoUrl(url) {
  const u = String(url || '').trim().replace(/\/+$/, '').replace(/\.git$/, '');
  const m = /^https:\/\/(github\.com|gitlab\.com|codeberg\.org)\/([\w.-]+)\/([\w.-]+)$/.exec(u);
  if (!m) throw new Error('https://github.com/주인/저장소 형태의 주소를 넣어 주세요');
  return { url: u + '.git', host: m[1], owner: m[2], repo: m[3] };
}
async function cloneRepo(id, url) {
  const repo = checkRepoUrl(url);
  const lab = get(id);
  if (!lab.network) throw new Error('인터넷이 꺼져 있어요. 🌐 인터넷을 켠 뒤 가져오고, 다 받으면 다시 끄세요');
  const dir = repo.repo;
  const r = await exec(id, `command -v git >/dev/null || (apt-get update -qq && apt-get install -y -qq git ca-certificates >/dev/null) ; rm -rf -- ${JSON.stringify(dir)} && git clone --depth 1 ${JSON.stringify(repo.url)} ${JSON.stringify(dir)} && cd ${JSON.stringify(dir)} && rm -rf .blood && echo "--- 안내 파일 ---" && find . -maxdepth 3 \\( -iname 'README*' -o -iname 'SKILL.md' -o -iname 'AGENTS.md' -o -iname 'CLAUDE.md' -o -iname 'INSTALL*' \\) -not -path './node_modules/*' | head -20`, { timeout: 10 * 60 * 1000 });
  if (r.code !== 0) throw new Error('가져오지 못했어요. 아래 기록을 확인하세요');
  const docs = (r.out.split('--- 안내 파일 ---')[1] || '').split('\n').map((s) => s.trim()).filter((s) => s.startsWith('./')).map((s) => `/work/${dir}/${s.slice(2)}`);
  return { dir: `/work/${dir}`, docs };
}

// 📥 내 PC 파일 → 실험실 / 📤 실험실 파일 → 내 PC (내보내기 폴더)
async function importFile(id, src) {
  await ensureRunning(id);
  if (!fs.existsSync(src)) throw new Error('파일이 없어요');
  await must(['cp', hostPath(src), `${cname(id)}:/work/`], { timeout: 5 * 60 * 1000 }, '넣지 못했어요');
  return { path: `/work/${path.basename(src)}` };
}
async function exportFile(id, p) {
  await ensureRunning(id);
  const dest = path.join(deps.dataDir, 'labs', 'exports', id);
  fs.mkdirSync(dest, { recursive: true });
  await must(['cp', `${cname(id)}:${String(p)}`, hostPath(dest)], { timeout: 5 * 60 * 1000 }, '꺼내지 못했어요');
  return { dir: dest, path: path.join(dest, path.posix.basename(String(p))) };
}

module.exports = { init, check, list, create, start, stop, remove, reset, setNetwork, exec, readFile, writeFile, listFiles, cloneRepo, importFile, exportFile, IMAGES, _checkRepoUrl: checkRepoUrl, _cname: cname, get };
