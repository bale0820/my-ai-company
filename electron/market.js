// 🧰 앱 마켓: GitHub에서 다른 사람이 만든 프로그램을 찾아 받고, 내 프로그램 안에서 실행한다.
// 보안 원칙: 다른 사람의 코드는 믿지 않는다 → 실행 전 CEO 확인, AI 보안 검토, 웹 앱은 격리된 창에서만 띄운다.
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { spawn } = require('child_process');
const runtimes = require('./runtimes');
const { EventEmitter } = require('events');

const bus = new EventEmitter();
let APPS_DIR = null;
let PROJECTS_DIR = null; // 내 프로젝트도 같은 방식으로 실행한다 (id가 'p:이름')
const MAX_DOWNLOAD = 3 * 1024 * 1024 * 1024; // 3GB까지 (용량이 커도 받을 수 있게)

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
  PROJECTS_DIR = path.join(companyDir, 'projects');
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
const isProject = (id) => String(id).startsWith('p:');
const appDir = (id) => {
  const base = isProject(id) ? PROJECTS_DIR : APPS_DIR;
  const name = isProject(id) ? String(id).slice(2) : String(id);
  const dir = path.join(base, path.basename(name));
  if (path.dirname(dir) !== base || !path.basename(name)) throw new Error('잘못된 앱');
  if (isProject(id) && !fs.existsSync(dir)) {
    const alt = projectResolver && projectResolver(name); // 🔀 "이름#PR3" → PR 작업 폴더
    if (alt) return alt;
    throw new Error('없는 프로젝트예요');
  }
  return dir;
};
let projectResolver = null;
function setProjectResolver(fn) { projectResolver = fn; }
const metaFile = (dir) => path.join(dir, '.myco-app.json');

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// 큰 파일은 메모리에 담지 않고 바로 파일로 저장한다
function downloadToFile(url, dest, { onProgress, maxBytes = MAX_DOWNLOAD } = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': 'my-ai-company', Accept: '*/*' } }, (res) => {
        if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 5) {
          res.resume();
          return downloadToFile(new URL(res.headers.location, url).toString(), dest, { onProgress, maxBytes }, redirects + 1).then(resolve, reject);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`다운로드 실패 (HTTP ${res.statusCode})`));
        }
        const file = fs.createWriteStream(dest);
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > maxBytes) {
            res.destroy();
            file.destroy();
            return reject(new Error('용량이 너무 커요 (3GB 초과)'));
          }
          onProgress?.(size);
        });
        res.pipe(file);
        file.on('finish', () => file.close(() => resolve(size)));
        file.on('error', reject);
      })
      .on('error', reject);
  });
}

const exists = (dir, f) => fs.existsSync(path.join(dir, f));
const firstExisting = (dir, files) => files.find((f) => exists(dir, f)) || null;
const readText = (file, max = 200000) => {
  try {
    return fs.readFileSync(file, 'utf8').slice(0, max);
  } catch {
    return '';
  }
};

// README에서 설치·실행 방법 부분만 뽑아 보여 준다
function readmeInstall(dir) {
  const readme = firstExisting(dir, ['README.md', 'readme.md', 'README.MD', 'Readme.md', 'README.rst', 'README.txt', 'README']);
  if (!readme) return null;
  const text = readText(path.join(dir, readme), 60000);
  const lines = text.split(/\r?\n/);
  const re = /^#{1,4}\s*.*(install|setup|getting started|quick ?start|usage|run|build|설치|시작|사용법|실행|빌드)/i;
  const start = lines.findIndex((l) => re.test(l));
  if (start < 0) return { file: readme, text: lines.slice(0, 25).join('\n').trim() };
  const level = (lines[start].match(/^#+/) || ['#'])[0].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const m = lines[i].match(/^(#+)\s/);
    if (m && m[1].length <= level && i - start > 3) {
      end = i;
      break;
    }
  }
  return { file: readme, text: lines.slice(start, Math.min(end, start + 60)).join('\n').trim() };
}

const isWin = process.platform === 'win32';
const venvPy = isWin ? '.venv\\Scripts\\python.exe' : '.venv/bin/python';
const q = (s) => (/\s/.test(s) ? `"${s}"` : s);

/**
 * 앱 분석: 종류, 필요한 도구(준비물), 실행 방법 목록
 * runOptions 항목: { id, label, setup?, cmd, needs[], web? }
 */
function detect(dir) {
  const pkg = readJsonSafe(path.join(dir, 'package.json'));
  const scripts = pkg?.scripts || {};
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  const html = firstExisting(dir, ['index.html', 'docs/index.html', 'public/index.html', 'dist/index.html', 'build/index.html', 'www/index.html', 'src/index.html']);
  const needsBuild = ['vite', 'react-scripts', 'next', 'webpack', 'parcel', '@angular/core', 'nuxt', 'svelte'].some((d) => deps[d]);
  const needs = new Set();
  const runOptions = [];
  const notes = [];

  // ① 웹(정적)
  if (html && !needsBuild) runOptions.push({ id: 'static', label: `🌐 웹 앱 열기 (${html})`, cmd: null, needs: [], web: true });

  // ② Node
  if (pkg) {
    needs.add('node');
    const lock = exists(dir, 'pnpm-lock.yaml') ? 'pnpm' : exists(dir, 'yarn.lock') ? 'yarn' : 'npm';
    const setup = exists(dir, 'node_modules') ? null : lock === 'npm' ? 'npm install --no-audit --no-fund' : `npx --yes ${lock} install`;
    if (lock !== 'npm') notes.push(`${lock}로 관리되는 프로젝트예요. 내장 npm으로 ${lock}을(를) 자동으로 불러와 설치해요.`);
    const runner = lock === 'npm' ? 'npm run' : `npx --yes ${lock} run`;
    for (const sName of ['dev', 'start', 'serve', 'preview', 'build'].filter((x) => scripts[x])) {
      runOptions.push({ id: `node:${sName}`, label: `🟩 ${lock} run ${sName}`, setup, cmd: `${runner} ${sName}`, needs: ['node'], detail: scripts[sName] });
    }
    if (!Object.keys(scripts).length && pkg.main) runOptions.push({ id: 'node:main', label: `🟩 node ${pkg.main}`, setup, cmd: `node ${q(pkg.main)}`, needs: ['node'] });
    if (deps.electron) notes.push('Electron 데스크톱 앱이에요. 실행하면 별도 창으로 떠요.');
  }

  // ③ Python
  const pyReq = firstExisting(dir, ['requirements.txt', 'pyproject.toml', 'setup.py', 'Pipfile']);
  const pyEntry = firstExisting(dir, ['app.py', 'main.py', 'run.py', 'server.py', 'bot.py', 'game.py', 'src/main.py', 'manage.py', 'streamlit_app.py', 'webui.py']);
  if (pyReq || pyEntry) {
    needs.add('python');
    const reqText = (readText(path.join(dir, 'requirements.txt')) + readText(path.join(dir, 'pyproject.toml'))).toLowerCase();
    const install = exists(dir, 'requirements.txt') ? `${venvPy} -m pip install -r requirements.txt` : exists(dir, 'pyproject.toml') || exists(dir, 'setup.py') ? `${venvPy} -m pip install .` : null;
    // {python}: 실행할 때 내장 Python 경로로 바뀐다 (윈도우의 가짜 python 바로가기(스토어 연결)를 피하려고)
    const setup = exists(dir, '.venv') ? null : [`{python} -m venv .venv`, install].filter(Boolean).join(' && ');
    const st = firstExisting(dir, ['streamlit_app.py', 'app.py', 'main.py']);
    if (reqText.includes('streamlit') && st) runOptions.push({ id: 'py:streamlit', label: `🐍 streamlit run ${st}`, setup, cmd: `${venvPy} -m streamlit run ${st} --server.headless true`, needs: ['python'] });
    if (exists(dir, 'manage.py')) runOptions.push({ id: 'py:django', label: '🐍 Django 서버 (manage.py runserver)', setup, cmd: `${venvPy} manage.py runserver`, needs: ['python'] });
    for (const f of ['app.py', 'main.py', 'run.py', 'server.py', 'bot.py', 'game.py', 'webui.py', 'src/main.py'].filter((x) => exists(dir, x))) {
      runOptions.push({ id: `py:${f}`, label: `🐍 python ${f}`, setup, cmd: `${venvPy} ${f}`, needs: ['python'] });
    }
    if (reqText.match(/torch|tensorflow|cuda/)) notes.push('AI 모델 라이브러리(torch 등)를 써서 설치에 몇 GB가 필요하고 오래 걸릴 수 있어요.');
  }

  // ④ 그 외 언어
  if (exists(dir, 'go.mod')) {
    needs.add('go');
    runOptions.push({ id: 'go', label: '🐹 go run .', cmd: 'go run .', needs: ['go'] });
  }
  if (exists(dir, 'Cargo.toml')) {
    needs.add('rust');
    runOptions.push({ id: 'rust', label: '🦀 cargo run --release', cmd: 'cargo run --release', needs: ['rust'] });
  }
  const csproj = fs.readdirSync(dir).find((f) => /\.(csproj|sln)$/i.test(f));
  if (csproj) {
    needs.add('dotnet');
    runOptions.push({ id: 'dotnet', label: '🟪 dotnet run', cmd: 'dotnet run', needs: ['dotnet'] });
  }
  if (exists(dir, 'gradlew') || exists(dir, 'build.gradle') || exists(dir, 'build.gradle.kts')) {
    needs.add('java');
    const gw = exists(dir, 'gradlew') ? (isWin ? 'gradlew.bat' : './gradlew') : 'gradle';
    runOptions.push({ id: 'gradle', label: `☕ ${gw} run`, cmd: `${gw} run`, needs: ['java'] });
  }
  if (exists(dir, 'pom.xml')) {
    needs.add('java');
    notes.push('Maven(pom.xml) 프로젝트예요. Maven이 필요하면 AI 설치 안내를 받아 보세요.');
  }
  if (exists(dir, 'docker-compose.yml') || exists(dir, 'docker-compose.yaml') || exists(dir, 'compose.yaml')) {
    needs.add('docker');
    runOptions.push({ id: 'docker', label: '🐳 docker compose up', cmd: 'docker compose up', needs: ['docker'] });
  } else if (exists(dir, 'Dockerfile')) {
    needs.add('docker');
  }
  if (exists(dir, 'CMakeLists.txt')) {
    needs.add('cmake');
    runOptions.push({ id: 'cmake', label: '🔧 cmake 빌드', cmd: 'cmake -S . -B build && cmake --build build --config Release', needs: ['cmake'] });
  } else if (exists(dir, 'Makefile')) {
    needs.add('make');
    runOptions.push({ id: 'make', label: '🔧 make', cmd: 'make', needs: ['make'] });
  }
  if (exists(dir, 'Gemfile')) needs.add('ruby');
  if (exists(dir, 'composer.json')) needs.add('php');
  if (exists(dir, '.gitmodules')) {
    needs.add('git');
    notes.push('하위 모듈(submodule)이 있어서 일부 파일이 빠졌을 수 있어요. 안 되면 git clone --recursive로 받아야 해요.');
  }

  let kind = 'other';
  if (runOptions.some((o) => o.web)) kind = runOptions.length > 1 ? 'both' : 'static';
  else if (needs.has('node')) kind = 'node';
  else if (needs.has('python')) kind = 'python';
  else if (runOptions.length) kind = 'native';

  return {
    kind,
    html,
    needs: [...needs],
    runOptions,
    notes,
    readme: readmeInstall(dir),
    installScripts: ['preinstall', 'install', 'postinstall'].filter((x) => scripts[x]).map((x) => `${x}: ${scripts[x]}`),
  };
}

function appInfo(id) {
  const dir = appDir(id);
  const meta = readJsonSafe(metaFile(dir)) || (isProject(id) ? { name: String(id).slice(2), project: true } : { fullName: id });
  const releasesDir = path.join(dir, '.myco-releases');
  const downloads = fs.existsSync(releasesDir) ? listLaunchables(releasesDir).map((f) => path.relative(dir, f)) : [];
  const r = running.get(id);
  const last = lastRuns.get(id);
  return { id, dir, ...meta, errors: r ? r.errors.slice(-60) : last?.errors || [], lastRun: last ? { option: last.option, exitCode: last.exitCode, endedAt: last.endedAt } : null, ...(meta.releaseOnly ? { kind: 'release', needs: [], runOptions: [], notes: [], readme: null, installScripts: [] } : detect(dir)), downloads, running: r ? { url: r.url, option: r.option } : null };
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
    if (repo.sizeKb * 1024 > MAX_DOWNLOAD) throw new Error(`저장소가 너무 커요 (${Math.round(repo.sizeKb / 1024)}MB). 3GB 이하만 받을 수 있어요.`);
    const est = Math.max(repo.sizeKb * 1024 * 0.5, 1);
    // codeload: GitHub 공식 압축 다운로드 주소 (API 요청 한도에 포함되지 않는다)
    await downloadToFile(`https://codeload.github.com/${fullName}/tar.gz/refs/heads/${encodeURIComponent(repo.defaultBranch)}`, tmp, {
      onProgress: (n) => progress(`내려받는 중 ${(n / 1048576).toFixed(1)}MB`, Math.min(0.9, n / est)),
    });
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

function saveGuide(id, guide) {
  const dir = appDir(id);
  const meta = readJsonSafe(metaFile(dir));
  if (!meta) throw new Error('없는 앱이에요');
  meta.guide = guide;
  fs.writeFileSync(metaFile(dir), JSON.stringify(meta, null, 2));
  bus.emit('apps-changed');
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
  fs.cpSync(src, dest, { recursive: true, filter: (p) => !p.split(path.sep).some((x) => ['node_modules', '.venv', '.myco-releases'].includes(x)) && !p.endsWith('.myco-app.json') });
  return { name: path.basename(dest), path: dest };
}

// ── GitHub 릴리스 (완성된 설치 파일 .exe / .msi / .zip) ─────────────
const WIN_EXT = /\.(exe|msi|msix|appx|zip)$/i;
const OTHER_OS = /(mac|darwin|osx|linux|\.dmg$|\.pkg$|\.deb$|\.rpm$|appimage|\.apk$|aarch64-apple|android|ios)/i;

async function releases(fullName, { token } = {}) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(fullName)) throw new Error('잘못된 저장소 이름');
  let rel;
  try {
    rel = await request(`https://api.github.com/repos/${fullName}/releases/latest`, { token });
  } catch (err) {
    if (/HTTP 404/.test(err.message)) return { tag: null, assets: [], message: '이 저장소는 완성된 설치 파일(릴리스)을 올려 두지 않았어요. 소스 코드를 받아서 실행해야 해요.' };
    throw err;
  }
  const assets = (rel.assets || []).map((a) => ({
    name: a.name,
    size: a.size,
    url: a.browser_download_url,
    windows: WIN_EXT.test(a.name) && !OTHER_OS.test(a.name),
    downloads: a.download_count,
  }));
  assets.sort((x, y) => Number(y.windows) - Number(x.windows) || y.downloads - x.downloads);
  return { tag: rel.tag_name, name: rel.name, publishedAt: rel.published_at, assets, message: assets.some((a) => a.windows) ? null : '윈도우용 파일이 안 보여요. 다른 OS 전용일 수 있어요.' };
}

// 릴리스 파일 받기 → zip이면 풀기
async function downloadRelease(fullName, asset, { hint } = {}) {
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\//.test(asset?.url || '')) throw new Error('GitHub 릴리스 파일만 받을 수 있어요');
  const id = safeId(fullName);
  const dir = appDir(id);
  const relDir = path.join(dir, '.myco-releases');
  fs.mkdirSync(relDir, { recursive: true });
  if (!fs.existsSync(metaFile(dir))) {
    // 소스 없이 설치 파일만 받는 경우
    fs.writeFileSync(metaFile(dir), JSON.stringify({ fullName, name: hint?.name || fullName.split('/')[1], owner: fullName.split('/')[0], description: hint?.description || '', stars: hint?.stars, license: hint?.license, url: `https://github.com/${fullName}`, installedAt: Date.now(), releaseOnly: true }, null, 2));
  }
  const safeName = path.basename(asset.name).replace(/[^\w.\-+()]/g, '_');
  const dest = path.join(relDir, safeName);
  const progress = (msg, ratio) => bus.emit('install-progress', { id, fullName, msg, ratio, asset: asset.name });
  await downloadToFile(asset.url, dest, { onProgress: (n) => progress(`${asset.name} ${(n / 1048576).toFixed(1)}MB`, asset.size ? Math.min(0.95, n / asset.size) : 0.5) });
  if (/\.zip$/i.test(safeName)) {
    progress('압축 푸는 중', 0.97);
    const outDir = path.join(relDir, safeName.replace(/\.zip$/i, ''));
    const zip = new (require('adm-zip'))(dest);
    for (const e of zip.getEntries()) {
      const target = path.resolve(outDir, e.entryName);
      if (!target.startsWith(path.resolve(outDir) + path.sep)) continue; // 폴더 밖으로 나가는 경로 차단 (zip slip)
      if (e.isDirectory) fs.mkdirSync(target, { recursive: true });
      else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, e.getData());
      }
    }
    fs.rmSync(dest, { force: true });
  }
  progress('완료', 1);
  bus.emit('apps-changed');
  return appInfo(id);
}

// 실행할 수 있는 파일 찾기 (.exe/.msi/.bat 등, 너무 깊이는 안 들어감)
function listLaunchables(root, depth = 0, out = []) {
  if (depth > 4 || out.length > 40) return out;
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, e.name);
    if (e.isDirectory()) listLaunchables(full, depth + 1, out);
    else if (/\.(exe|msi|msix|appx|bat|cmd|AppImage)$/i.test(e.name) && !/unins|uninstall|crashpad|helper|update/i.test(e.name)) out.push(full);
  }
  return out;
}

// 앱 폴더 안의 파일 경로만 허용
function resolveInApp(id, rel) {
  const dir = appDir(id);
  const full = path.resolve(dir, String(rel));
  if (!full.startsWith(dir + path.sep)) throw new Error('앱 폴더 밖의 파일은 실행할 수 없어요');
  if (!fs.existsSync(full)) throw new Error('파일이 없어요');
  return full;
}

// ── 실행 ────────────────────────────────────────────────────────
const running = new Map(); // id -> { proc?, server?, url, option, logs }
const lastRuns = new Map(); // id -> 마지막 실행 기록 (꺼진 뒤에도 오류를 직원에게 넘길 수 있게)
const LOG_MAX = 400;

const ERROR_RE = /(error|exception|traceback|failed|cannot find|not found|unexpected|syntaxerror|typeerror|referenceerror|modulenotfound|EADDRINUSE|ENOENT|오류|에러)/i;
function log(id, line) {
  const r = running.get(id);
  const text = String(line).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''); // 터미널 색상 코드 제거
  if (r) {
    r.logs.push(text);
    if (r.logs.length > LOG_MAX) r.logs.splice(0, r.logs.length - LOG_MAX);
    // 오류처럼 보이는 줄은 따로 모아 둔다 → "직원에게 고쳐달라고 하기"에 쓴다
    if (ERROR_RE.test(text) && !text.startsWith('$ ')) {
      r.errors.push(text);
      if (r.errors.length > 60) r.errors.shift();
      if (r.errors.length === 1) bus.emit('apps-changed');
    }
  }
  bus.emit('app-log', { id, line: text });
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
  running.set(id, { server, url, option: 'static', logs: [], errors: [] });
  watch(id);
  log(id, `🌐 웹 앱 실행: ${url}`);
  bus.emit('app-url', { id, url });
  bus.emit('apps-changed');
  return url;
}

// 명령 실행 (설치 단계 → 실행 단계). 출력에서 localhost 주소를 찾으면 창으로 띄운다
function expand(command) {
  const py = runtimes.pythonExe();
  return String(command).replace(/\{python\}/g, py ? q(py) : isWin ? 'python' : 'python3');
}

function runShell(id, rawCommand) {
  const command = expand(rawCommand);
  return new Promise((resolve, reject) => {
    const info = appInfo(id);
    log(id, `$ ${command}`);
    const proc = spawn(command, { cwd: info.dir, env: runtimes.buildEnv(), shell: true, windowsHide: true });
    const r = running.get(id);
    if (r) r.proc = proc;
    const onData = (d) => {
      for (const line of d.toString().split(/\r?\n/)) {
        if (!line.trim()) continue;
        log(id, line);
        const clean = line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
        const m = clean.match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?[^\s'")\]]*/);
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
}

async function runCommand(id, { setup, cmd, label }) {
  running.set(id, { proc: null, url: null, option: label || cmd, logs: [], errors: [] });
  watch(id);
  bus.emit('apps-changed');
  try {
    if (setup) {
      log(id, '📦 준비 단계 (설치) — 처음 한 번만, 시간이 걸릴 수 있어요');
      const code = await runShell(id, setup);
      if (!running.has(id)) return; // 도중에 중지
      if (code !== 0) throw new Error(`준비 단계 실패 (코드 ${code}). 로그를 확인하거나 🧭 AI 설치 안내를 받아 보세요.`);
    }
    const code = await runShell(id, cmd);
    const cur = running.get(id);
    if (cur) cur.exitCode = code;
    log(id, code === 0 ? '✅ 끝났어요' : `⏹ 종료됨 (코드 ${code})`);
  } catch (err) {
    log(id, `⚠️ ${err.message}`);
  } finally {
    const cur = running.get(id);
    if (cur) {
      cur.watcher?.close();
      lastRuns.set(id, { option: cur.option, logs: cur.logs.slice(-120), errors: cur.errors.slice(-60), exitCode: cur.exitCode ?? null, endedAt: Date.now() });
    }
    running.delete(id);
    bus.emit('app-stopped', { id });
    bus.emit('apps-changed');
  }
}

// 실행: optionId = 'static' | 감지된 실행 방법 id | 'custom'(직접 입력한 명령)
async function start(id, optionId, { custom } = {}) {
  if (running.has(id)) throw new Error('이미 실행 중이에요');
  if (optionId === 'static') return startStatic(id);
  let opt;
  if (optionId === 'custom') {
    const c = String(custom || '').trim();
    if (!c) throw new Error('실행할 명령을 입력하세요');
    opt = { cmd: c, label: c };
  } else {
    opt = appInfo(id).runOptions.find((o) => o.id === optionId);
    if (!opt) throw new Error('실행 방법을 찾지 못했어요');
  }
  runCommand(id, opt); // 오래 실행되므로 기다리지 않는다 (진행은 로그 이벤트로)
  return null;
}

// 터미널 창에서 실행: 키보드 입력이 필요한 프로그램(콘솔 게임, 질문하는 스크립트 등)용
function terminalCommand(id, optionId, { custom } = {}) {
  const info = appInfo(id);
  const opt = optionId === 'custom' ? { cmd: String(custom || '').trim() } : info.runOptions.find((o) => o.id === optionId);
  if (!opt?.cmd) throw new Error('실행 방법을 찾지 못했어요');
  const full = expand([opt.setup, opt.cmd].filter(Boolean).join(' && '));
  if (isWin) {
    spawn('cmd.exe', ['/c', 'start', `"${info.name || id}"`, 'cmd', '/k', full], { cwd: info.dir, env: runtimes.buildEnv(), detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
    return { opened: true };
  }
  return { opened: false, command: `cd ${q(info.dir)} && ${full}` };
}

// 🔁 자동 새로고침: 실행 중에 파일이 바뀌면 미리보기 창을 새로고침한다
const IGNORE_WATCH = /(^|[\\/])(node_modules|\.git|\.venv|__pycache__|dist|build|\.next|\.myco-releases)([\\/]|$)/;
function watch(id) {
  const r = running.get(id);
  if (!r || r.watcher) return;
  let timer = null;
  try {
    r.watcher = fs.watch(appInfo(id).dir, { recursive: true }, (ev, file) => {
      if (!file || IGNORE_WATCH.test(file) || /\.(log|tmp|swp)$/.test(file)) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        const cur = running.get(id);
        if (cur?.url) {
          log(id, `🔁 파일 변경 감지 (${file}) → 미리보기 새로고침`);
          bus.emit('app-reload', { id, url: cur.url });
        }
      }, 800);
    });
    r.watcher.on('error', () => {});
  } catch {
    /* 일부 환경은 폴더 감시를 지원하지 않는다 */
  }
}

// 중지: Windows는 자식 프로세스까지 한꺼번에 종료 (taskkill /T)
async function stop(id) {
  const r = running.get(id);
  if (!r) return false;
  running.delete(id);
  r.watcher?.close();
  if (r.server) await new Promise((res) => r.server.close(() => res()));
  if (r.proc && !r.proc.killed) {
    if (isWin) spawn('taskkill', ['/pid', String(r.proc.pid), '/T', '/F'], { windowsHide: true });
    else {
      try {
        process.kill(-r.proc.pid, 'SIGTERM');
      } catch {
        r.proc.kill('SIGTERM');
      }
    }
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
  return running.get(id)?.logs || lastRuns.get(id)?.logs || [];
}

module.exports = {
  setProjectResolver,
  bus, init, CATEGORIES, search, install, listApps, appInfo, remove, copyToProject, saveReview, saveGuide, detect,
  start, stop, stopAll, getLogs, terminalCommand,
  releases, downloadRelease, resolveInApp,
  _request: request,
};
