// 🕰️ 버전 기록 (Git 안전망): 프로젝트 작업 전후로 자동 저장 지점(커밋)을 만들고, 원하는 시점으로 되돌린다.
// - isomorphic-git(순수 JavaScript Git)이라 PC에 Git이 없어도 동작한다.
// - 저장소는 프로젝트 폴더가 아니라 회사 폴더의 versions/<프로젝트>.git 에 따로 둔다.
//   → 사용자의 원래 .git이나 파일을 건드리지 않는다.
const fs = require('fs');
const path = require('path');
const git = require('isomorphic-git');

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'release', '.next', 'coverage', '__pycache__', '.venv', 'venv', '.myco-releases', '.cache', 'target', 'out']);
const MAX_FILE = 20 * 1024 * 1024; // 20MB 넘는 파일은 기록하지 않는다
const AUTHOR = { name: 'My AI Company', email: 'myco@localhost' };

let ROOT = null; // <회사 폴더>/versions
const queues = new Map(); // 프로젝트별로 한 번에 하나씩

function init(companyDir) {
  ROOT = path.join(companyDir, 'versions');
  fs.mkdirSync(ROOT, { recursive: true });
}

function gitdirOf(projectName) {
  const safe = String(projectName).replace(/[^\p{L}\p{N}_.-]/gu, '_');
  return path.join(ROOT, safe + '.git');
}

function serial(key, fn) {
  const prev = queues.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  queues.set(key, next);
  return next;
}

async function headOid(gitdir) {
  try {
    return await git.resolveRef({ fs, gitdir, ref: 'HEAD' });
  } catch {
    return null; // 아직 커밋이 없다
  }
}

async function ensureRepo(dir, gitdir) {
  if (!fs.existsSync(path.join(gitdir, 'HEAD'))) await git.init({ fs, dir, gitdir, defaultBranch: 'main' });
}

function skipped(filepath, dir) {
  const parts = filepath.split('/');
  if (parts.some((p) => SKIP_DIRS.has(p))) return true;
  try {
    const st = fs.statSync(path.join(dir, filepath));
    return st.isFile() && st.size > MAX_FILE;
  } catch {
    return false;
  }
}

// 두 트리(커밋 또는 작업 폴더)를 비교해서 바뀐 파일 목록을 만든다. 무시할 폴더는 아예 들어가지 않는다.
async function diffTrees(dir, gitdir, a, b) {
  const changes = [];
  await git.walk({
    fs, dir, gitdir,
    trees: [a, b],
    map: async (filepath, [ea, eb]) => {
      if (filepath === '.') return;
      if (skipped(filepath, dir)) return null; // null → 이 폴더 안은 보지 않음
      const ta = ea && (await ea.type());
      const tb = eb && (await eb.type());
      if (ta === 'tree' || tb === 'tree') return; // 폴더는 안으로 계속
      if (ta && ta !== 'blob') return;
      if (tb && tb !== 'blob') return;
      if (!ea) return changes.push({ path: filepath, kind: 'A' });
      if (!eb) return changes.push({ path: filepath, kind: 'D' });
      if ((await ea.oid()) !== (await eb.oid())) changes.push({ path: filepath, kind: 'M' });
    },
  });
  return changes;
}

const HEAD_TREE = () => git.TREE({ ref: 'HEAD' });

/**
 * 지금 상태를 저장 지점으로 남긴다. 바뀐 게 없으면 null.
 * @returns {{ sha, files: [{path, kind}] } | null}
 */
function snapshot(project, message) {
  return serial(project.name, async () => {
    const dir = project.path;
    const gitdir = gitdirOf(project.name);
    await ensureRepo(dir, gitdir);
    const head = await headOid(gitdir);
    const changes = head ? await diffTrees(dir, gitdir, HEAD_TREE(), git.WORKDIR()) : listAll(dir);
    if (!changes.length) return null;
    for (const c of changes) {
      if (c.kind === 'D') await git.remove({ fs, dir, gitdir, filepath: c.path });
      else await git.add({ fs, dir, gitdir, filepath: c.path });
    }
    const sha = await git.commit({ fs, dir, gitdir, author: AUTHOR, message: String(message).slice(0, 300) });
    return { sha, files: changes };
  });
}

// 첫 저장 지점: 작업 폴더의 모든 파일
function listAll(dir, rel = '') {
  const out = [];
  for (const ent of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${ent.name}` : ent.name;
    if (skipped(p, dir)) continue;
    if (ent.isDirectory()) out.push(...listAll(dir, p));
    else if (ent.isFile()) out.push({ path: p, kind: 'A' });
  }
  return out;
}

// 저장 지점 목록 (최신순)
async function list(project, depth = 60) {
  const gitdir = gitdirOf(project.name);
  if (!(await headOid(gitdir))) return [];
  const commits = await git.log({ fs, gitdir, depth });
  return commits.map((c) => ({ sha: c.oid, short: c.oid.slice(0, 7), message: c.commit.message.trim(), time: c.commit.author.timestamp * 1000, parent: c.commit.parent[0] || null }));
}

// 그 저장 지점에서 바뀐 파일 (바로 앞 저장 지점과 비교)
async function changes(project, sha) {
  const dir = project.path;
  const gitdir = gitdirOf(project.name);
  const [c] = await git.log({ fs, gitdir, ref: sha, depth: 1 });
  const parent = c.commit.parent[0];
  if (!parent) return listTree(dir, gitdir, sha);
  return diffTrees(dir, gitdir, git.TREE({ ref: parent }), git.TREE({ ref: sha }));
}
async function listTree(dir, gitdir, sha) {
  const files = [];
  await git.walk({ fs, dir, gitdir, trees: [git.TREE({ ref: sha })], map: async (p, [e]) => { if (p !== '.' && (await e.type()) === 'blob') files.push({ path: p, kind: 'A' }); } });
  return files;
}

// 지금 상태와 저장 지점의 차이 (아직 저장 안 된 변경)
async function pending(project) {
  const gitdir = gitdirOf(project.name);
  if (!(await headOid(gitdir))) return listAll(project.path);
  return diffTrees(project.path, gitdir, HEAD_TREE(), git.WORKDIR());
}

/**
 * 그 저장 지점의 상태로 되돌린다. 되돌리기 전 상태도 먼저 저장해서, 되돌린 것도 다시 되돌릴 수 있다.
 */
async function restore(project, sha) {
  if (!/^[0-9a-f]{40}$/.test(String(sha))) throw new Error('잘못된 저장 지점');
  await snapshot(project, '📸 되돌리기 전 자동 저장');
  return serial(project.name, async () => {
    const dir = project.path;
    const gitdir = gitdirOf(project.name);
    const diffs = await diffTrees(dir, gitdir, git.TREE({ ref: sha }), git.WORKDIR());
    for (const d of diffs) {
      const full = path.join(dir, d.path);
      if (!full.startsWith(dir + path.sep)) continue; // 프로젝트 밖은 절대 안 건드림
      if (d.kind === 'A') {
        fs.rmSync(full, { force: true }); // 그 시점엔 없던 파일 → 지움
      } else {
        const { blob } = await git.readBlob({ fs, gitdir, oid: sha, filepath: d.path });
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, Buffer.from(blob));
      }
    }
    return diffs;
  }).then(async (diffs) => {
    const r = await snapshot(project, `⏪ ${sha.slice(0, 7)} 시점으로 되돌림`);
    return { restored: diffs.length, sha: r?.sha || null };
  });
}

// 프로젝트 이름이 바뀌거나 지워질 때 기록도 정리 (지금은 수동 삭제만)
function removeHistory(projectName) {
  fs.rmSync(gitdirOf(projectName), { recursive: true, force: true });
}

// 🔀 PR용: 마지막 저장 지점, 그 시점의 파일 목록(경로 → oid)과 내용
async function head(projectName) {
  return headOid(gitdirOf(projectName));
}
async function treeAt(projectName, sha) {
  const map = new Map();
  if (!sha) return map;
  const gitdir = gitdirOf(projectName);
  await git.walk({ fs, gitdir, trees: [git.TREE({ ref: sha })], map: async (p, [e]) => { if (p !== '.' && e && (await e.type()) === 'blob') map.set(p, await e.oid()); } });
  return map;
}
async function readAt(projectName, sha, filepath) {
  if (!sha) return null;
  try {
    const { blob } = await git.readBlob({ fs, gitdir: gitdirOf(projectName), oid: sha, filepath });
    return Buffer.from(blob);
  } catch {
    return null;
  }
}

module.exports = { init, snapshot, list, changes, pending, restore, removeHistory, gitdirOf, head, treeAt, readAt, skipped, SKIP_DIRS };
