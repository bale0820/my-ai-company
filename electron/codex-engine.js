// GPT 엔진(Codex) 관리: 설치, ChatGPT 로그인/로그아웃, 상태 확인
// Codex 실행 파일이 500MB가 넘어서 설치 파일에 넣지 않고, 필요할 때 한 번만 내려받는다.
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const TRIPLES = {
  'win32-x64': 'x86_64-pc-windows-msvc',
  'win32-arm64': 'aarch64-pc-windows-msvc',
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-musl',
  'linux-arm64': 'aarch64-unknown-linux-musl',
};
const platformKey = `${process.platform}-${process.arch}`;
const triple = TRIPLES[platformKey];
const exeName = process.platform === 'win32' ? 'codex.exe' : 'codex';
const VERSION = require('@openai/codex/package.json').version; // SDK와 같은 버전을 쓴다

let ENGINES_DIR = null;
let installing = null; // { progress: 0~1 } 설치 중일 때
let lastError = null;

function init(userDataDir) {
  ENGINES_DIR = path.join(userDataDir, 'engines');
}

// 실행 파일 위치: ① 내려받은 엔진 ② (개발 모드) node_modules 안의 엔진
function locate() {
  const candidates = [];
  if (ENGINES_DIR) candidates.push(path.join(ENGINES_DIR, `codex-${VERSION}`, 'package', 'vendor', triple));
  try {
    const pkgJson = require.resolve(`@openai/codex-${platformKey}/package.json`);
    candidates.push(path.join(path.dirname(pkgJson), 'vendor', triple).replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`));
  } catch {
    /* 설치 파일 버전에는 node_modules 엔진이 없다 */
  }
  for (const root of candidates) {
    const exe = path.join(root, 'bin', exeName);
    if (fs.existsSync(exe)) {
      const pathDirs = [path.join(root, 'codex-path')].filter((d) => fs.existsSync(d));
      return { exe, pathDirs };
    }
  }
  return null;
}

// 메인 프로세스 환경변수에 엔진 위치를 알려 둔다 (src/llm/codex.js가 읽음)
function publish() {
  const found = locate();
  if (found) {
    process.env.MYCO_CODEX_EXE = found.exe;
    process.env.MYCO_CODEX_PATHDIRS = found.pathDirs.join(path.delimiter);
  } else {
    delete process.env.MYCO_CODEX_EXE;
  }
  return found;
}

function engineStatus() {
  const found = publish();
  return {
    supported: !!triple,
    installed: !!found,
    version: VERSION,
    installing: installing ? { progress: installing.progress } : null,
    error: lastError,
  };
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { Accept: 'application/json' } }, (res) => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
        let d = '';
        res.on('data', (c) => (d += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(d));
          } catch (e) {
            reject(e);
          }
        });
      })
      .on('error', reject);
  });
}

function download(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    https
      .get(url, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          file.close();
          return download(res.headers.location, dest, onProgress).then(resolve, reject);
        }
        if (res.statusCode !== 200) return reject(new Error(`다운로드 실패 (HTTP ${res.statusCode})`));
        const total = Number(res.headers['content-length']) || 0;
        let got = 0;
        res.on('data', (c) => {
          got += c.length;
          if (total) onProgress(got / total);
        });
        res.pipe(file);
        file.on('finish', () => file.close(resolve));
      })
      .on('error', reject);
  });
}

// 엔진 설치: npm 공식 저장소에서 내려받고, 무결성(sha512)을 확인한 뒤 압축을 푼다
async function installEngine(onChange = () => {}) {
  if (!triple) throw new Error('이 컴퓨터는 GPT 엔진을 지원하지 않아요');
  if (installing) throw new Error('이미 설치 중이에요');
  if (locate()) return engineStatus();
  installing = { progress: 0 };
  lastError = null;
  onChange(engineStatus());
  const target = path.join(ENGINES_DIR, `codex-${VERSION}`);
  const tmpFile = path.join(ENGINES_DIR, `codex-${VERSION}.tgz`);
  try {
    fs.mkdirSync(ENGINES_DIR, { recursive: true });
    const meta = await getJson(`https://registry.npmjs.org/@openai/codex/${VERSION}-${platformKey}`);
    let last = 0;
    await download(meta.dist.tarball, tmpFile, (p) => {
      installing.progress = p * 0.9;
      if (p - last > 0.02) {
        last = p;
        onChange(engineStatus());
      }
    });
    // 무결성 확인: 내려받은 파일이 공식 파일과 똑같은지
    const [algo, expected] = meta.dist.integrity.split('-');
    const actual = crypto.createHash(algo).update(fs.readFileSync(tmpFile)).digest('base64');
    if (actual !== expected) throw new Error('내려받은 파일이 손상됐어요. 다시 시도해 주세요');
    installing.progress = 0.92;
    onChange(engineStatus());
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(target, { recursive: true });
    await require('tar').x({
      file: tmpFile,
      cwd: target,
      filter: (p) => !p.includes('/codex-resources/voice/'), // 음성 기능은 안 쓰므로 생략 (용량 절약)
    });
    fs.rmSync(tmpFile, { force: true });
    if (!locate()) throw new Error('설치했지만 실행 파일을 찾지 못했어요');
    // 예전 버전 엔진 정리
    for (const d of fs.readdirSync(ENGINES_DIR)) {
      if (d.startsWith('codex-') && d !== `codex-${VERSION}`) fs.rmSync(path.join(ENGINES_DIR, d), { recursive: true, force: true });
    }
  } catch (err) {
    lastError = err.message;
    fs.rmSync(tmpFile, { force: true });
    throw err;
  } finally {
    installing = null;
    onChange(engineStatus());
  }
  return engineStatus();
}

// 구독 로그인 확인/로그인/로그아웃은 API 키 없이 실행해야 한다
function envWithoutKeys() {
  const env = { ...process.env };
  delete env.OPENAI_API_KEY;
  delete env.CODEX_API_KEY;
  return env;
}

function authStatus() {
  return new Promise((resolve) => {
    const found = locate();
    if (!found) {
      process.env.MYCO_OPENAI_LOGGED_IN = '0';
      return resolve({ engine: false, loggedIn: false });
    }
    execFile(found.exe, ['login', 'status'], { env: envWithoutKeys(), timeout: 20000, windowsHide: true }, (err, stdout, stderr) => {
      const text = `${stdout || ''}\n${stderr || ''}`.split('\n').filter((l) => l.trim() && !l.startsWith('WARNING')).join('\n').trim();
      const ok = !err;
      const method = /chatgpt/i.test(text) ? 'chatgpt' : /api key/i.test(text) ? 'apikey' : null;
      // 구독으로 쓰려면 "ChatGPT로 로그인" 상태여야 한다 (Codex에 API 키로 로그인한 경우는 종량제)
      const loggedIn = ok && method === 'chatgpt';
      process.env.MYCO_OPENAI_LOGGED_IN = loggedIn ? '1' : '0';
      resolve({ engine: true, loggedIn, method, text: text.slice(0, 300) });
    });
  });
}

function login() {
  const found = locate();
  if (!found) throw new Error('GPT 엔진을 먼저 설치하세요');
  if (process.platform === 'win32') {
    // 브라우저 인증이 필요해서 별도 콘솔 창으로 띄운다
    spawn('cmd.exe', ['/c', 'start', '"ChatGPT 로그인"', `"${found.exe}"`, 'login'], {
      windowsVerbatimArguments: true,
      detached: true,
      stdio: 'ignore',
      env: envWithoutKeys(),
    }).unref();
    return { opened: true };
  }
  return { opened: false, command: `"${found.exe}" login` };
}

function logout() {
  return new Promise((resolve) => {
    const found = locate();
    if (!found) return resolve({ ok: false });
    execFile(found.exe, ['logout'], { env: envWithoutKeys(), timeout: 20000, windowsHide: true }, () => {
      process.env.MYCO_OPENAI_LOGGED_IN = '0';
      resolve({ ok: true });
    });
  });
}

module.exports = { init, engineStatus, installEngine, authStatus, login, logout, publish, VERSION };
