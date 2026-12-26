// 🎮 게임 스튜디오: 따라 하기 진행 상태 관리 + 프로젝트 파일이 바뀌면 자동 확인 + AI 튜터 질문
const fs = require('fs');
const path = require('path');
const u = require('./unity');
const { TUTORIALS } = require('./tutorials');

let FILE = null;
let PROJECTS = null;
let bus = null;
let company = null;
let state = { current: null, progress: {} };
let watcher = null;
let debounce = null;

function init({ companyDir, projectsDir, companyApi }) {
  FILE = path.join(companyDir, 'game.json');
  PROJECTS = projectsDir;
  company = companyApi;
  bus = companyApi.bus;
  try { state = { current: null, progress: {}, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch {}
  if (state.current) watch(state.current.tutorialId);
}
function save() {
  fs.writeFileSync(FILE, JSON.stringify(state, null, 2));
}

const tut = (id) => {
  const t = TUTORIALS.find((x) => x.id === id);
  if (!t) throw new Error('없는 튜토리얼이에요');
  return t;
};
function prog(id) {
  return (state.progress[id] ||= { projectName: tut(id).projectName, passed: {}, startedAt: Date.now() });
}
const projectDir = (id) => path.join(PROJECTS, prog(id).projectName);

// 공개용 단계 정보 (check 함수는 빼고)
function stepView(t, p, results = {}) {
  const firstOpen = t.steps.findIndex((s) => !p.passed[s.id]);
  return t.steps.map((s, i) => ({
    id: s.id, title: s.title, goal: s.goal, how: s.how, tip: s.tip || '', code: s.code || '', action: s.action || null, manual: !!s.manual,
    passed: !!p.passed[s.id], current: i === firstOpen, result: results[s.id] || null,
  }));
}

function list() {
  return TUTORIALS.map((t) => {
    const p = state.progress[t.id];
    const done = p ? t.steps.filter((s) => p.passed[s.id]).length : 0;
    return { id: t.id, title: t.title, desc: t.desc, engine: t.engine, total: t.steps.length, done, projectName: p?.projectName || t.projectName, started: !!p };
  });
}

// 모든 단계를 순서대로 확인. 한 번 통과한 단계는 그대로 둔다 (나중에 프리팹으로 바꿔도 앞 단계가 다시 실패하지 않게).
function check(id) {
  const t = tut(id);
  const p = prog(id);
  const dir = projectDir(id);
  const ctx = { u, dir, status: u.status(), isProject: u.isUnityProject(dir) };
  const results = {};
  const newly = [];
  for (const s of t.steps) {
    if (p.passed[s.id]) continue;
    if (s.manual) break;
    let r;
    try { r = s.check(ctx); } catch (err) { r = { ok: false, msg: '확인 중 오류: ' + err.message }; }
    results[s.id] = r;
    if (!r.ok) break; // 앞 단계가 안 됐으면 뒤는 확인 안 함
    p.passed[s.id] = Date.now();
    newly.push(s.id);
  }
  save();
  const view = { tutorial: { id: t.id, title: t.title, desc: t.desc, projectName: p.projectName, projectDir: dir }, steps: stepView(t, p, results), newly, unity: ctx.status, finished: t.steps.every((s) => p.passed[s.id]) };
  return view;
}

function start(id) {
  const p = prog(id);
  state.current = { tutorialId: id };
  save();
  watch(id);
  return check(id);
}

function markDone(id, stepId) {
  const t = tut(id);
  const s = t.steps.find((x) => x.id === stepId);
  if (!s?.manual) throw new Error('이 단계는 자동으로 확인해요');
  prog(id).passed[stepId] = Date.now();
  save();
  return check(id);
}

function reset(id) {
  delete state.progress[id];
  save();
  return start(id);
}

// Unity가 파일을 저장하면 자동으로 다시 확인 → 화면에 알림
function watch(id) {
  try { watcher?.close(); } catch {}
  watcher = null;
  const dir = projectDir(id);
  const root = fs.existsSync(dir) ? dir : PROJECTS;
  try {
    watcher = fs.watch(root, { recursive: true }, (ev, file) => {
      const f = String(file || '');
      if (/^(Library|Temp|Logs|obj|UserSettings)[\\/]/.test(f)) return;
      if (root === PROJECTS && !f.startsWith(prog(id).projectName)) return;
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        try {
          const v = check(id);
          bus.emit('game-progress', v);
          if (root === PROJECTS && fs.existsSync(dir)) watch(id); // 프로젝트 폴더가 생기면 그 안을 보기
        } catch {}
      }, 1500);
    });
  } catch {}
}
function stop() {
  try { watcher?.close(); } catch {}
}

function action(id, name) {
  const dir = projectDir(id);
  if (name === 'installHub') return u.installHub();
  if (name === 'openHub') return u.openHub();
  if (name === 'createProject') return u.createProject(dir);
  if (name === 'openProject') return u.openProject(dir);
  throw new Error('알 수 없는 동작');
}

// ❓ 튜터에게 묻기: 지금 단계 + 프로젝트 상태를 배경으로 붙여서 (기록에는 질문만 남는다)
async function ask(id, question, image) {
  const t = tut(id);
  const v = check(id);
  const cur = v.steps.find((s) => s.current) || v.steps[v.steps.length - 1];
  const agent = company.listAgents().find((a) => a.departmentId === 'game') || company.listAgents()[0];
  let summary = '';
  try { summary = u.isUnityProject(projectDir(id)) ? u.summary(projectDir(id)) : '(아직 Unity 프로젝트 없음)'; } catch {}
  const context =
    `[따라 하기: ${t.title}] 지금 단계: ${cur.title}\n목표: ${cur.goal}\n방법:\n${cur.how.map((h, i) => `${i + 1}. ${h}`).join('\n')}` +
    (cur.result && !cur.result.ok ? `\n자동 확인 결과: ❌ ${cur.result.msg}` : '') +
    `\nUnity 에디터: ${v.unity.editors[0]?.version || '없음'}\n[프로젝트 상태 (파일에서 읽음)]\n${summary}` +
    (image ? '\n[첨부] CEO의 지금 화면 사진. 사진 속 위치를 짚어서 다음에 누를 곳을 알려 준다.' : '') +
    '\n답은 번호 붙인 짧은 조작 순서로. 창 이름(Hierarchy/Inspector/Project/Scene)과 메뉴 경로를 정확히.';
  const entry = await company.chat(agent.id, question, { context, image });
  return { agentId: agent.id, agentName: agent.name, entry };
}

module.exports = { init, list, start, check, markDone, reset, action, ask, stop };
