// 🧰 앱 마켓: GitHub에서 다른 사람이 만든 프로그램을 찾아 받고, 내 프로그램 안에서 실행한다.
// 보안 원칙: 다른 사람의 코드는 믿지 않는다 → 실행 전 CEO 확인, AI 보안 검토, 웹 앱은 격리된 창에서만 띄운다.
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');

const bus = new EventEmitter();
let APPS_DIR = null;
const MAX_DOWNLOAD = 300 * 1024 * 1024; // 300MB 넘는 저장소는 받지 않는다

// 추천 카테고리 (GitHub 검색 조건)
const CATEGORIES = [
  { id: 'games', label: '🎮 웹 게임', q: 'topic:html5-game stars:>200' },
  { id: 'tools', label: '🧰 개발 도구', q: 'topic:developer-tools language:JavaScript stars:>500' },
  { id: 'express', label: '🚀 Express 예제', q: 'express boilerplate in:name,description,topics language:JavaScript stars:>200' },
  { id: 'ai', label: '🤖 AI 에이전트', q: 'topic:ai-agents stars:>500' },
  { id: 'dashboard', label: '📊 대시보드', q: 'topic:dashboard language:TypeScript stars:>500' },
  { id: 'productivity', label: '📝 생산성', q: 'topic:productivity stars:>500' },
];

function init(companyDir) {
  APPS_DIR = path.join(companyDir, 'apps');
  fs.mkdirSync(APPS_DIR, { recursive: true });
}

// ── GitHub API ──────────────────────────────────────────────────
function request(url, { token, json = true, maxBytes = 5 * 1024 * 1024, onProgress } = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    const headers = { 'User-Agent': 'my-ai-company', Accept: json ? 'application/vnd.github+json' : '*/*' };
    if (token && new URL(url).hostname === 'api.github.com') headers.Authorization = `Bearer ${token}`;
    https
      .get(url, { headers }, (res) => {
        if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 5) {
          res.resume();
          return request(new URL(res.headers.location, url).toString(), { token, json, maxBytes, onProgress }, redirects + 1).then(resolve, reject);
        }
        if (res.statusCode === 403 || res.statusCode === 429) {
          res.resume();
          return reject(new Error('GitHub 요청 한도를 넘었어요 (토큰 없이 시간당 60회, 검색은 분당 10회). 잠시 후 다시 하거나, ⚙️ 설정에 GitHub 토큰을 넣으면 한도가 크게 늘어나요.'));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`GitHub 응답 오류 (HTTP ${res.statusCode})`));
        }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > maxBytes) {
            res.destroy();
            return reject(new Error(`용량이 너무 커요 (${Math.round(maxBytes / 1048576)}MB 초과)`));
          }
          chunks.push(c);
          onProgress?.(size);
        });
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (!json) return resolve(buf);
          try {
            resolve(JSON.parse(buf.toString('utf8')));
          } catch (e) {
            reject(e);
          }
        });
      })
      .on('error', reject);
  });
}

const slim = (r) => ({
  fullName: r.full_name,
  name: r.name,
  owner: r.owner?.login,
  description: r.description || '',
  stars: r.stargazers_count,
  language: r.language,
  license: r.license?.spdx_id && r.license.spdx_id !== 'NOASSERTION' ? r.license.spdx_id : null,
  updatedAt: r.pushed_at,
  url: r.html_url,
  homepage: r.homepage || null,
  topics: (r.topics || []).slice(0, 5),
  sizeKb: r.size,
  defaultBranch: r.default_branch,
  archived: !!r.archived,
});

async function search({ q, category, page = 1, token }) {
  const cat = CATEGORIES.find((c) => c.id === category);
  const query = [String(q || '').trim(), cat?.q].filter(Boolean).join(' ') || 'stars:>5000';
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=stars&order=desc&per_page=20&page=${page}`;
  const data = await request(url, { token });
  return { total: data.total_count, items: (data.items || []).map(slim), query };
}

// ── 설치된 앱 ───────────────────────────────────────────────────
const safeId = (fullName) => String(fullName).replace(/[^A-Za-z0-9._-]+/g, '__');
const appDir = (id) => {
  const dir = path.join(APPS_DIR, path.basename(String(id)));
  if (path.dirname(dir) !== APPS_DIR) throw new Error('잘못된 앱');
  return dir;
};
const metaFile = (dir) => path.join(dir, '.myco-app.json');

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// 앱 종류 감지: 웹(정적) / Node / 그 외
function detect(dir) {
  const pkg = readJsonSafe(path.join(dir, 'package.json'));
  const scripts = pkg?.scripts || {};
  const runScripts = ['dev', 'start', 'serve', 'preview'].filter((s) => scripts[s]);
  const htmlCandidates = ['index.html', 'docs/index.html', 'public/index.html', 'dist/index.html', 'build/index.html', 'www/index.html'];
  const html = htmlCandidates.find((f) => fs.existsSync(path.join(dir, f)));
  // 빌드가 필요한 프론트엔드(vite 등)는 Node 앱으로 실행해야 제대로 뜬다
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  const needsBuild = ['vite', 'react-scripts', 'next', 'webpack', 'parcel', '@angular/core', 'nuxt'].some((d) => deps[d]);
  let kind = 'other';
  if (runScripts.length) kind = 'node';
  if (html && (!runScripts.length || !needsBuild)) kind = runScripts.length ? 'both' : 'static';
  if (kind === 'other' && (fs.existsSync(path.join(dir, 'requirements.txt')) || fs.existsSync(path.join(dir, 'main.py')))) kind = 'python';
  return { kind, html: html || null, scripts: runScripts, scriptCommands: Object.fromEntries(runScripts.map((s) => [s, scripts[s]])), installScripts: ['preinstall', 'install', 'postinstall'].filter((s) => scripts[s]).map((s) => `${s}: ${scripts[s]}`) };
}

function appInfo(id) {
  const dir = appDir(id);
  const meta = readJsonSafe(metaFile(dir)) || { fullName: id };
  return { id, dir, ...meta, ...detect(dir), running: running.has(id) ? { url: running.get(id).url, script: running.get(id).script } : null, hasModules: fs.existsSync(path.join(dir, 'node_modules')) };
}

function listApps() {
  return fs
    .readdirSync(APPS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(metaFile(path.join(APPS_DIR, d.name))))
    .map((d) => appInfo(d.name))
    .sort((a, b) => (b.installedAt || 0) - (a.installedAt || 0));
}

// 받기: 저장소 압축 파일(tar.gz)을 내려받아 apps 폴더에 푼다
const installing = new Map();
// hint: 검색 결과에 이미 있는 저장소 정보 (있으면 API를 다시 부르지 않아 요청 한도를 아낀다)
async function install(fullName, { token, hint } = {}) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(fullName)) throw new Error('잘못된 저장소 이름');
  const id = safeId(fullName);
  if (installing.has(id)) throw new Error('이미 받는 중이에요');
  const dir = appDir(id);
  if (fs.existsSync(metaFile(dir))) throw new Error('이미 받은 앱이에요');
  installing.set(id, true);
  const progress = (msg, ratio) => bus.emit('install-progress', { id, fullName, msg, ratio });
  const tmp = path.join(APPS_DIR, `.${id}.tgz`);
  try {
    progress('저장소 정보 확인 중', 0);
    const repo = hint?.fullName === fullName && hint.defaultBranch ? hint : slim(await request(`https://api.github.com/repos/${fullName}`, { token }));
    if (!repo.defaultBranch) throw new Error('저장소 정보를 읽지 못했어요');
    if (repo.sizeKb * 1024 > MAX_DOWNLOAD) throw new Error(`저장소가 너무 커요 (${Math.round(repo.sizeKb / 1024)}MB). 300MB 이하만 받을 수 있어요.`);
    const est = Math.max(repo.sizeKb * 1024 * 0.5, 1);
    // codeload: GitHub 공식 압축 다운로드 주소 (API 요청 한도에 포함되지 않는다)
    const buf = await request(`https://codeload.github.com/${fullName}/tar.gz/refs/heads/${encodeURIComponent(repo.defaultBranch)}`, {
      token,
      json: false,
      maxBytes: MAX_DOWNLOAD,
      onProgress: (n) => progress(`내려받는 중 ${(n / 1048576).toFixed(1)}MB`, Math.min(0.9, n / est)),
    });
    fs.writeFileSync(tmp, buf);
    progress('압축 푸는 중', 0.92);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    await require('tar').x({
      file: tmp,
      cwd: dir,
      strip: 1, // GitHub 압축 파일의 맨 위 폴더(owner-repo-커밋) 제거
      // 보안: 링크 파일과 폴더 밖으로 나가는 경로는 풀지 않는다
      filter: (p, entry) => entry.type !== 'SymbolicLink' && entry.type !== 'Link' && !p.split('/').includes('..'),
    });
    const meta = { fullName, name: repo.name, owner: repo.owner, description: repo.description, stars: repo.stars, license: repo.license, url: repo.url, homepage: repo.homepage, branch: repo.defaultBranch, installedAt: Date.now(), review: null };
    fs.writeFileSync(metaFile(dir), JSON.stringify(meta, null, 2));
    progress('완료', 1);
    bus.emit('apps-changed');
    return appInfo(id);
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    progress(`⚠️ ${err.message}`, null);
    throw err;
  } finally {
    fs.rmSync(tmp, { force: true });
    installing.delete(id);
  }
}

function saveReview(id, review) {
  const dir = appDir(id);
  const meta = readJsonSafe(metaFile(dir));
  if (!meta) throw new Error('없는 앱이에요');
  meta.review = review;
  fs.writeFileSync(metaFile(dir), JSON.stringify(meta, null, 2));
  bus.emit('apps-changed');
}

async function remove(id) {
  await stop(id);
  fs.rmSync(appDir(id), { recursive: true, force: true });
  bus.emit('apps-changed');
  return true;
}

// 프로젝트로 가져오기: 직원들이 고치거나 공부할 수 있게 프로젝트 폴더로 복사 (node_modules 제외)
function copyToProject(id, projectsDir) {
  const src = appDir(id);
  const meta = readJsonSafe(metaFile(src));
  let name = (meta?.name || id).replace(/[\\/:*?"<>|.]+/g, '-').slice(0, 50);
  let dest = path.join(projectsDir, name);
  for (let i = 2; fs.existsSync(dest); i++) dest = path.join(projectsDir, `${name}-${i}`);
  fs.cpSync(src, dest, { recursive: true, filter: (p) => !p.split(path.sep).includes('node_modules') && !p.endsWith('.myco-app.json') });
  return { name: path.basename(dest), path: dest };
}

// ── 실행 ────────────────────────────────────────────────────────
const running = new Map(); // id -> { proc?, server?, url, script, logs }
const LOG_MAX = 300;

function log(id, line) {
  const r = running.get(id);
  const text = String(line).replace(/\x1b\[[0-9;]*m/g, ''); // 터미널 색상 코드 제거
  if (r) {
    r.logs.push(text);
    if (r.logs.length > LOG_MAX) r.logs.splice(0, r.logs.length - LOG_MAX);
  }
  bus.emit('app-log', { id, line: text });
}

function nodeAvailable() {
  return new Promise((resolve) => {
    execFile(process.platform === 'win32' ? 'node.exe' : 'node', ['-v'], { timeout: 5000, windowsHide: true }, (err, out) => resolve(err ? null : out.trim()));
  });
}

// 웹(정적) 앱: 앱 폴더만 보여주는 작은 웹 서버를 내 PC 안에서만(127.0.0.1) 띄운다
async function startStatic(id) {
  const info = appInfo(id);
  if (!info.html) throw new Error('index.html을 찾지 못했어요');
  const root = path.join(info.dir, path.dirname(info.html));
  const express = require('express');
  const app = express();
  app.use(express.static(root, { dotfiles: 'deny', index: 'index.html' }));
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
  const url = `http://127.0.0.1:${server.address().port}/`;
  running.set(id, { server, url, script: 'static', logs: [] });
  log(id, `🌐 웹 앱 실행: ${url}`);
  bus.emit('app-url', { id, url });
  bus.emit('apps-changed');
  return url;
}

// Node 앱: npm install → npm run <script>. 출력에 localhost 주소가 나오면 그 주소로 창을 띄운다
async function startNode(id, script) {
  const info = appInfo(id);
  if (!info.scripts.includes(script)) throw new Error('실행할 수 없는 스크립트예요');
  const nodeVer = await nodeAvailable();
  if (!nodeVer) throw new Error('이 PC에 Node.js가 없어서 Node 앱을 실행할 수 없어요. nodejs.org에서 설치해 주세요.');
  running.set(id, { proc: null, url: null, script, logs: [] });
  bus.emit('apps-changed');
  const env = { ...process.env, BROWSER: 'none', FORCE_COLOR: '0', PORT: process.env.MYCO_APP_PORT || '' };
  delete env.ANTHROPIC_API_KEY; // 다른 사람 코드에 내 API 키를 넘기지 않는다
  delete env.OPENAI_API_KEY;
  delete env.GITHUB_TOKEN;
  delete env.ELECTRON_RUN_AS_NODE;
  if (!env.PORT) delete env.PORT;

  const runCmd = (args) =>
    new Promise((resolve, reject) => {
      log(id, `$ npm ${args.join(' ')}`);
      const proc = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd: info.dir, env, shell: process.platform === 'win32', windowsHide: true });
      const r = running.get(id);
      if (r) r.proc = proc;
      const onData = (d) => {
        for (const line of d.toString().split(/\r?\n/)) {
          if (!line.trim()) continue;
          log(id, line);
          const m = line.replace(/\x1b\[[0-9;]*m/g, '').match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?[^\s'"]*/);
          const cur = running.get(id);
          if (m && cur && !cur.url) {
            cur.url = m[0].replace('0.0.0.0', '127.0.0.1').replace(/\[::1?\]/, '127.0.0.1');
            bus.emit('app-url', { id, url: cur.url });
            bus.emit('apps-changed');
          }
        }
      };
      proc.stdout.on('data', onData);
      proc.stderr.on('data', onData);
      proc.on('error', reject);
      proc.on('exit', (code) => resolve(code));
    });

  try {
    if (!fs.existsSync(path.join(info.dir, 'node_modules'))) {
      log(id, `📦 의존성 설치 중 (Node ${nodeVer})...`);
      const code = await runCmd(['install', '--no-audit', '--no-fund']);
      if (!running.has(id)) return; // 설치 중 중지됨
      if (code !== 0) throw new Error(`npm install 실패 (코드 ${code})`);
    }
    const code = await runCmd(['run', script]);
    log(id, `⏹ 종료됨 (코드 ${code})`);
  } catch (err) {
    log(id, `⚠️ ${err.message}`);
  } finally {
    running.delete(id);
    bus.emit('app-stopped', { id });
    bus.emit('apps-changed');
  }
}

async function start(id, script) {
  if (running.has(id)) throw new Error('이미 실행 중이에요');
  if (script === 'static') return startStatic(id);
  startNode(id, script); // 오래 실행되므로 기다리지 않는다 (진행은 로그 이벤트로)
  return null;
}

// 중지: Windows는 자식 프로세스까지 한꺼번에 종료 (taskkill /T)
async function stop(id) {
  const r = running.get(id);
  if (!r) return false;
  running.delete(id);
  if (r.server) await new Promise((res) => r.server.close(() => res()));
  if (r.proc && !r.proc.killed) {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(r.proc.pid), '/T', '/F'], { windowsHide: true });
    else r.proc.kill('SIGTERM');
  }
  log(id, '⏹ 중지했어요');
  bus.emit('app-stopped', { id });
  bus.emit('apps-changed');
  return true;
}

async function stopAll() {
  await Promise.all([...running.keys()].map(stop));
}

function getLogs(id) {
  return running.get(id)?.logs || [];
}

module.exports = { bus, init, CATEGORIES, search, install, listApps, appInfo, remove, copyToProject, start, stop, stopAll, getLogs, saveReview, detect, _request: request };
