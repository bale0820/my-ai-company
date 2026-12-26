// 실행 환경(런타임) 관리
// - Node.js / npm: 프로그램에 들어 있는 Electron을 Node처럼 실행 (따로 설치 불필요)
// - Python: 설치 파일에 포함 (resources/runtimes/python)
// - 그 외(Go, Rust, Java, .NET, Docker 등): PC에 설치되어 있는지 확인하고, 없으면 설치 방법 안내
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const isWin = process.platform === 'win32';
let ctx = { resourcesPath: null, userDataDir: null, execPath: process.execPath, appRoot: path.join(__dirname, '..') };
let binDir = null;

function init(options) {
  ctx = { ...ctx, ...options };
  binDir = path.join(ctx.userDataDir, 'bin');
  writeShims();
}

const unpacked = (p) => p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

function npmCli() {
  try {
    return unpacked(path.join(path.dirname(require.resolve('npm/package.json')), 'bin', 'npm-cli.js'));
  } catch {
    return null;
  }
}
function npxCli() {
  const cli = npmCli();
  return cli ? path.join(path.dirname(cli), 'npx-cli.js') : null;
}

// 내장 Python 위치 (설치 버전: resources/runtimes/python, 개발 모드: 저장소의 runtimes/python)
function pythonDir() {
  const candidates = [ctx.resourcesPath && path.join(ctx.resourcesPath, 'runtimes', 'python'), path.join(ctx.appRoot, 'runtimes', 'python')].filter(Boolean);
  for (const dir of candidates) {
    const exe = isWin ? path.join(dir, 'python.exe') : path.join(dir, 'bin', 'python3');
    if (fs.existsSync(exe)) return dir;
  }
  return null;
}

function pythonExe() {
  const dir = pythonDir();
  if (!dir) return null;
  return isWin ? path.join(dir, 'python.exe') : path.join(dir, 'bin', 'python3');
}

// node / npm / npx 대신 실행되는 작은 파일 (shim) — Electron을 Node 모드로 실행한다
function writeShims() {
  fs.mkdirSync(binDir, { recursive: true });
  const exe = ctx.execPath;
  const npm = npmCli();
  const npx = npxCli();
  if (isWin) {
    const cmd = (target) => `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${exe}" ${target}%*\r\n`;
    fs.writeFileSync(path.join(binDir, 'node.cmd'), cmd(''));
    if (npm) fs.writeFileSync(path.join(binDir, 'npm.cmd'), cmd(`"${npm}" `));
    if (npx) fs.writeFileSync(path.join(binDir, 'npx.cmd'), cmd(`"${npx}" `));
  } else {
    const sh = (target) => `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${exe}" ${target}"$@"\n`;
    const write = (name, body) => {
      fs.writeFileSync(path.join(binDir, name), body);
      fs.chmodSync(path.join(binDir, name), 0o755);
    };
    write('node', sh(''));
    if (npm) write('npm', sh(`"${npm}" `));
    if (npx) write('npx', sh(`"${npx}" `));
  }
}

// 남의 프로그램을 실행할 때 쓰는 환경변수
// - 내 비밀(API 키, 토큰)은 빼고
// - PATH 맨 뒤에 내장 런타임을 붙인다 (PC에 직접 설치한 버전이 있으면 그걸 먼저 쓴다)
function buildEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GITHUB_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE']) delete env[k];
  for (const k of Object.keys(env)) if (k.startsWith('MYCO_')) delete env[k];
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const py = pythonDir();
  const extraDirs = [binDir, py && (isWin ? py : path.join(py, 'bin')), py && isWin && path.join(py, 'Scripts')].filter(Boolean);
  env[pathKey] = [env[pathKey] || '', ...extraDirs].filter(Boolean).join(path.delimiter);
  env.BROWSER = 'none'; // 앱이 브라우저를 멋대로 열지 않게 (창은 내 프로그램이 연다)
  env.PYTHONUTF8 = '1'; // 한글 깨짐 방지
  env.PYTHONUNBUFFERED = '1'; // 로그가 바로바로 보이게
  return { ...env, ...extra };
}

// 확인할 도구 목록
const TOOLS = {
  node: { label: 'Node.js', check: ['node', ['-v']], bundled: true, url: 'https://nodejs.org', winget: 'OpenJS.NodeJS.LTS' },
  python: { label: 'Python', check: [isWin ? 'python' : 'python3', ['--version']], bundled: true, url: 'https://www.python.org/downloads/', winget: 'Python.Python.3.12' },
  git: { label: 'Git', check: ['git', ['--version']], url: 'https://git-scm.com/downloads', winget: 'Git.Git' },
  go: { label: 'Go', check: ['go', ['version']], url: 'https://go.dev/dl/', winget: 'GoLang.Go' },
  rust: { label: 'Rust (cargo)', check: ['cargo', ['--version']], url: 'https://rustup.rs', winget: 'Rustlang.Rustup' },
  java: { label: 'Java (JDK)', check: ['java', ['-version']], url: 'https://adoptium.net', winget: 'EclipseAdoptium.Temurin.21.JDK' },
  dotnet: { label: '.NET SDK', check: ['dotnet', ['--version']], url: 'https://dotnet.microsoft.com/download', winget: 'Microsoft.DotNet.SDK.8' },
  docker: { label: 'Docker Desktop', check: ['docker', ['--version']], url: 'https://www.docker.com/products/docker-desktop/', winget: 'Docker.DockerDesktop' },
  cmake: { label: 'CMake + C/C++ 빌드 도구', check: ['cmake', ['--version']], url: 'https://visualstudio.microsoft.com/visual-cpp-build-tools/', winget: 'Kitware.CMake' },
  make: { label: 'make', check: ['make', ['--version']], url: 'https://gnuwin32.sourceforge.net/packages/make.htm', winget: 'GnuWin32.Make' },
  ruby: { label: 'Ruby', check: ['ruby', ['--version']], url: 'https://rubyinstaller.org', winget: 'RubyInstallerTeam.Ruby.3.3' },
  php: { label: 'PHP', check: ['php', ['--version']], url: 'https://windows.php.net/download/', winget: 'PHP.PHP.8.3' },
};

function checkTool(id) {
  const t = TOOLS[id];
  if (id === 'python' && pythonExe()) {
    // 내장 Python이 있으면 그걸로 확인 (PC의 가짜 python 바로가기에 속지 않게)
    return new Promise((resolve) => {
      execFile(pythonExe(), ['--version'], { timeout: 8000, windowsHide: true }, (err, out, errOut) => {
        const v = `${out || ''}${errOut || ''}`.trim();
        resolve({ id, label: t.label, ok: !err, version: err ? null : v + ' (내장)', bundled: true, url: t.url, winget: t.winget });
      });
    });
  }
  if (!t) return Promise.resolve({ id, label: id, ok: false });
  return new Promise((resolve) => {
    execFile(t.check[0], t.check[1], { env: buildEnv(), timeout: 8000, windowsHide: true, shell: isWin }, (err, stdout, stderr) => {
      const out = `${stdout || ''}${stderr || ''}`.trim().split('\n')[0];
      const ok = !err && !!out && !/not recognized|not found|인식되지/i.test(out);
      resolve({ id, label: t.label, ok, version: ok ? out.slice(0, 60) : null, bundled: !!t.bundled, url: t.url, winget: t.winget });
    });
  });
}

async function checkTools(ids) {
  return Promise.all([...new Set(ids)].map(checkTool));
}

function status() {
  return { node: { bundled: true, npm: !!npmCli() }, python: { bundled: !!pythonDir(), dir: pythonDir() }, binDir };
}

// 내장 npm 실행 정보 (보안 점검의 npm audit 등)
function npmRunner() {
  const cli = npmCli();
  return cli ? { cmd: process.execPath, args: [cli], env: buildEnv({ ELECTRON_RUN_AS_NODE: '1' }) } : null;
}
module.exports = { npmRunner, init, buildEnv, checkTools, checkTool, TOOLS, status, pythonDir, pythonExe, isWin };
