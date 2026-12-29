// ☁️ GitHub 동기화: 데스크탑에서 하던 프로젝트를 노트북에서 이어서 (반대도)
//
//   🖥️ 데스크탑 ──☁️ 올리기──▶ GitHub (비공개 저장소) ◀──⬇️ 받기── 💻 노트북
//
// - isomorphic-git(순수 JavaScript Git)이라 PC에 Git을 설치하지 않아도 된다.
// - 처음 올릴 때 비공개 저장소를 자동으로 만들고, 프로젝트 종류(웹·Node·Python·Unity)에 맞는 .gitignore를 넣는다.
// - 올리기 전에 막는 것: API 키 같은 비밀값이 든 파일, .env, GitHub 한도(100MB)를 넘는 큰 파일
// - 받기·덮어쓰기 전에 항상 🕰️ 기록에 저장 지점을 만든다 → 언제든 되돌릴 수 있다.
// - 양쪽에서 같은 부분을 고쳐 충돌하면 "내 것 / GitHub 것" 중 고르게 한다. 내 것으로 덮어쓸 때도 GitHub 쪽은 backup 브랜치로 남긴다.
const fs = require('fs');
const os = require('os');
const path = require('path');
const git = require('isomorphic-git');
const http = require('isomorphic-git/http/node');

let deps = {}; // { companyDir, projectsDir, getSettings, getToken, versions, bus, secretRules }
let GH_API = 'https://api.github.com';
let GIT_BASE = 'https://github.com';
const queues = new Map();

const MAX_FILE = 95 * 1024 * 1024; // GitHub는 100MB 넘는 파일을 거부한다
const BRANCH = 'main';
const META_FILE = '.myco.json';
const AUTO_BEGIN = '# ─── My AI Company 자동 (이 아래는 프로그램이 관리해요) ───';
const AUTO_END = '# ─── My AI Company 자동 끝 ───';

function init(d) {
  deps = d;
  if (d.ghApi) GH_API = d.ghApi;
  if (d.gitBase) GIT_BASE = d.gitBase;
}

// ── 저장 ─────────────────────────────────────────────────────────
const stateFile = () => path.join(deps.companyDir, 'sync.json');
function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return { projects: {} }; }
}
function writeState(s) {
  const tmp = stateFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, stateFile());
}
function linkOf(name) { return readState().projects[name] || null; }
function setLink(name, patch) {
  const s = readState();
  s.projects[name] = { ...(s.projects[name] || {}), ...patch };
  writeState(s);
  deps.bus?.emit('sync-changed', { project: name });
  return s.projects[name];
}

function serial(key, fn) {
  const prev = queues.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  queues.set(key, next);
  return next;
}

const dirOf = (name) => {
  const dir = path.join(deps.projectsDir(), String(name || ''));
  if (!name || path.dirname(dir) !== deps.projectsDir() || !fs.existsSync(dir)) throw new Error('없는 프로젝트예요');
  return dir;
};

// ── GitHub ───────────────────────────────────────────────────────
function token() {
  const t = deps.getToken();
  if (!t) throw Object.assign(new Error('GitHub 동기화 토큰이 없어요. ☁️ GitHub 탭에서 토큰을 먼저 저장하세요.'), { code: 'NO_TOKEN' });
  return t;
}
async function gh(pathname, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(GH_API + pathname, {
      method,
      headers: { Authorization: `Bearer ${token()}`, Accept: 'application/vnd.github+json', 'User-Agent': 'my-ai-company', 'X-GitHub-Api-Version': '2022-11-28', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    if (err.code === 'NO_TOKEN') throw err;
    throw new Error('GitHub에 연결할 수 없어요. 인터넷 연결을 확인하세요.');
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const msg = data?.message || `HTTP ${res.status}`;
    if (res.status === 401) throw new Error('GitHub 토큰이 맞지 않거나 만료됐어요. ☁️ GitHub 탭에서 새 토큰을 저장하세요.');
    if (res.status === 403 && /Resource not accessible|permission/i.test(msg)) throw new Error('이 토큰에는 권한이 부족해요. 저장소 만들기(Administration: Read and write)와 Contents: Read and write 권한이 필요해요.');
    throw Object.assign(new Error(`GitHub 오류: ${msg}`), { status: res.status, data });
  }
  return data;
}
const onAuth = () => ({ username: 'x-access-token', password: token() });
const remoteUrl = (owner, repo) => `${GIT_BASE}/${owner}/${repo}.git`;

async function me() {
  const u = await gh('/user');
  return { login: u.login, name: u.name || u.login };
}

// 한국어 프로젝트 이름 → 저장소 이름 (GitHub는 영문·숫자·-_. 만 가능)
function repoSlug(name) {
  const ascii = String(name).normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').replace(/^[-.]+|[-.]+$/g, '').toLowerCase();
  const short = Buffer.from(String(name)).toString('hex').slice(0, 6);
  return (ascii.length >= 3 ? ascii : `myco-project-${short}`).slice(0, 80);
}

// ── 프로젝트 종류와 .gitignore ──────────────────────────────────
function kindOf(dir) {
  if (fs.existsSync(path.join(dir, 'ProjectSettings', 'ProjectVersion.txt')) || fs.existsSync(path.join(dir, 'Assets')) && fs.existsSync(path.join(dir, 'ProjectSettings'))) return 'unity';
  if (fs.existsSync(path.join(dir, 'package.json'))) return 'node';
  if (['requirements.txt', 'pyproject.toml', 'setup.py'].some((f) => fs.existsSync(path.join(dir, f)))) return 'python';
  return 'other';
}
const IGNORE = {
  common: ['.env', '.env.*', '!.env.example', '!.env.sample', '*.log', '.DS_Store', 'Thumbs.db', 'desktop.ini', '.myco-releases/', '.cache/', '*.pem', '*.key'],
  node: ['node_modules/', 'dist/', 'build/', '.next/', 'out/', 'coverage/', '.vite/', 'release/'],
  python: ['__pycache__/', '*.pyc', '.venv/', 'venv/', '.pytest_cache/', '*.egg-info/'],
  unity: ['[Ll]ibrary/', '[Tt]emp/', '[Oo]bj/', '[Ll]ogs/', '[Uu]ser[Ss]ettings/', '[Bb]uild/', '[Bb]uilds/', '[Mm]emoryCaptures/', '[Rr]ecordings/', '*.csproj', '*.sln', '*.suo', '*.user', '*.pidb', '*.booproj', '*.svd', '*.pdb', '*.mdb', '*.opendb', '*.VC.db', '*.apk', '*.aab', '*.unitypackage', 'crashlytics-build.properties', '.vs/', '.idea/'],
  other: ['node_modules/', 'dist/', 'build/', '__pycache__/', '.venv/'],
};
function writeIgnore(dir, kind, bigFiles = []) {
  const file = path.join(dir, '.gitignore');
  let cur = '';
  try { cur = fs.readFileSync(file, 'utf8'); } catch {}
  const re = new RegExp(`${AUTO_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${AUTO_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n?`);
  const keepBig = (cur.match(re)?.[0] || '').split('\n').filter((l) => l.startsWith('/') && l.trim());
  const big = [...new Set([...keepBig, ...bigFiles.map((f) => '/' + f)])];
  const block = [AUTO_BEGIN, ...IGNORE.common, ...IGNORE[kind], ...(big.length ? ['# GitHub 한도(100MB)를 넘어서 올리지 않는 파일', ...big] : []), AUTO_END, ''].join('\n');
  const next = re.test(cur) ? cur.replace(re, block) : (cur.trim() ? cur.replace(/\n*$/, '\n\n') : '') + block;
  if (next !== cur) fs.writeFileSync(file, next);
  return big.map((b) => b.slice(1));
}

// 올릴 파일 목록 (.gitignore 반영)
async function matrix(dir) {
  return git.statusMatrix({ fs, dir, filter: (f) => !f.startsWith('.git/') });
}
function listFilesRaw(dir, rel = '', out = []) {
  let ents = [];
  try { ents = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (e.name === '.git') continue;
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) listFilesRaw(dir, p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

// 올리기 전 검사: 큰 파일은 자동으로 빼고, 비밀값이 든 파일은 올리기를 막는다
async function preflight(dir) {
  const kind = kindOf(dir);
  let bigAll = writeIgnore(dir, kind);
  const rows = await matrix(dir);
  const big = [];
  for (const [f, , work] of rows) {
    if (!work) continue;
    try { if (fs.statSync(path.join(dir, f)).size > MAX_FILE) big.push(f); } catch {}
  }
  if (big.length) bigAll = writeIgnore(dir, kind, big);
  const files = (big.length ? await matrix(dir) : rows).filter(([, , work]) => work).map(([f]) => f);
  const secrets = [];
  const rules = deps.secretRules || [];
  for (const f of files) {
    const full = path.join(dir, f);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (st.size > 2 * 1024 * 1024) continue;
    if (/^\.env(\.|$)/.test(path.basename(f)) && !/example|sample|template/i.test(f)) { secrets.push({ file: f, title: '.env 파일 (비밀값이 들어 있을 수 있음)' }); continue; }
    let text;
    try { text = fs.readFileSync(full, 'utf8'); } catch { continue; }
    if (text.includes('\u0000')) continue; // 바이너리
    for (const r of rules) {
      r.re.lastIndex = 0;
      if (r.re.test(text)) { secrets.push({ file: f, title: r.title }); break; }
    }
  }
  // 🛡️ 🗄️ 사내 데이터(원본·실제 값·비밀 문서 문장)가 섞였으면 막는다
  if (deps.dataGuard) { try { for (const h of deps.dataGuard(dir, files)) secrets.push({ file: h.file, title: h.why }); } catch {} }
  return { kind, big: bigAll, secrets, fileCount: files.length };
}

// ── 로컬 Git ─────────────────────────────────────────────────────
const AUTHOR = () => ({ name: deps.getSettings().gitAuthorName || 'My AI Company', email: deps.getSettings().gitAuthorEmail || 'myco@users.noreply.github.com' });
async function ensureRepo(dir) {
  if (!fs.existsSync(path.join(dir, '.git'))) await git.init({ fs, dir, defaultBranch: BRANCH });
}
async function head(dir) {
  try { return await git.resolveRef({ fs, dir, ref: 'HEAD' }); } catch { return null; }
}
async function remoteHead(dir) {
  try { return await git.resolveRef({ fs, dir, ref: `refs/remotes/origin/${BRANCH}` }); } catch { return null; }
}
async function changedFiles(dir) {
  const rows = await matrix(dir);
  return rows.filter(([, h, w, s]) => !(h === 1 && w === 1 && s === 1)).map(([f, h, w]) => ({ file: f, kind: h === 0 ? 'added' : w === 0 ? 'deleted' : 'modified' }));
}
async function commitAll(dir, message) {
  const rows = await matrix(dir);
  let n = 0;
  for (const [f, h, w, s] of rows) {
    if (h === 1 && w === 1 && s === 1) continue;
    if (w === 0) await git.remove({ fs, dir, filepath: f });
    else await git.add({ fs, dir, filepath: f });
    n++;
  }
  if (!n && (await head(dir))) return null;
  return git.commit({ fs, dir, message, author: AUTHOR() });
}
async function isAncestor(dir, oid, ancestor) {
  if (!oid || !ancestor) return false;
  if (oid === ancestor) return true;
  try { return await git.isDescendent({ fs, dir, oid, ancestor, depth: -1 }); } catch { return false; }
}
async function fetchRemote(dir) {
  try {
    await git.fetch({ fs, http, dir, remote: 'origin', ref: BRANCH, singleBranch: true, onAuth, tags: false });
    return remoteHead(dir);
  } catch (err) {
    if (/Could not find|not found|404|couldn't find remote ref|empty/i.test(err.message)) return null; // 아직 빈 저장소
    if (/401|403|auth/i.test(err.message)) throw new Error('GitHub 토큰 권한을 확인하세요 (Contents: Read and write).');
    throw new Error('GitHub에서 받아 오지 못했어요: ' + err.message.slice(0, 160));
  }
}
async function snapshot(name, label) {
  try { await deps.versions?.snapshot?.({ name, path: dirOf(name) }, label); } catch {}
}
function stamp() {
  return `${os.hostname()} · ${new Date().toLocaleString('ko-KR')}`;
}

// ── 상태 ─────────────────────────────────────────────────────────
async function status(name) {
  const dir = dirOf(name);
  const link = linkOf(name);
  const out = { project: name, linked: !!link, link, hasGit: fs.existsSync(path.join(dir, '.git')), kind: kindOf(dir), tokenSet: !!deps.getToken() };
  if (out.hasGit) {
    try { out.changes = (await changedFiles(dir)).length; } catch { out.changes = 0; }
    out.head = await head(dir);
  }
  if (link) out.remoteNewer = !!link.remoteNewer;
  return out;
}

// 원격에 새 커밋이 있는지 가볍게 확인 (API 한 번, 파일은 안 받음)
async function checkRemote(name) {
  const link = linkOf(name);
  if (!link || !deps.getToken()) return null;
  try {
    const c = await gh(`/repos/${link.owner}/${link.repo}/commits/${BRANCH}`);
    const newer = !!c?.sha && c.sha !== link.lastSyncSha;
    if (newer !== !!link.remoteNewer || c?.sha !== link.remoteSha) setLink(name, { remoteNewer: newer, remoteSha: c?.sha, remoteMessage: c?.commit?.message?.split('\n')[0] || '', remoteAt: c?.commit?.author?.date || '' });
    return newer;
  } catch (err) {
    if (err.status === 409 || err.status === 404) return false; // 빈 저장소
    return null;
  }
}
async function checkAll() {
  const names = Object.keys(readState().projects);
  const out = {};
  for (const n of names) {
    try { dirOf(n); } catch { continue; }
    out[n] = await checkRemote(n);
  }
  return out;
}

// ── ☁️ 올리기 ────────────────────────────────────────────────────
function push(name, { repoName, message } = {}) {
  return serial(name, async () => {
    const dir = dirOf(name);
    token();
    await ensureRepo(dir);
    const pre = await preflight(dir);
    if (pre.secrets.length) {
      const e = new Error(`올리면 안 되는 내용이 있어서 올리지 않았어요: ${pre.secrets.slice(0, 5).map((s) => `${s.file} (${s.title})`).join(', ')}. API 키는 환경변수(.env)로 옮기고, 사내 데이터는 프로젝트 폴더에서 빼고 🗄️ 데이터 탭으로만 넣으세요.`);
      e.code = 'SECRETS';
      e.secrets = pre.secrets;
      throw e;
    }
    let link = linkOf(name);
    if (!link) {
      // 저장소 만들기 (비공개)
      const user = await me();
      const repo = repoSlug(repoName || name);
      let created;
      try {
        created = await gh('/user/repos', { method: 'POST', body: { name: repo, private: true, description: `My AI Company 프로젝트: ${name}`.slice(0, 300), auto_init: false } });
      } catch (err) {
        if (err.status === 422) throw Object.assign(new Error(`GitHub에 "${repo}" 저장소가 이미 있어요. 다른 이름을 쓰거나 「기존 저장소에 연결」을 고르세요.`), { code: 'REPO_EXISTS', repo });
        throw err;
      }
      link = setLink(name, { owner: created.owner?.login || user.login, repo: created.name, url: created.html_url, linkedAt: Date.now() });
    }
    // 원격 주소
    const remotes = await git.listRemotes({ fs, dir });
    const url = remoteUrl(link.owner, link.repo);
    if (!remotes.some((r) => r.remote === 'origin')) await git.addRemote({ fs, dir, remote: 'origin', url });
    else if (remotes.find((r) => r.remote === 'origin').url !== url) { await git.deleteRemote({ fs, dir, remote: 'origin' }); await git.addRemote({ fs, dir, remote: 'origin', url }); }
    // 메타 파일 (다른 PC에서 가져올 때 원래 이름으로)
    const metaPath = path.join(dir, META_FILE);
    const meta = { name, kind: pre.kind, by: 'My AI Company' };
    try { const cur = JSON.parse(fs.readFileSync(metaPath, 'utf8')); if (cur.name === meta.name && cur.kind === meta.kind) meta.same = true; } catch {}
    if (!meta.same) fs.writeFileSync(metaPath, JSON.stringify({ name, kind: pre.kind, by: 'My AI Company' }, null, 2) + '\n');
    // 커밋
    await commitAll(dir, message || `작업 저장 (${stamp()})`);
    // 원격과 비교
    const remote = await fetchRemote(dir);
    let local = await head(dir);
    if (remote && !(await isAncestor(dir, local, remote))) {
      if (await isAncestor(dir, remote, local)) {
        // 내 쪽이 뒤처짐 → 이 경우는 받기가 먼저
        throw Object.assign(new Error('GitHub에 다른 PC에서 올린 새 내용이 있어요. ⬇️ 받기를 먼저 하세요.'), { code: 'BEHIND' });
      }
      // 양쪽 다 바뀜 → 자동 합치기
      const merged = await mergeRemote(name, dir);
      if (merged.conflict) return merged;
      local = await head(dir);
    }
    if (remote === local) {
      setLink(name, { lastSyncSha: local, lastPush: Date.now(), remoteNewer: false });
      return { ok: true, pushed: false, message: '이미 GitHub와 같아요.', big: pre.big, link: linkOf(name) };
    }
    try {
      await git.push({ fs, http, dir, remote: 'origin', ref: BRANCH, onAuth });
    } catch (err) {
      if (/not a simple fast-forward|rejected|non-fast-forward/i.test(err.message)) throw Object.assign(new Error('GitHub에 새 내용이 생겼어요. ⬇️ 받기를 먼저 하세요.'), { code: 'BEHIND' });
      if (/401|403|auth/i.test(err.message)) throw new Error('올리기 권한이 없어요. 토큰에 Contents: Read and write 권한이 있는지 확인하세요.');
      throw new Error('올리지 못했어요: ' + err.message.slice(0, 160));
    }
    setLink(name, { lastSyncSha: local, lastPush: Date.now(), remoteNewer: false, remoteSha: local });
    return { ok: true, pushed: true, files: pre.fileCount, big: pre.big, link: linkOf(name) };
  });
}

// 기존 저장소에 연결 (이름이 겹치거나, 이미 만들어 둔 저장소가 있을 때)
async function linkExisting(name, fullName) {
  const m = /^([\w.-]+)\/([\w.-]+)$/.exec(String(fullName || '').trim());
  if (!m) throw new Error('저장소를 "아이디/이름" 형식으로 적어 주세요');
  const r = await gh(`/repos/${m[1]}/${m[2]}`);
  return { ...setLink(name, { owner: r.owner.login, repo: r.name, url: r.html_url, linkedAt: Date.now() }), isPublic: !r.private };
}

// ── ⬇️ 받기 ──────────────────────────────────────────────────────
async function mergeRemote(name, dir) {
  try {
    const r = await git.merge({ fs, dir, ours: BRANCH, theirs: `remotes/origin/${BRANCH}`, author: AUTHOR(), message: `다른 PC의 변경 합치기 (${stamp()})`, abortOnConflict: true });
    await git.checkout({ fs, dir, ref: BRANCH, force: true });
    return { ok: true, merged: true, fastForward: !!r.fastForward };
  } catch (err) {
    if (err.code === 'MergeConflictError' || /conflict/i.test(err.message)) {
      const files = err.data?.filepaths || [];
      setLink(name, { conflict: { files, at: Date.now() } });
      return { ok: false, conflict: true, files };
    }
    if (err.code === 'MergeNotSupportedError') {
      setLink(name, { conflict: { files: [], at: Date.now() } });
      return { ok: false, conflict: true, files: [], note: '자동으로 합칠 수 없는 변경이에요' };
    }
    throw err;
  }
}

function pull(name) {
  return serial(name, async () => {
    const dir = dirOf(name);
    const link = linkOf(name);
    if (!link) throw new Error('아직 GitHub에 연결되지 않은 프로젝트예요. ☁️ 올리기를 먼저 하세요.');
    await ensureRepo(dir);
    const remotes = await git.listRemotes({ fs, dir });
    if (!remotes.some((r) => r.remote === 'origin')) await git.addRemote({ fs, dir, remote: 'origin', url: remoteUrl(link.owner, link.repo) });
    await snapshot(name, '⬇️ 받기 전 자동 저장');
    writeIgnore(dir, kindOf(dir));
    await commitAll(dir, `받기 전 내 작업 저장 (${stamp()})`);
    const remote = await fetchRemote(dir);
    if (!remote) return { ok: true, changed: false, message: 'GitHub 저장소가 아직 비어 있어요.' };
    const local = await head(dir);
    if (local && (await isAncestor(dir, local, remote))) {
      setLink(name, { lastSyncSha: local, lastPull: Date.now(), remoteNewer: false });
      return { ok: true, changed: false, message: '이미 최신이에요.' };
    }
    let result;
    if (!local) {
      await git.writeRef({ fs, dir, ref: `refs/heads/${BRANCH}`, value: remote, force: true });
      await git.checkout({ fs, dir, ref: BRANCH, force: true });
      result = { ok: true, changed: true, fastForward: true };
    } else {
      result = await mergeRemote(name, dir);
      if (result.conflict) return result;
      result.changed = true;
    }
    const now = await head(dir);
    setLink(name, { lastSyncSha: now === remote ? remote : link.lastSyncSha, lastPull: Date.now(), remoteNewer: now !== remote, conflict: null });
    // 합친 결과(내 변경 + 원격 변경)는 아직 GitHub에 없으니 올려 둔다
    if (now !== remote) {
      try {
        await git.push({ fs, http, dir, remote: 'origin', ref: BRANCH, onAuth });
        setLink(name, { lastSyncSha: now, remoteNewer: false, remoteSha: now });
        result.pushedMerge = true;
      } catch {}
    }
    deps.bus?.emit('projects-changed');
    return result;
  });
}

// 충돌 해결: mine = 내 것으로 올리기 (GitHub 쪽은 backup 브랜치에 보관) / theirs = GitHub 것으로 맞추기 (내 쪽은 🕰️ 기록에 보관)
function resolve(name, choice) {
  return serial(name, async () => {
    const dir = dirOf(name);
    const remote = await fetchRemote(dir);
    if (!remote) throw new Error('GitHub 저장소가 비어 있어요');
    if (choice === 'theirs') {
      await snapshot(name, '⬇️ GitHub 것으로 맞추기 전 내 작업');
      await git.writeRef({ fs, dir, ref: `refs/heads/${BRANCH}`, value: remote, force: true });
      await git.checkout({ fs, dir, ref: BRANCH, force: true });
      setLink(name, { lastSyncSha: remote, lastPull: Date.now(), remoteNewer: false, conflict: null });
      deps.bus?.emit('projects-changed');
      return { ok: true, choice, message: 'GitHub 것으로 맞췄어요. 내 작업은 🕰️ 기록에 저장돼 있어요.' };
    }
    if (choice === 'mine') {
      const backup = `backup-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12)}`;
      await git.writeRef({ fs, dir, ref: `refs/heads/${backup}`, value: remote, force: true });
      await git.push({ fs, http, dir, remote: 'origin', ref: backup, onAuth });
      await commitAll(dir, `작업 저장 (${stamp()})`);
      await git.push({ fs, http, dir, remote: 'origin', ref: BRANCH, force: true, onAuth });
      const now = await head(dir);
      setLink(name, { lastSyncSha: now, lastPush: Date.now(), remoteNewer: false, remoteSha: now, conflict: null });
      return { ok: true, choice, backup, message: `내 것으로 올렸어요. GitHub에 있던 내용은 "${backup}" 브랜치에 남겨 뒀어요.` };
    }
    throw new Error('mine 또는 theirs를 골라 주세요');
  });
}

// ── 📥 GitHub에서 가져오기 ───────────────────────────────────────
async function listRepos() {
  const repos = await gh('/user/repos?per_page=100&sort=updated&affiliation=owner');
  const linked = new Set(Object.values(readState().projects).map((l) => `${l.owner}/${l.repo}`.toLowerCase()));
  return repos.map((r) => ({ fullName: r.full_name, name: r.name, private: r.private, description: r.description || '', updatedAt: r.pushed_at || r.updated_at, isMyco: /^My AI Company 프로젝트/.test(r.description || ''), linked: linked.has(r.full_name.toLowerCase()), sizeKb: r.size }));
}

async function cloneRepo(fullName, localName) {
  const m = /^([\w.-]+)\/([\w.-]+)$/.exec(String(fullName || ''));
  if (!m) throw new Error('저장소 이름이 올바르지 않아요');
  const tmp = path.join(deps.projectsDir(), `.myco-clone-${Date.now()}`);
  try {
    await git.clone({ fs, http, dir: tmp, url: remoteUrl(m[1], m[2]), ref: BRANCH, singleBranch: true, onAuth });
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    if (/not found|404/i.test(err.message)) throw new Error('저장소를 찾지 못했거나 비어 있어요');
    throw new Error('가져오지 못했어요: ' + err.message.slice(0, 160));
  }
  let name = localName;
  if (!name) {
    try { name = JSON.parse(fs.readFileSync(path.join(tmp, META_FILE), 'utf8')).name; } catch {}
  }
  name = String(name || m[2]).trim().replace(/[\\/:*?"<>|.]+/g, '-').slice(0, 50) || m[2];
  const dest = path.join(deps.projectsDir(), name);
  if (fs.existsSync(dest)) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw Object.assign(new Error(`이 PC에 "${name}" 프로젝트가 이미 있어요. 그 프로젝트에서 ⬇️ 받기를 하거나 다른 이름으로 가져오세요.`), { code: 'EXISTS', name });
  }
  fs.renameSync(tmp, dest);
  const sha = await head(dest);
  setLink(name, { owner: m[1], repo: m[2], url: `https://github.com/${m[1]}/${m[2]}`, linkedAt: Date.now(), lastSyncSha: sha, lastPull: Date.now(), remoteNewer: false });
  deps.bus?.emit('projects-changed');
  return { ok: true, name, kind: kindOf(dest), needsInstall: fs.existsSync(path.join(dest, 'package.json')) && !fs.existsSync(path.join(dest, 'node_modules')) };
}

function unlink(name) {
  const s = readState();
  delete s.projects[name];
  writeState(s);
  deps.bus?.emit('sync-changed', { project: name });
  return true;
}

// 끄기 전에: 올리지 않은 변경이 있는 연결된 프로젝트
async function dirtyLinked() {
  const out = [];
  for (const name of Object.keys(readState().projects)) {
    try {
      const dir = dirOf(name);
      if (!fs.existsSync(path.join(dir, '.git'))) continue;
      const n = (await changedFiles(dir)).length;
      const link = linkOf(name);
      const local = await head(dir);
      if (n || (local && local !== link.lastSyncSha)) out.push({ name, changes: n });
    } catch {}
  }
  return out;
}

function summary() {
  const s = readState();
  return { tokenSet: !!deps.getToken(), projects: s.projects };
}

module.exports = { init, status, push, pull, resolve, linkExisting, listRepos, cloneRepo, unlink, checkRemote, checkAll, dirtyLinked, summary, me, _repoSlug: repoSlug, _kindOf: kindOf, _preflight: preflight };
