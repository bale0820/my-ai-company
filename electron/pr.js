// 🔀 작업 브랜치 + PR (현업 개발팀 방식)
// - 직원은 본 프로젝트 폴더가 아니라 PR마다 따로 만든 "작업 폴더"(브랜치)에서 일한다.
// - 끝나면 PR이 "검토 대기"가 되고: 🧪 자동 검사(비밀값·충돌 표시·테스트·빌드) + 🔁 코드 리뷰를 거친다.
// - CEO가 ✅ 합치기를 눌러야 본 프로젝트에 반영된다. 합치기 전후로 🕰️ 저장 지점을 남긴다.
// - 시작 시점(base) 이후 본 프로젝트가 바뀌었으면 3-way로 합치고, 같은 곳을 고쳤으면 충돌로 멈춘다.
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { spawn } = require('child_process');
const git = require('isomorphic-git');
const Diff = require('diff');

let deps = {}; // { companyDir, projectsDir, versions, bus, getSettings, secretRules, npmRunner, buildEnv }
let state = { next: {}, prs: [] };
const queues = new Map();

const LINK_DIRS = ['node_modules', '.venv', 'venv']; // 무거운 폴더는 복사하지 않고 연결(junction)만
const MARK_RE = /^(<{7}|>{7}) /m;
const MAX_PATCH = 200 * 1024;
const CHECK_TIMEOUT = 5 * 60 * 1000;

// ── 저장 ─────────────────────────────────────────────────────────
const stateFile = () => path.join(deps.companyDir, 'prs.json');
function load() {
  try { state = JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { state = { next: {}, prs: [] }; }
  state.next = state.next || {};
  state.prs = Array.isArray(state.prs) ? state.prs : [];
}
function save() {
  const tmp = stateFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, stateFile());
}
function changed(pr) {
  pr.updatedAt = Date.now();
  save();
  deps.bus?.emit('pr-changed', { project: pr.project, id: pr.id });
}
function serial(key, fn) {
  const prev = queues.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  queues.set(key, next);
  return next;
}
function log(pr, text) {
  pr.log = [...(pr.log || []), { at: Date.now(), text }].slice(-40);
}

function init(d) {
  deps = d;
  fs.mkdirSync(path.join(d.companyDir, 'branches'), { recursive: true });
  load();
  // 프로그램이 작업 도중 꺼졌으면 "작업 중" → "검토 대기"로
  let dirty = false;
  for (const pr of state.prs) {
    if (pr.status === 'working') { pr.status = 'open'; dirty = true; }
    if (pr.checks?.state === 'running') { pr.checks.state = 'none'; dirty = true; }
    if (pr.review?.state === 'running') { pr.review.state = 'none'; dirty = true; }
  }
  if (dirty) save();
}

// ── 조회 ─────────────────────────────────────────────────────────
const isOpen = (pr) => pr.status === 'working' || pr.status === 'open';
function get(id) {
  const pr = state.prs.find((p) => p.id === id);
  if (!pr) throw new Error('없는 PR이에요');
  return pr;
}
function list(projectName) {
  return state.prs.filter((p) => !projectName || p.project === projectName).sort((a, b) => b.n - a.n || b.createdAt - a.createdAt);
}
function openCounts() {
  const out = {};
  for (const p of state.prs) if (isOpen(p)) out[p.project] = (out[p.project] || 0) + 1;
  return out;
}
// 이 직원이 이 프로젝트에서 진행 중인 PR (이어서 말하면 같은 PR에 계속 쌓인다)
function active(agentId, projectName) {
  return list(projectName).find((p) => p.agentId === agentId && isOpen(p)) || null;
}
const mainDir = (projectName) => path.join(deps.projectsDir(), projectName);
// Unity 프로젝트는 Library(수 GB)를 매번 다시 만들어야 해서 PR 방식에서 뺀다
function eligible(projectName) {
  if (!projectName || /#PR\d+$/.test(projectName)) return false;
  const dir = mainDir(projectName);
  return fs.existsSync(dir) && !fs.existsSync(path.join(dir, 'ProjectSettings', 'ProjectVersion.txt'));
}
function branchProject(pr) {
  return { name: `${pr.project}#PR${pr.n}`, path: pr.dir, prId: pr.id, base: pr.project };
}
// "쇼핑몰#PR3" → 작업 폴더 (▶ 미리보기·🗺️ 지도가 PR 폴더에서도 동작하게)
function byBranchName(name) {
  const m = /^(.*)#PR(\d+)$/.exec(String(name || ''));
  if (!m) return null;
  const pr = state.prs.find((p) => p.project === m[1] && p.n === Number(m[2]) && isOpen(p));
  return pr && fs.existsSync(pr.dir) ? branchProject(pr) : null;
}

// ── 파일 비교 ────────────────────────────────────────────────────
function walkFiles(dir, rel = '', out = []) {
  let ents;
  try { ents = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return out; }
  for (const ent of ents) {
    const p = rel ? `${rel}/${ent.name}` : ent.name;
    if (ent.isSymbolicLink()) continue; // 연결된 node_modules 등
    if (deps.versions.skipped(p, dir)) continue;
    if (ent.isDirectory()) walkFiles(dir, p, out);
    else if (ent.isFile()) out.push(p);
  }
  return out;
}
async function oidOf(full) {
  try { return (await git.hashBlob({ object: fs.readFileSync(full) })).oid; } catch { return null; }
}
// base 저장 지점과 폴더를 비교 → [{path, kind: A|M|D}]
async function diffAgainstBase(projectName, base, dir) {
  const tree = await deps.versions.treeAt(projectName, base);
  const out = [];
  const seen = new Set();
  for (const f of walkFiles(dir)) {
    seen.add(f);
    const oid = await oidOf(path.join(dir, f));
    if (!tree.has(f)) out.push({ path: f, kind: 'A' });
    else if (tree.get(f) !== oid) out.push({ path: f, kind: 'M' });
  }
  for (const f of tree.keys()) if (!seen.has(f) && !deps.versions.skipped(f, dir)) out.push({ path: f, kind: 'D' });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}
const readOrNull = (full) => { try { return fs.readFileSync(full); } catch { return null; } };
const isText = (buf) => !buf || !buf.subarray(0, 8000).includes(0);
const same = (a, b) => (a === null && b === null) || (a !== null && b !== null && Buffer.compare(a, b) === 0);
function safeJoin(dir, rel) {
  const full = path.join(dir, rel);
  if (!full.startsWith(dir + path.sep)) throw new Error('폴더 밖 경로');
  return full;
}
function writeOrDelete(dir, rel, buf) {
  const full = safeJoin(dir, rel);
  if (buf === null) fs.rmSync(full, { force: true });
  else {
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, buf);
  }
}
// 3-way 합치기: base→theirs 변경을 ours에 적용. 같은 곳을 고쳤으면 null
function merge3(base, ours, theirs) {
  if (same(ours, base)) return { buf: theirs };
  if (same(ours, theirs) || same(theirs, base)) return { buf: ours };
  if (base === null || ours === null || theirs === null) return null; // 한쪽은 지우고 한쪽은 고침
  if (!isText(base) || !isText(ours) || !isText(theirs)) return null;
  const patch = Diff.structuredPatch('a', 'b', base.toString('utf8'), theirs.toString('utf8'));
  const out = Diff.applyPatch(ours.toString('utf8'), patch);
  return out === false ? null : { buf: Buffer.from(out, 'utf8') };
}

// ── 시작: 작업 폴더 만들기 ───────────────────────────────────────
function copyTree(src, dst, rel = '') {
  for (const ent of fs.readdirSync(path.join(src, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${ent.name}` : ent.name;
    const from = path.join(src, p);
    const to = path.join(dst, p);
    if (ent.isDirectory()) {
      if (!rel && LINK_DIRS.includes(ent.name)) {
        try { fs.symlinkSync(from, to, 'junction'); } catch {}
        continue;
      }
      if (ent.name === '.git' || deps.versions.SKIP_DIRS.has(ent.name)) continue;
      fs.mkdirSync(to, { recursive: true });
      copyTree(src, dst, p);
    } else if (ent.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}
function removeDir(dir) {
  if (!dir || !fs.existsSync(dir)) return;
  for (const name of LINK_DIRS) {
    const p = path.join(dir, name);
    try { if (fs.lstatSync(p).isSymbolicLink()) fs.unlinkSync(p); } catch {}
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

async function start(projectName, { agentId, title, taskId } = {}) {
  if (!eligible(projectName)) throw new Error('이 프로젝트는 PR 방식으로 작업할 수 없어요');
  const project = { name: projectName, path: mainDir(projectName) };
  await deps.versions.snapshot(project, '📸 PR 시작 전 자동 저장').catch(() => null);
  const base = await deps.versions.head(projectName);
  const n = (state.next[projectName] || 0) + 1;
  state.next[projectName] = n;
  const id = randomUUID().slice(0, 8);
  const safe = projectName.replace(/[^\p{L}\p{N}_.-]/gu, '_');
  const dir = path.join(deps.companyDir, 'branches', safe, `pr-${n}`);
  removeDir(dir);
  fs.mkdirSync(dir, { recursive: true });
  copyTree(project.path, dir);
  const pr = {
    id, n, project: projectName, title: String(title || '작업').replace(/\s+/g, ' ').slice(0, 80), agentId: agentId || null, taskId: taskId || null,
    status: 'working', base, dir, createdAt: Date.now(), files: [],
    checks: { state: 'none', items: [] }, review: { state: 'none' }, conflicts: [], log: [],
  };
  log(pr, '🔀 작업 폴더를 만들었어요 (본 프로젝트 복사본)');
  state.prs.push(pr);
  changed(pr);
  return pr;
}

function setStatus(id, status) {
  const pr = get(id);
  if (!isOpen(pr)) throw new Error('이미 끝난 PR이에요');
  pr.status = status;
  changed(pr);
  return pr;
}

// 직원 작업이 끝나면: 바뀐 파일을 다시 세고 "검토 대기"로. 검사·리뷰는 다시 해야 함
function afterWork(id) {
  return serial(id, async () => {
    const pr = get(id);
    if (!isOpen(pr)) return pr;
    const before = JSON.stringify(pr.files);
    pr.files = await diffAgainstBase(pr.project, pr.base, pr.dir);
    pr.status = 'open';
    if (JSON.stringify(pr.files) !== before) {
      pr.checks = { state: 'none', items: [] };
      pr.review = { state: 'none' };
      log(pr, `✏️ 직원 작업 반영 · 바뀐 파일 ${pr.files.length}개`);
    }
    changed(pr);
    return pr;
  });
}

// ── 변경 보기 ────────────────────────────────────────────────────
async function diff(id) {
  const pr = get(id);
  if (isOpen(pr) && fs.existsSync(pr.dir)) {
    pr.files = await diffAgainstBase(pr.project, pr.base, pr.dir);
  }
  const files = [];
  let total = 0;
  for (const f of pr.files) {
    const before = await deps.versions.readAt(pr.project, pr.base, f.path);
    const after = isOpen(pr) ? readOrNull(path.join(pr.dir, f.path)) : f.kind === 'D' ? null : await deps.versions.readAt(pr.project, pr.mergeSha, f.path);
    const item = { path: f.path, kind: f.kind, binary: !isText(before) || !isText(after), adds: 0, dels: 0, patch: '' };
    if (!item.binary) {
      const patch = Diff.createTwoFilesPatch(f.path, f.path, before ? before.toString('utf8') : '', after ? after.toString('utf8') : '', '', '', { context: 3 });
      for (const line of patch.split('\n').slice(2)) {
        if (line.startsWith('+') && !line.startsWith('+++')) item.adds++;
        else if (line.startsWith('-') && !line.startsWith('---')) item.dels++;
      }
      item.patch = patch.length > MAX_PATCH ? patch.slice(0, MAX_PATCH) + '\n… (너무 길어서 생략)' : patch;
      total += item.patch.length;
    }
    files.push(item);
  }
  return { pr: summary(pr), files, size: total };
}
// 리뷰어에게 줄 변경 내용 (길면 자름)
async function diffText(id, max = 40000) {
  const d = await diff(id);
  let out = '';
  for (const f of d.files) {
    const chunk = f.binary ? `# ${f.path} (바이너리 파일 ${f.kind === 'A' ? '추가' : f.kind === 'D' ? '삭제' : '변경'})\n` : f.patch.split('\n').slice(2).join('\n') + '\n';
    if (out.length + chunk.length > max) { out += `\n… 나머지 ${d.files.length - d.files.indexOf(f)}개 파일은 직접 열어서 확인\n`; break; }
    out += `### ${f.path}\n${chunk}`;
  }
  return { text: out, files: d.files.map((f) => f.path) };
}

// ── 🧪 자동 검사 ─────────────────────────────────────────────────
function runCmd(cmd, args, cwd, timeout = CHECK_TIMEOUT) {
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: deps.buildEnv ? deps.buildEnv({ ELECTRON_RUN_AS_NODE: '1', CI: '1', FORCE_COLOR: '0' }) : process.env, windowsHide: true });
    } catch (err) {
      return resolve({ code: -1, out: err.message });
    }
    const add = (b) => { out += b.toString(); if (out.length > 200000) out = out.slice(-100000); };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const timer = setTimeout(() => { try { child.kill(); } catch {} out += '\n⏱️ 시간 초과 (5분)'; }, timeout);
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: -1, out: out + err.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}
const tail = (s, n = 40) => String(s || '').replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').slice(-n).join('\n');

function runChecks(id) {
  return serial(id, async () => {
    const pr = get(id);
    if (!isOpen(pr)) throw new Error('이미 끝난 PR이에요');
    pr.files = await diffAgainstBase(pr.project, pr.base, pr.dir);
    pr.checks = { state: 'running', items: [], at: Date.now() };
    changed(pr);
    const items = [];
    const live = (item) => { items.push(item); pr.checks.items = [...items]; changed(pr); };

    // 1) 비밀값
    const secrets = [];
    const marks = [];
    for (const f of pr.files) {
      if (f.kind === 'D') continue;
      const buf = readOrNull(path.join(pr.dir, f.path));
      if (!buf || !isText(buf) || buf.length > 2 * 1024 * 1024) continue;
      const text = buf.toString('utf8');
      if (/^\.env(\.|$)/.test(path.basename(f.path)) && !/example|sample|template/i.test(f.path)) secrets.push(`${f.path}: .env 파일`);
      for (const r of deps.secretRules || []) {
        r.re.lastIndex = 0;
        if (r.re.test(text)) secrets.push(`${f.path}: ${r.title}`);
      }
      if (MARK_RE.test(text) && /^={7}$/m.test(text)) marks.push(f.path);
    }
    live({ id: 'secrets', name: '🛡️ 비밀값 검사', ok: !secrets.length, output: secrets.length ? secrets.join('\n') : '바뀐 파일에 API 키·토큰이 없어요' });
    if (deps.dataGuard) {
      let dh = [];
      try { dh = deps.dataGuard(pr.dir, pr.files.filter((f) => f.kind !== 'D').map((f) => f.path)); } catch {}
      live({ id: 'data', name: '🗄️ 사내 데이터 검사', ok: !dh.length, output: dh.length ? dh.map((h) => `${h.file}: ${h.why}`).join('\n') + '\n\n사내 데이터는 프로젝트에 넣지 말고 🗄️ 데이터 탭으로만 쓰세요 (🔒 비밀 자료로 만들기 참고).' : '바뀐 파일에 사내 데이터가 없어요' });
    }
    live({ id: 'conflicts', name: '⚠️ 충돌 표시', ok: !marks.length, output: marks.length ? `아직 정리 안 된 충돌 표시(<<<<<<<)가 있어요:\n${marks.join('\n')}` : '없음' });

    // 2) 테스트·빌드 (package.json 스크립트)
    const pkgPath = path.join(pr.dir, 'package.json');
    let pkg = null;
    try { pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')); } catch {}
    const npm = deps.npmRunner?.();
    if (pkg && npm) {
      const scripts = pkg.scripts || {};
      const depsChanged = pr.files.some((f) => /^(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(f.path));
      const nm = path.join(pr.dir, 'node_modules');
      let isLink = false;
      try { isLink = fs.lstatSync(nm).isSymbolicLink(); } catch {}
      const hasDeps = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }).length > 0;
      if (hasDeps && (depsChanged || !fs.existsSync(nm))) {
        // 패키지가 바뀌었으면 본 프로젝트 node_modules를 건드리지 않게 PR 폴더에 따로 설치
        if (isLink) fs.unlinkSync(nm);
        const r = await runCmd(npm.cmd, [...npm.args, 'install', '--no-audit', '--no-fund'], pr.dir);
        live({ id: 'install', name: '📦 패키지 설치', ok: r.code === 0, output: tail(r.out, 20) });
      }
      const wanted = [
        ['test', '🧪 테스트'],
        ['lint', '🧹 코드 규칙 (lint)'],
        ['typecheck', '🔤 타입 검사'],
        ['build', '🏗️ 빌드'],
      ];
      let ran = 0;
      for (const [name, label] of wanted) {
        const sc = scripts[name];
        if (!sc || (name === 'test' && /no test specified/.test(sc))) continue;
        ran++;
        const r = await runCmd(npm.cmd, [...npm.args, 'run', name], pr.dir);
        live({ id: name, name: label, ok: r.code === 0, output: tail(r.out) });
      }
      if (!ran) live({ id: 'none', name: '🧪 테스트', ok: null, output: 'package.json에 test·build 스크립트가 없어요. QA팀에게 "테스트 만들어줘"라고 하면 다음 PR부터 자동으로 돌아요.' });
    } else {
      live({ id: 'none', name: '🧪 테스트', ok: null, output: pkg ? '내장 npm을 찾지 못해서 건너뛰었어요' : '자동으로 돌릴 테스트가 없는 프로젝트예요 (package.json 없음)' });
    }
    pr.checks = { state: items.some((i) => i.ok === false) ? 'fail' : 'pass', items, at: Date.now() };
    log(pr, pr.checks.state === 'pass' ? '🧪 자동 검사 통과' : `🧪 자동 검사 실패: ${items.filter((i) => i.ok === false).map((i) => i.name).join(', ')}`);
    changed(pr);
    return summary(pr);
  });
}

function setReview(id, review) {
  const pr = get(id);
  pr.review = { ...review, at: Date.now() };
  if (review.state === 'pass' || review.state === 'changes') log(pr, review.state === 'pass' ? `🔁 ${review.reviewer} 리뷰: 통과` : `🔁 ${review.reviewer} 리뷰: 수정 필요`);
  changed(pr);
  return pr;
}

// ── 🔄 최신으로 맞추기 (본 프로젝트가 그 사이 바뀐 것을 PR에 가져오기) ──
function updateFromMain(id) {
  return serial(id, async () => {
    const pr = get(id);
    if (pr.status !== 'open') throw new Error(pr.status === 'working' ? '직원이 작업 중이에요. 끝난 뒤에 하세요' : '이미 끝난 PR이에요');
    const project = { name: pr.project, path: mainDir(pr.project) };
    await deps.versions.snapshot(project, `📸 PR #${pr.n} 최신으로 맞추기 전 자동 저장`).catch(() => null);
    const newBase = await deps.versions.head(pr.project);
    if (newBase === pr.base) return { ok: true, updated: 0, conflicts: [], message: '이미 최신이에요' };
    const mainChanges = await diffAgainstBase(pr.project, pr.base, project.path);
    const conflicts = [];
    let updated = 0;
    for (const c of mainChanges) {
      const base = await deps.versions.readAt(pr.project, pr.base, c.path);
      const theirs = readOrNull(path.join(project.path, c.path)); // 본 프로젝트 최신
      const ours = readOrNull(path.join(pr.dir, c.path)); // PR 작업
      const m = merge3(base, ours, theirs);
      if (m) {
        if (!same(m.buf, ours)) { writeOrDelete(pr.dir, c.path, m.buf); updated++; }
        continue;
      }
      conflicts.push(c.path);
      if (isText(ours) && isText(theirs)) {
        const mark = `<<<<<<< 이 PR (직원 작업)\n${ours ? ours.toString('utf8') : '(이 PR에서 지운 파일)\n'}=======\n${theirs ? theirs.toString('utf8') : '(본 프로젝트에서 지운 파일)\n'}>>>>>>> 본 프로젝트 (최신)\n`;
        writeOrDelete(pr.dir, c.path, Buffer.from(mark, 'utf8'));
      }
    }
    pr.base = newBase;
    pr.files = await diffAgainstBase(pr.project, pr.base, pr.dir);
    pr.conflicts = conflicts;
    pr.checks = { state: 'none', items: [] };
    log(pr, conflicts.length ? `🔄 최신으로 맞춤 · ⚠️ 충돌 ${conflicts.length}개 (직원에게 정리 맡기기)` : `🔄 최신으로 맞춤 · 파일 ${updated}개 반영`);
    changed(pr);
    return { ok: true, updated, conflicts };
  });
}

// ── ✅ 합치기 ────────────────────────────────────────────────────
function merge(id, { force = false } = {}) {
  return serial(id, async () => {
    const pr = get(id);
    if (pr.status === 'working') return { ok: false, code: 'WORKING', error: '직원이 아직 작업 중이에요' };
    if (pr.status !== 'open') return { ok: false, code: 'DONE', error: '이미 끝난 PR이에요' };
    pr.files = await diffAgainstBase(pr.project, pr.base, pr.dir);
    if (!pr.files.length) return { ok: false, code: 'EMPTY', error: '바뀐 파일이 없어요' };
    for (const f of pr.files) {
      const buf = f.kind === 'D' ? null : readOrNull(path.join(pr.dir, f.path));
      if (buf && isText(buf) && MARK_RE.test(buf.toString('utf8')) && /^={7}$/m.test(buf.toString('utf8'))) {
        return { ok: false, code: 'MARKERS', error: `충돌 표시(<<<<<<<)가 남아 있어요: ${f.path}` };
      }
    }
    if (!force) {
      if (pr.checks?.state === 'fail') return { ok: false, code: 'CHECKS', error: '🧪 자동 검사를 통과하지 못했어요' };
      if (pr.review?.state === 'changes') return { ok: false, code: 'REVIEW', error: '🔁 리뷰에서 "수정 필요"가 나왔어요' };
    }
    const project = { name: pr.project, path: mainDir(pr.project) };
    await deps.versions.snapshot(project, `📸 PR #${pr.n} 합치기 전 자동 저장`).catch(() => null);
    // 1) 전부 계산해 보고 → 2) 충돌이 하나도 없을 때만 쓴다 (반쯤 합쳐진 상태를 만들지 않음)
    const plan = [];
    const conflicts = [];
    for (const f of pr.files) {
      const base = await deps.versions.readAt(pr.project, pr.base, f.path);
      const theirs = f.kind === 'D' ? null : readOrNull(path.join(pr.dir, f.path)); // PR
      const ours = readOrNull(path.join(project.path, f.path)); // 본 프로젝트 지금
      const m = merge3(base, ours, theirs);
      if (!m) conflicts.push(f.path);
      else if (!same(m.buf, ours)) plan.push([f.path, m.buf]);
    }
    if (conflicts.length) {
      pr.conflicts = conflicts;
      changed(pr);
      return { ok: false, code: 'CONFLICT', conflicts, error: `PR을 만든 뒤 본 프로젝트에서도 같은 부분이 바뀌었어요 (${conflicts.length}개 파일). 🔄 최신으로 맞추기를 먼저 하세요` };
    }
    for (const [rel, buf] of plan) writeOrDelete(project.path, rel, buf);
    const snap = await deps.versions.snapshot(project, `🔀 PR #${pr.n} 합침: ${pr.title}`).catch(() => null);
    const depsChanged = pr.files.some((f) => f.path === 'package.json');
    pr.status = 'merged';
    pr.mergedAt = Date.now();
    pr.mergeSha = snap?.sha || (await deps.versions.head(pr.project));
    pr.forced = !!force && (pr.checks?.state === 'fail' || pr.review?.state === 'changes');
    pr.conflicts = [];
    log(pr, `✅ 합쳤어요 · 파일 ${plan.length}개${pr.forced ? ' (검사·리뷰 경고 무시)' : ''}`);
    removeDir(pr.dir);
    changed(pr);
    // 패키지가 바뀌었으면 본 프로젝트에도 설치 (node_modules가 있을 때만, 뒤에서)
    if (depsChanged && fs.existsSync(path.join(project.path, 'node_modules')) && deps.npmRunner?.()) {
      const npm = deps.npmRunner();
      runCmd(npm.cmd, [...npm.args, 'install', '--no-audit', '--no-fund'], project.path).then((r) => {
        log(pr, r.code === 0 ? '📦 본 프로젝트 패키지 설치 완료' : '⚠️ 본 프로젝트 패키지 설치 실패 — ▶ 미리보기에서 다시 설치하세요');
        changed(pr);
      });
    }
    return { ok: true, files: plan.length, sha: pr.mergeSha, taskId: pr.taskId, depsChanged };
  });
}

function close(id) {
  return serial(id, async () => {
    const pr = get(id);
    if (pr.status === 'working') throw new Error('직원이 작업 중이에요');
    if (!isOpen(pr)) return summary(pr);
    pr.status = 'closed';
    pr.closedAt = Date.now();
    log(pr, '🗑️ 합치지 않고 닫았어요 (본 프로젝트는 그대로)');
    removeDir(pr.dir);
    changed(pr);
    return summary(pr);
  });
}

function summary(pr) {
  const { log: l, ...rest } = pr;
  return { ...rest, log: l || [], branchName: `${pr.project}#PR${pr.n}` };
}

module.exports = {
  init, list: (p) => list(p).map(summary), get: (id) => summary(get(id)), active, start, setStatus, afterWork, diff, diffText,
  runChecks, setReview, updateFromMain, merge, close, eligible, branchProject, byBranchName, openCounts, isOpen,
  _merge3: merge3, _raw: get,
};
