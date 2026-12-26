// 🎮 Unity 연동: Unity Hub·에디터 찾기, 프로젝트 만들기/열기, 씬(.unity)·에셋 파일 읽기
// Unity 프로젝트는 기본으로 "텍스트(YAML)"로 저장되기 때문에, 파일을 읽어서
// "공에 Rigidbody를 붙였는지" 같은 단계를 자동으로 확인할 수 있다.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const isWin = process.platform === 'win32';
const PF = process.env.ProgramFiles || 'C:\\Program Files';

// ── Hub · 에디터 찾기 ───────────────────────────────────────────
function hubPath() {
  const list = isWin
    ? [path.join(PF, 'Unity Hub', 'Unity Hub.exe'), path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Unity Hub', 'Unity Hub.exe')]
    : ['/Applications/Unity Hub.app/Contents/MacOS/Unity Hub', path.join(os.homedir(), 'Applications', 'Unity Hub.AppImage'), '/opt/unityhub/unityhub'];
  return list.find((p) => p && fs.existsSync(p)) || null;
}

function editorRoots() {
  const roots = [isWin ? path.join(PF, 'Unity', 'Hub', 'Editor') : path.join(os.homedir(), 'Unity', 'Hub', 'Editor')];
  // Hub에서 설치 위치를 바꾼 경우
  try {
    const p = JSON.parse(fs.readFileSync(path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'UnityHub', 'secondaryInstallPath.json'), 'utf8'));
    if (typeof p === 'string' && p) roots.unshift(p);
  } catch {}
  if (process.env.MYCO_UNITY_EDITORS) roots.unshift(process.env.MYCO_UNITY_EDITORS); // 테스트용
  return [...new Set(roots)];
}

function editors() {
  const out = [];
  for (const root of editorRoots()) {
    let vers = [];
    try { vers = fs.readdirSync(root); } catch { continue; }
    for (const v of vers) {
      const exe = isWin ? path.join(root, v, 'Editor', 'Unity.exe') : path.join(root, v, 'Editor', 'Unity');
      if (fs.existsSync(exe)) out.push({ version: v, exe, major: parseInt(v, 10) || 0 });
    }
  }
  // Unity CLI(`unity install`)로 설치한 에디터도 포함
  try {
    for (const e of require('./unity-cli').getExtraEditors()) {
      if (!out.some((x) => x.exe === e.exe)) out.push({ version: e.version, exe: e.exe, major: parseInt(e.version, 10) || 0 });
    }
  } catch {}
  // 최신 버전 먼저 (6000.x = Unity 6)
  return out.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
}

function status() {
  const eds = editors();
  const cli = (() => { try { return require('./unity-cli').cached(); } catch { return null; } })();
  return { hub: hubPath(), cli: cli?.cli || null, loggedIn: !!cli?.loggedIn, editors: eds.map(({ version, major }) => ({ version, major, unity6: major >= 6000 })), ok: eds.length > 0 };
}

function installHub() {
  if (!isWin) return { opened: false, url: 'https://unity.com/download' };
  spawn('cmd.exe', ['/c', 'start', '"Unity Hub 설치"', 'cmd', '/k', 'winget install --id Unity.UnityHub -e --accept-package-agreements && echo. && echo 설치가 끝났어요. 이 창을 닫고 My AI Company로 돌아가세요.'], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
  return { opened: true };
}

function openHub() {
  const hub = hubPath();
  if (!hub) throw new Error('Unity Hub가 없어요. 먼저 설치해 주세요.');
  spawn(hub, [], { detached: true, stdio: 'ignore' }).unref();
  return true;
}

function pickEditor(projectDir) {
  const eds = editors();
  if (!eds.length) throw new Error('Unity 에디터가 없어요. Unity Hub → Installs → Install Editor에서 Unity 6 (LTS)를 설치해 주세요.');
  // 프로젝트가 만들어진 버전이 있으면 그 버전 우선
  try {
    const v = fs.readFileSync(path.join(projectDir, 'ProjectSettings', 'ProjectVersion.txt'), 'utf8').match(/m_EditorVersion:\s*(\S+)/)?.[1];
    const same = eds.find((e) => e.version === v);
    if (same) return same;
  } catch {}
  return eds[0];
}

// 새 프로젝트 만들기 (에디터가 열리면서 만들어진다. 처음엔 1~3분 걸림)
function createProject(projectDir) {
  if (fs.existsSync(path.join(projectDir, 'ProjectSettings'))) return openProject(projectDir);
  const ed = pickEditor(projectDir);
  fs.mkdirSync(path.dirname(projectDir), { recursive: true });
  if (fs.existsSync(projectDir) && fs.readdirSync(projectDir).length) throw new Error('폴더가 비어 있지 않아요. 새 이름을 써 주세요.');
  spawn(ed.exe, ['-createProject', projectDir], { detached: true, stdio: 'ignore' }).unref();
  return { editor: ed.version, creating: true };
}

function openProject(projectDir) {
  const ed = pickEditor(projectDir);
  spawn(ed.exe, ['-projectPath', projectDir], { detached: true, stdio: 'ignore' }).unref();
  return { editor: ed.version, creating: false };
}

function isUnityProject(dir) {
  return fs.existsSync(path.join(dir, 'ProjectSettings', 'ProjectVersion.txt')) || fs.existsSync(path.join(dir, 'Assets'));
}

// ── 파일 찾기 ──────────────────────────────────────────────────
function walk(dir, exts, out = [], depth = 0) {
  if (depth > 8) return out;
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!['Library', 'Temp', 'Logs', 'obj', 'Build', 'UserSettings'].includes(e.name)) walk(p, exts, out, depth + 1); }
    else if (exts.some((x) => e.name.toLowerCase().endsWith(x))) out.push(p);
  }
  return out;
}
const assets = (dir, exts) => walk(path.join(dir, 'Assets'), exts);
function guidOf(file) {
  try { return fs.readFileSync(file + '.meta', 'utf8').match(/guid:\s*([0-9a-f]{32})/)?.[1] || null; } catch { return null; }
}

// ── Unity YAML 읽기 ────────────────────────────────────────────
// 문서 하나 = "--- !u!<클래스번호> &<fileID>" 로 시작. 1=GameObject, 4=Transform, 54=Rigidbody, 64=MeshCollider,
// 65=BoxCollider, 135=SphereCollider, 136=CapsuleCollider, 114=MonoBehaviour(스크립트), 1001=PrefabInstance
const CLASS = { 4: 'Transform', 23: 'MeshRenderer', 33: 'MeshFilter', 54: 'Rigidbody', 64: 'MeshCollider', 65: 'BoxCollider', 135: 'SphereCollider', 136: 'CapsuleCollider', 114: 'MonoBehaviour', 50: 'Rigidbody2D', 58: 'CircleCollider2D', 61: 'BoxCollider2D', 108: 'Light', 20: 'Camera' };

function parseYaml(text) {
  const docs = new Map();
  const re = /^--- !u!(\d+) &(-?\d+)( stripped)?\s*$/gm;
  const heads = [...text.matchAll(re)];
  heads.forEach((m, i) => {
    const body = text.slice(m.index + m[0].length, i + 1 < heads.length ? heads[i + 1].index : text.length);
    docs.set(m[2], { cls: Number(m[1]), id: m[2], stripped: !!m[3], body });
  });
  return docs;
}
const field = (body, name) => body.match(new RegExp(`^\\s*${name}:\\s*(.*)$`, 'm'))?.[1]?.trim();
const vec = (s) => {
  const m = String(s || '').match(/x:\s*(-?[\d.e-]+),\s*y:\s*(-?[\d.e-]+),\s*z:\s*(-?[\d.e-]+)/);
  return m ? { x: +m[1], y: +m[2], z: +m[3] } : null;
};
const ref = (s) => {
  const m = String(s || '').match(/fileID:\s*(-?\d+)(?:,\s*guid:\s*([0-9a-f]{32}))?/);
  return m ? { fileID: m[1], guid: m[2] || null } : null;
};

// 씬/프리팹 파일 → 오브젝트 목록 [{ name, components: [{type, ...}] }]
function readObjects(file) {
  const docs = parseYaml(fs.readFileSync(file, 'utf8'));
  const objs = [];
  for (const d of docs.values()) {
    if (d.cls !== 1 || d.stripped) continue;
    const name = field(d.body, 'm_Name') || '';
    const compIds = [...d.body.matchAll(/component:\s*\{fileID:\s*(-?\d+)\}/g)].map((m) => m[1]);
    const components = compIds.map((cid) => {
      const c = docs.get(cid);
      if (!c) return null;
      const comp = { type: CLASS[c.cls] || `class${c.cls}`, cls: c.cls };
      if (c.cls === 4) comp.position = vec(field(c.body, 'm_LocalPosition'));
      if (c.cls === 4) comp.rotation = field(c.body, 'm_LocalRotation');
      if ([64, 65, 135, 136].includes(c.cls)) comp.material = ref(field(c.body, 'm_Material'));
      if (c.cls === 54) { comp.mass = parseFloat(field(c.body, 'm_Mass')); comp.useGravity = field(c.body, 'm_UseGravity') !== '0'; }
      if (c.cls === 114) comp.script = ref(field(c.body, 'm_Script'));
      return comp;
    }).filter(Boolean);
    objs.push({ name, components });
  }
  // 프리팹으로 바꾼 오브젝트 (씬에는 PrefabInstance로 남는다)
  for (const d of docs.values()) {
    if (d.cls !== 1001) continue;
    const src = ref(field(d.body, 'm_SourcePrefab'));
    const nameMod = d.body.match(/propertyPath:\s*m_Name\s*\n\s*value:\s*(.+)/);
    objs.push({ name: nameMod ? nameMod[1].trim() : '(프리팹)', prefab: src?.guid || null, components: [] });
  }
  return objs;
}

// 가장 최근에 저장한 씬
function latestScene(dir) {
  const scenes = assets(dir, ['.unity']).map((f) => ({ f, t: fs.statSync(f).mtimeMs })).sort((a, b) => b.t - a.t);
  return scenes[0]?.f || null;
}

function physicsMaterials(dir) {
  return assets(dir, ['.physicmaterial', '.physicsmaterial']).map((f) => {
    const t = fs.readFileSync(f, 'utf8');
    const num = (k) => parseFloat(t.match(new RegExp(`(?:m_)?${k}:\\s*(-?[\\d.]+)`, 'i'))?.[1]);
    return { file: f, name: path.basename(f).replace(/\.\w+$/, ''), guid: guidOf(f), bounciness: num('bounciness'), friction: num('dynamicFriction') };
  });
}

function gravity(dir) {
  try {
    return vec(fs.readFileSync(path.join(dir, 'ProjectSettings', 'DynamicsManager.asset'), 'utf8').match(/m_Gravity:\s*(\{[^}]*\})/)?.[1]);
  } catch {
    return null;
  }
}

function scripts(dir) {
  return assets(dir, ['.cs']).map((f) => ({ file: f, name: path.basename(f, '.cs'), guid: guidOf(f), text: fs.readFileSync(f, 'utf8') }));
}

function prefabs(dir) {
  return assets(dir, ['.prefab']).map((f) => ({ file: f, name: path.basename(f, '.prefab'), guid: guidOf(f), objects: readObjects(f) }));
}

// AI 튜터에게 줄 짧은 상태 요약
function summary(dir) {
  const scene = latestScene(dir);
  const lines = [];
  if (scene) {
    lines.push(`씬: ${path.relative(dir, scene)}`);
    for (const o of readObjects(scene).slice(0, 40)) lines.push(`- ${o.name}${o.prefab ? ' (프리팹)' : ''}: ${o.components.map((c) => c.type + (c.position ? `(y=${c.position.y})` : '')).join(', ')}`);
  } else lines.push('저장된 씬이 아직 없음');
  const pm = physicsMaterials(dir);
  if (pm.length) lines.push(`물리 재질: ${pm.map((m) => `${m.name}(튕김 ${m.bounciness})`).join(', ')}`);
  const sc = scripts(dir);
  if (sc.length) lines.push(`스크립트: ${sc.map((s) => s.name).join(', ')}`);
  const g = gravity(dir);
  if (g) lines.push(`중력: y=${g.y}`);
  return lines.join('\n');
}

module.exports = { pickEditor, status, installHub, openHub, createProject, openProject, isUnityProject, readObjects, latestScene, physicsMaterials, gravity, scripts, prefabs, summary, guidOf, _parseYaml: parseYaml };
