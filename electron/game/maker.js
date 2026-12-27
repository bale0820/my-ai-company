// 🪄 프롬프트로 게임 만들기: 아이디어·자료 → 기획서 → AI가 Unity 코드 작성 → 프로그램이 Unity를 뒤에서 돌려 씬 조립·빌드
// → 오류가 나면 오류를 직원에게 돌려줘서 고치게 하고(최대 3번) → 실행 파일(.exe)까지 만든다.
// AI는 Unity 화면을 누를 수 없으니, "씬을 만들어 주는 에디터 스크립트(MycoSceneBuilder)"를 쓰게 하고 그걸 실행한다.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const u = require('./unity');

let FILE = null;
let PROJECTS = null;
let company = null;
let jobs = [];
let appCheck = null; // 🖥️ 창 캡처 (main.js가 넣어 줌)
let SHOTS = null;
const running = new Map(); // jobId -> { child }

const isWin = process.platform === 'win32';
const MAX_FIX = 3;

const GENRES = {
  physics: '물리 시뮬레이션 (Rigidbody·Collider·힘·중력을 실험하는 샌드박스)',
  tycoon: '경영 시뮬레이션 (돈·손님·업그레이드·시간 흐름, 버튼과 숫자 패널 중심)',
  ecosystem: '생태계·인공생명 시뮬레이션 (개체가 움직이고 먹고 번식하고 죽는 규칙, 개체 수 그래프)',
  city: '도시·공장 시뮬레이션 (건물 배치, 자원 생산·소비, 효율)',
  free: '자유 (설명대로)',
};

// 직원에게 주는 Unity 작업 규칙 (프로그램이 뒤에서 자동으로 조립·빌드할 수 있게)
const UNITY_RULES = `[Unity 자동 제작 규칙 — 반드시 지킨다]
1. 모든 파일은 Assets/Myco/ 아래에 만든다. 런타임 스크립트는 Assets/Myco/Scripts/, 에디터 스크립트는 Assets/Myco/Editor/.
2. 씬은 손으로 만들 수 없다. 대신 Assets/Myco/Editor/MycoSceneBuilder.cs 에 다음을 만든다:
   - public static class MycoSceneBuilder { public static void Build() { ... } } (네임스페이스 없이)
   - [MenuItem("My AI Company/씬 다시 만들기")] 도 Build를 부르게 한다.
   - Build(): EditorSceneManager.NewScene(NewSceneSetup.DefaultGameObjects) → 오브젝트·컴포넌트·재질·프리팹 생성(생성물은 Assets/Myco/Generated/) →
     EditorSceneManager.SaveScene(scene, "Assets/Myco/Main.unity") → EditorBuildSettings.scenes = new[] { new EditorBuildSettingsScene("Assets/Myco/Main.unity", true) } →
     AssetDatabase.SaveAssets() → 마지막에 Debug.Log("[MYCO] SCENE_BUILT").
   - 폴더가 없으면 AssetDatabase.CreateFolder로 먼저 만든다. 다시 실행해도 문제없게(이미 있으면 덮어쓰기).
3. 추가 패키지(TextMeshPro, Input System, Cinemachine 등)는 쓰지 않는다. 기본 도형(GameObject.CreatePrimitive), 기본 셰이더, 물리, 코드만.
   UI는 OnGUI(IMGUI)로 만든다 (버튼·슬라이더·숫자 표시). 키보드 입력이 꼭 필요하면 OnGUI의 Event.current로 처리한다.
4. 시뮬레이션은 화면에 상태(시간, 개체 수, 돈 등)를 OnGUI 패널로 보여 주고, 속도 조절(일시정지/1x/2x/4x)과 초기화 버튼을 넣는다.
5. 성능: 개체는 최대 수를 정하고(예: 300), 물리 코드는 FixedUpdate에. 카메라가 전체가 보이게 배치한다.
6. 각 스크립트 맨 위에 한국어 주석으로 역할을 2~3줄 설명한다 (CEO가 공부할 수 있게).
7. Assets/Myco/Editor/MycoBuild.cs 와 Assets/Myco/Scripts/MycoConfig.cs 는 프로그램이 관리하는 파일이니 고치지 않는다.
9. 🎛️ 조정 값: 속도·개수·확률·시간·크기·색처럼 CEO가 나중에 직접 바꾸고 싶을 값은 코드에 박지 말고
   MycoConfig.Float("key", 기본값) / MycoConfig.Int / MycoConfig.Bool / MycoConfig.HexColor("key", 기본색) 으로 읽는다.
   매 프레임 또는 MycoConfig.Changed 이벤트에서 다시 읽으면 게임 실행 중에도 바로 반영된다.
   그리고 Assets/StreamingAssets/myco-config.json 을 아래 형식으로 만든다 (8~20개, label은 한국어):
   {"items":[{"key":"rabbitSpeed","label":"토끼 속도","group":"토끼","type":"number","value":2.5,"min":0.5,"max":10,"step":0.1,"desc":"초당 이동 거리"},
             {"key":"showGraph","label":"그래프 보이기","group":"화면","type":"bool","value":1},
             {"key":"grassColor","label":"풀 색","group":"화면","type":"color","text":"#4CAF50"}]}
8. 다 만들면 만든 파일 목록과 게임 조작법을 짧게 정리해서 답한다.`;

// 🎛️ 조정 값 읽기 (프로그램이 관리): StreamingAssets/myco-config.json → 게임 실행 중에 파일이 바뀌면 1초 안에 반영
const CONFIG_SCRIPT = `// ⚙️ My AI Company가 관리하는 파일 (고치지 마세요): 🎛️ 조정 값 읽기
// 값은 Assets/StreamingAssets/myco-config.json 에 있고, 게임 실행 중에 파일이 바뀌면 1초 안에 다시 읽어요.
using System;
using System.Collections.Generic;
using System.IO;
using UnityEngine;

public static class MycoConfig
{
    [Serializable] public class Item { public string key; public string label; public string group; public string type; public float value; public string text; public float min; public float max; public float step; public string desc; }
    [Serializable] class FileData { public Item[] items; }

    static Dictionary<string, Item> map;
    static DateTime stamp;
    static float nextCheck;
    public static event Action Changed;   // 값이 바뀌면 불림

    static string FilePath => Path.Combine(Application.streamingAssetsPath, "myco-config.json");

    static void Load()
    {
        map = new Dictionary<string, Item>();
        try
        {
            if (!File.Exists(FilePath)) return;
            stamp = File.GetLastWriteTimeUtc(FilePath);
            var data = JsonUtility.FromJson<FileData>(File.ReadAllText(FilePath));
            if (data != null && data.items != null)
                foreach (var it in data.items) if (!string.IsNullOrEmpty(it.key)) map[it.key] = it;
        }
        catch (Exception e) { Debug.LogWarning("[MYCO] config: " + e.Message); }
    }

    static void Ensure()
    {
        if (map != null) return;
        Load();
        Watcher.Create();
    }

    internal static void Poll()
    {
        if (Time.unscaledTime < nextCheck) return;
        nextCheck = Time.unscaledTime + 1f;
        try
        {
            if (File.Exists(FilePath) && File.GetLastWriteTimeUtc(FilePath) != stamp)
            {
                Load();
                Debug.Log("[MYCO] config reloaded");
                if (Changed != null) Changed();
            }
        }
        catch { }
    }

    public static float Float(string key, float def) { Ensure(); Item it; return map.TryGetValue(key, out it) ? it.value : def; }
    public static int Int(string key, int def) { return Mathf.RoundToInt(Float(key, def)); }
    public static bool Bool(string key, bool def) { return Float(key, def ? 1f : 0f) >= 0.5f; }
    public static string Text(string key, string def) { Ensure(); Item it; return map.TryGetValue(key, out it) && !string.IsNullOrEmpty(it.text) ? it.text : def; }
    public static Color HexColor(string key, Color def) { Color c; var t = Text(key, null); return t != null && ColorUtility.TryParseHtmlString(t, out c) ? c : def; }

    class Watcher : MonoBehaviour
    {
        public static void Create()
        {
            if (!Application.isPlaying) return;
            var go = new GameObject("[MycoConfig]");
            go.hideFlags = HideFlags.HideAndDontSave;
            UnityEngine.Object.DontDestroyOnLoad(go);
            go.AddComponent<Watcher>();
        }
        void Update() { Poll(); }
    }
}
`;

const BUILD_SCRIPT = `// ⚙️ My AI Company가 관리하는 파일 (고치지 마세요): 실행 파일(.exe) 빌드
using System.Linq;
using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEngine;

public static class MycoBuild
{
    public static void BuildWindows()
    {
        var scenes = EditorBuildSettings.scenes.Where(s => s.enabled).Select(s => s.path).ToArray();
        if (scenes.Length == 0) scenes = new[] { "Assets/Myco/Main.unity" };
        var report = BuildPipeline.BuildPlayer(scenes, "Builds/Win/Game.exe", BuildTarget.StandaloneWindows64, BuildOptions.None);
        Debug.Log("[MYCO] BUILD_RESULT " + report.summary.result);
        if (report.summary.result != BuildResult.Succeeded) EditorApplication.Exit(1);
    }
}
`;

function init({ companyDir, projectsDir, companyApi, appCheck: ac }) {
  FILE = path.join(companyDir, 'game-maker.json');
  appCheck = ac || null;
  SHOTS = path.join(companyDir, 'maker-shots');
  fs.mkdirSync(SHOTS, { recursive: true });
  PROJECTS = projectsDir;
  company = companyApi;
  try { jobs = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { jobs = []; }
  for (const j of jobs) if (['planning', 'building', 'interviewing', 'playtesting'].includes(j.status)) { j.status = j.design ? 'planned' : 'draft'; log(j, '⚠️ 프로그램이 꺼져서 중단됐어요. 다시 시작해 주세요.'); }
  save();
}
function save() {
  fs.writeFileSync(FILE, JSON.stringify(jobs, null, 2));
  company?.bus.emit('maker-changed');
}
function log(job, text) {
  job.log = [...(job.log || []), { t: Date.now(), text }].slice(-200);
  save();
}
const find = (id) => {
  const j = jobs.find((x) => x.id === id);
  if (!j) throw new Error('없는 제작 작업이에요');
  return j;
};
const projectDir = (name) => path.join(PROJECTS, name);
function safeName(name) {
  const n = String(name || '').trim().replace(/[\\/:*?"<>|]/g, '').slice(0, 40);
  if (!n) throw new Error('게임 이름을 적어 주세요');
  return n;
}

// ── 1. 기획서 ─────────────────────────────────────────────────
function create(spec) {
  const name = safeName(spec.name);
  const agents = company.listAgents();
  const builders = (spec.compare ? spec.builders : [spec.builders?.[0]]).filter(Boolean);
  if (!builders.length) throw new Error('만들 직원을 골라 주세요');
  for (const b of builders) {
    const a = agents.find((x) => x.id === b);
    if (!a) throw new Error('없는 직원이에요');
    if (String(a.model).startsWith('local:')) throw new Error('🏠 사내 AI 직원은 파일 작업을 못 해요. Claude나 GPT 직원을 고르세요.');
  }
  if (!String(spec.idea || '').trim()) throw new Error('어떤 게임인지 적어 주세요');
  if (new Set(builders).size !== builders.length) throw new Error('비교할 두 직원을 서로 다르게 골라 주세요');
  // 비교 모드 프로젝트 이름: 게임-Claude / 게임-GPT (같은 회사 모델끼리면 직원 이름으로)
  let tags = builders.map(agentTag);
  if (new Set(tags).size !== tags.length) tags = builders.map((b) => agents.find((x) => x.id === b).name);
  const job = {
    id: crypto.randomBytes(5).toString('hex'),
    name, idea: String(spec.idea).trim().slice(0, 4000), genre: GENRES[spec.genre] ? spec.genre : 'free', dim: spec.dim === '2d' ? '2d' : '3d',
    materials: String(spec.materials || '').slice(0, 30000),
    planner: builders[0], builders,
    status: 'draft', design: '', builds: builders.map((b, i) => ({ agentId: b, projectName: builders.length > 1 ? `${name}-${tags[i]}` : name, status: 'waiting', fixes: 0, exe: null, error: '' })),
    createdAt: Date.now(), log: [],
  };
  jobs.unshift(job);
  save();
  return job;
}
function agentTag(id) {
  const a = company.listAgents().find((x) => x.id === id);
  return a?.provider === 'openai' ? 'GPT' : a?.provider === 'claude' ? 'Claude' : a?.name || id;
}

// 📋 인터뷰: 기획서를 쓰기 전에 AI가 먼저 빠진 정보를 질문한다 (목표 → 조사 → 인터뷰 → 예시 순서로 계획하기)
async function interview(id, image) {
  const job = find(id);
  job.status = 'interviewing';
  log(job, '❓ 기획 전에 물어볼 것 정리 중...');
  const agent = company.listAgents().find((a) => a.id === job.planner);
  const context =
    `[🪄 게임 기획 전 인터뷰] 이름: ${job.name} / 장르: ${GENRES[job.genre]} / ${job.dim.toUpperCase()}\n` +
    (job.materials ? `[참고 자료]\n${job.materials.slice(0, 6000)}\n` : '') +
    '기획서를 쓰기 전에 CEO에게 꼭 물어봐야 할 것만 3~5개 고른다 (목표·승리/종료 조건, 핵심 수치, 화면 느낌, 조작, 난이도 중 빠진 것). ' +
    '이미 아이디어·자료에 답이 있는 건 묻지 않는다. 각 질문에 CEO가 그냥 받아들여도 되는 추천 답을 붙인다.\n' +
    '출력은 JSON 배열만: [{"q":"질문","suggest":"추천 답"}]';
  try {
    const e = await company.chat(agent.id, `🪄 "${job.name}" 기획 전에 물어볼 것을 정리해 줘.\n${job.idea}`, { context, image, forceOriginal: true });
    const m = String(e.content).match(/\[[\s\S]*\]/);
    let qs = [];
    try { qs = JSON.parse(m ? m[0] : '[]'); } catch {}
    job.questions = (Array.isArray(qs) ? qs : []).filter((x) => x && x.q).slice(0, 5).map((x) => ({ q: String(x.q).slice(0, 200), suggest: String(x.suggest || '').slice(0, 300) }));
    job.status = job.questions.length ? 'interview' : 'draft';
    log(job, job.questions.length ? `❓ 질문 ${job.questions.length}개 — 답하거나 추천 답 그대로 [답하고 기획서 쓰기]` : '물어볼 게 없어서 바로 기획서를 써요.');
    if (!job.questions.length) return plan(id, image);
  } catch (err) {
    job.status = 'draft';
    log(job, '⚠️ 질문 정리 실패: ' + err.message + ' → 바로 기획서를 써요');
    return plan(id, image);
  }
  return job;
}

async function answer(id, answers, image) {
  const job = find(id);
  const qa = (job.questions || []).map((q, i) => `Q. ${q.q}\nA. ${String(answers?.[i] ?? '').trim() || q.suggest}`).join('\n');
  if (qa) job.materials = (job.materials ? job.materials + '\n\n' : '') + `[CEO 인터뷰 답]\n${qa}`;
  job.questions = [];
  save();
  return plan(id, image);
}

async function plan(id, image) {
  const job = find(id);
  job.status = 'planning';
  log(job, '📝 기획서 쓰는 중...');
  const agent = company.listAgents().find((a) => a.id === job.planner);
  const context =
    `[🪄 게임 기획 요청] 이름: ${job.name} / 장르: ${GENRES[job.genre]} / ${job.dim === '2d' ? '2D (위에서 보거나 옆에서 보는 화면)' : '3D'}\n` +
    (job.materials ? `[CEO가 준 참고 자료]\n${job.materials}\n` : '') +
    (image ? '[첨부] CEO가 준 참고 그림. 분위기·배치를 참고한다.\n' : '') +
    '이걸 Unity로 바로 만들 수 있게 짧은 기획서를 쓴다. 형식(마크다운):\n' +
    '## 한 줄 소개\n## 핵심 규칙 (시뮬레이션 공식·수치 포함)\n## 화면 구성 (오브젝트·카메라·OnGUI 패널)\n## 조작\n## 만들 스크립트 (파일명: 역할)\n## 완성 기준 (체크리스트 5개)\n' +
    '추가 패키지 없이 기본 도형·물리·OnGUI만 쓴다. 40줄 이내.';
  try {
    const e = await company.chat(agent.id, `🪄 "${job.name}" 게임 기획서를 써 줘.\n${job.idea}`, { context, image, forceOriginal: true });
    if (/^⚠️/.test(e.content)) throw new Error(e.content.replace(/^⚠️\s*/, ''));
    job.design = e.content;
    job.status = 'planned';
    log(job, `📝 ${agent.name}이(가) 기획서를 썼어요. 확인하고 고친 뒤 [만들기 시작]을 누르세요.`);
  } catch (err) {
    job.status = 'draft';
    log(job, '⚠️ 기획 실패: ' + err.message);
    throw err;
  }
  return job;
}

function updateDesign(id, design) {
  const job = find(id);
  if (job.status === 'building') throw new Error('만드는 중에는 고칠 수 없어요');
  job.design = String(design || '').slice(0, 20000);
  save();
  return job;
}

// ── 2. Unity 뒤에서 돌리기 ─────────────────────────────────────
function editorFor(dir) {
  const st = u.status();
  if (!st.editors.length) throw new Error('Unity 에디터가 없어요. 🎮 게임 탭의 따라 하기 1~2단계(Hub·에디터 설치)를 먼저 해 주세요.');
  return st.editors[0];
}

function runUnity(jobId, dir, args, label, timeoutMin = 15) {
  const ed = u.pickEditor(dir);
  const logFile = path.join(PROJECTS, `.myco-unity-${crypto.randomBytes(4).toString('hex')}.log`);
  return new Promise((resolve) => {
    const child = spawn(ed.exe, ['-batchmode', '-nographics', '-quit', ...args, '-logFile', logFile], { windowsHide: true, stdio: 'ignore' });
    running.set(jobId, { child });
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMin * 60000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      running.delete(jobId);
      let text = '';
      try { text = fs.readFileSync(logFile, 'utf8'); } catch {}
      fs.rmSync(logFile, { force: true });
      resolve({ code, text, errors: parseErrors(text), label });
    });
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: -1, text: err.message, errors: [err.message], label }); });
  });
}

// Unity 로그에서 오류만 골라내기
function parseErrors(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (/error CS\d+/.test(line) || /^\s*[\w.]*Exception:/.test(line) || /executeMethod.*(not found|could not be found)/i.test(line) || /Scripts have compiler errors/.test(line) || /^Error building Player/.test(line) || /BuildFailedException|Build completed with a result of 'Failed'/.test(line)) {
      const l = line.replace(PROJECTS, '').trim();
      if (!out.includes(l)) out.push(l);
    }
  }
  return out.slice(0, 30);
}
const editorOpen = (dir) => fs.existsSync(path.join(dir, 'Temp', 'UnityLockfile'));


// 씬 조립 (컴파일 오류는 직원이 고치게 최대 3번) + Windows 실행 파일 빌드
async function assembleAndBuild(job, b, agent, dir, step) {
  for (let attempt = 0; ; attempt++) {
    if (editorOpen(dir)) throw Object.assign(new Error('Unity에서 이 프로젝트가 열려 있어서 뒤에서 조립할 수 없어요. Unity를 닫고 [다시 조립]을 누르거나, Unity 메뉴 My AI Company → 씬 다시 만들기를 누르세요.'), { open: true });
    step('assembling', `🧱 씬 조립 중${attempt ? ` (수정 후 ${attempt}번째 재시도)` : ''}...`);
    const r = await runUnity(job.id, dir, ['-projectPath', dir, '-executeMethod', 'MycoSceneBuilder.Build'], 'scene', 15);
    const ok = /\[MYCO\] SCENE_BUILT/.test(r.text) && fs.existsSync(path.join(dir, 'Assets', 'Myco', 'Main.unity'));
    if (ok && !r.errors.some((e) => /error CS/.test(e))) break;
    const errs = r.errors.length ? r.errors : [`씬 조립 표시([MYCO] SCENE_BUILT)가 없어요 (종료 코드 ${r.code})`];
    if (b.fixes >= MAX_FIX) throw new Error('오류를 3번 고쳐도 해결이 안 됐어요:\n' + errs.slice(0, 5).join('\n'));
    b.fixes++;
    step('fixing', `🛠️ 오류 ${errs.length}개 → ${agent.name}에게 수정 요청 (${b.fixes}/${MAX_FIX})`);
    await company.work(agent.id, b.projectName, `Unity가 씬 조립(MycoSceneBuilder.Build) 중에 아래 오류를 냈어. 원인을 고쳐 줘. 규칙은 그대로.\n\n${errs.join('\n')}`, { autoApprove: true, extraSystem: UNITY_RULES });
  }
  if (isWin || process.env.MYCO_FAKE_BUILD) {
    step('building', '📦 실행 파일(.exe) 빌드 중 (2~5분)...');
    const r = await runUnity(job.id, dir, ['-projectPath', dir, '-buildTarget', 'Win64', '-executeMethod', 'MycoBuild.BuildWindows'], 'player', 20);
    const exe = path.join(dir, 'Builds', 'Win', 'Game.exe');
    if (!fs.existsSync(exe)) throw new Error('실행 파일 빌드 실패: ' + (r.errors[0] || `종료 코드 ${r.code}`) + ' (Unity Hub에서 Windows Build Support 모듈이 설치돼 있는지 확인)');
    b.exe = exe;
  }
}

// 🎮 자동 플레이 테스트: 만든 .exe를 창 모드로 켜서 → 창 캡처 → Unity 로그의 예외 확인 → 끄기
const shotFile = (job, b) => path.join(SHOTS, `${job.id}-${b.projectName.replace(/[^\p{L}\p{N}_-]/gu, '_')}.jpg`);
async function runPlaytest(job, b, step) {
  if (!appCheck || !b.exe || !fs.existsSync(b.exe)) return null;
  step('playtesting', '🎮 자동 플레이 테스트 (게임을 켜서 화면 캡처 + 오류 확인, 약 30초)...');
  const logFile = path.join(require('os').tmpdir(), `myco-play-${crypto.randomBytes(4).toString('hex')}.log`);
  const r = await appCheck.launchAndInspect({ cmd: b.exe, args: ['-logFile', logFile, '-screen-fullscreen', '0', '-screen-width', '1280', '-screen-height', '720'], cwd: path.dirname(b.exe), waitMs: 45000, settleMs: 6000, logFile, label: b.projectName });
  if (r.screenshot) fs.writeFileSync(shotFile(job, b), Buffer.from(r.screenshot.base64, 'base64'));
  b.playtest = { at: Date.now(), windowFound: r.windowFound, title: r.title, errors: r.errors.slice(0, 15), exited: r.exited, exitCode: r.exitCode, hasShot: !!r.screenshot, logTail: r.logTail.slice(-10) };
  log(job, `[${b.projectName}] 🎮 플레이 테스트: ${r.windowFound ? '창 확인' : r.exited ? '창 뜨기 전 꺼짐' : '창 못 찾음'} · 오류 ${r.errors.length}개`);
  return r;
}

async function buildOne(job, b) {
  const agent = company.listAgents().find((a) => a.id === b.agentId);
  const dir = projectDir(b.projectName);
  const step = (s, text) => { b.status = s; if (text) log(job, `[${b.projectName}] ${text}`); else save(); };
  try {
    // 1) Unity 프로젝트
    if (!u.isUnityProject(dir) || !fs.existsSync(path.join(dir, 'ProjectSettings'))) {
      step('creating', '🆕 Unity 프로젝트 만드는 중 (처음엔 2~5분)...');
      if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error('프로젝트 폴더가 이미 있고 비어 있지 않아요');
      const r = await runUnity(job.id, dir, ['-createProject', dir], 'create', 15);
      if (!fs.existsSync(path.join(dir, 'ProjectSettings'))) throw new Error('Unity 프로젝트를 만들지 못했어요. Unity Hub에서 로그인·라이선스(Personal)를 확인하세요.' + (r.errors[0] ? ' / ' + r.errors[0] : ''));
    }
    fs.mkdirSync(path.join(dir, 'Assets', 'Myco', 'Editor'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Assets', 'Myco', 'Editor', 'MycoBuild.cs'), BUILD_SCRIPT);
    fs.mkdirSync(path.join(dir, 'Assets', 'Myco', 'Scripts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Assets', 'Myco', 'Scripts', 'MycoConfig.cs'), CONFIG_SCRIPT);

    // 2) 직원이 코드 작성
    step('coding', `✍️ ${agent.name}이(가) 코드 쓰는 중... (파일 쓰기는 자동 승인, 명령 실행은 결재)`);
    const prompt = `🪄 아래 기획서대로 Unity 게임 "${job.name}"을 만들어 줘. 규칙을 꼭 지켜.\n\n${job.design}`;
    const w = await company.work(agent.id, b.projectName, prompt, { autoApprove: true, extraSystem: UNITY_RULES });
    if (w && w.ok === false) throw new Error('코드 작성 실패: ' + String(w.entry?.content || '').replace(/^⚠️\s*/, '').slice(0, 200));

    // 3) 씬 조립(오류는 직원이 고침) → 4) .exe 빌드 → 5) 자동 플레이 테스트(창 캡처 + 실행 중 오류) → 오류면 고치고 다시
    const step2 = (st, text) => step(st, text);
    await assembleAndBuild(job, b, agent, dir, step2);
    for (;;) {
      const r = await runPlaytest(job, b, step2);
      if (!r) break; // 테스트할 수 없음 (Windows 아님 등)
      const bad = r.errors.length || (r.exited && !r.windowFound);
      if (!bad) break;
      if (b.fixes >= MAX_FIX) { log(job, `[${b.projectName}] ⚠️ 플레이 테스트 오류가 남아 있어요. 🎮 실행해서 확인하거나 ✏️ 고쳐 줘로 이어서 하세요.`); break; }
      b.fixes++;
      step('fixing', `🛠️ 플레이 중 오류 ${r.errors.length || 1}개 → ${agent.name}에게 수정 요청 (${b.fixes}/${MAX_FIX})`);
      await company.work(agent.id, b.projectName, `만든 게임(.exe)을 자동으로 실행해 봤더니 ${r.exited && !r.windowFound ? '창이 뜨기 전에 꺼졌어' : '실행 중에 오류가 났어'}. 원인을 고쳐 줘. MycoSceneBuilder도 맞게 고쳐. 규칙은 그대로.\n\n[오류]\n${r.errors.join('\n') || '(오류 줄 없음)'}\n\n[마지막 로그]\n${r.logTail.slice(-15).join('\n')}`, { autoApprove: true, extraSystem: UNITY_RULES });
      await assembleAndBuild(job, b, agent, dir, step2);
    }
    step('done', `✅ 완성! ${b.exe ? '🎮 실행을 누르면 게임이 떠요.' : 'Unity로 열어서 ▶를 눌러 보세요.'}`);
  } catch (err) {
    b.error = err.message;
    step(err.open ? 'needs-close' : 'failed', '⚠️ ' + err.message);
  }
}

async function build(id) {
  const job = find(id);
  if (!job.design) throw new Error('기획서가 없어요');
  if (job.status === 'building') throw new Error('이미 만드는 중이에요');
  editorFor(PROJECTS);
  job.status = 'building';
  log(job, `🛠️ 제작 시작 (${job.builds.map((b) => b.projectName).join(', ')})`);
  for (const b of job.builds) { b.status = 'waiting'; b.error = ''; b.fixes = 0; }
  // 비교 모드도 한 개씩 (Unity를 동시에 여러 개 돌리면 PC가 버거움)
  (async () => {
    for (const b of job.builds) await buildOne(job, b);
    job.status = job.builds.every((b) => b.status === 'done') ? 'done' : 'partial';
    log(job, job.status === 'done' ? '🎉 모두 완성!' : '일부만 완성됐어요. 실패한 쪽은 [다시 조립]이나 ✏️ 고쳐 줘로 이어서 할 수 있어요.');
    company.bus.emit('loop-report', { name: `🪄 ${job.name}`, ok: job.status === 'done', summary: job.builds.map((b) => `${b.projectName}: ${b.status}`).join(', ') });
  })();
  return job;
}

// 기존 코드 그대로 조립·빌드만 다시 (Unity를 닫은 뒤 등)
async function rebuild(id, projectName) {
  const job = find(id);
  const b = job.builds.find((x) => x.projectName === projectName) || job.builds[0];
  job.status = 'building';
  save();
  (async () => {
    const dir = projectDir(b.projectName);
    const agent = company.listAgents().find((a) => a.id === b.agentId);
    const step = (st, text) => { b.status = st; if (text) log(job, `[${b.projectName}] ${text}`); else save(); };
    try {
      log(job, `[${b.projectName}] 🧱 다시 조립·빌드`);
      b.fixes = 0;
      await assembleAndBuild(job, b, agent, dir, step);
      await runPlaytest(job, b, step);
      b.status = 'done';
      b.error = '';
      log(job, `[${b.projectName}] ✅ 완료`);
    } catch (err) {
      b.status = err.open ? 'needs-close' : 'failed';
      b.error = err.message;
      log(job, `[${b.projectName}] ⚠️ ${err.message}`);
    }
    job.status = job.builds.every((x) => x.status === 'done') ? 'done' : 'partial';
    save();
  })();
  return job;
}

// ✏️ 고쳐 줘: 말로 수정 요청 → 코드 수정 → 다시 조립·빌드
async function revise(id, projectName, request) {
  const job = find(id);
  const b = job.builds.find((x) => x.projectName === projectName) || job.builds[0];
  if (!String(request || '').trim()) throw new Error('무엇을 고칠지 적어 주세요');
  job.status = 'building';
  log(job, `[${b.projectName}] ✏️ 수정 요청: ${String(request).slice(0, 80)}`);
  (async () => {
    await company.work(b.agentId, b.projectName, `🪄 게임 "${job.name}" 수정 요청: ${request}\n기획서는 아래와 같고, 규칙은 그대로. MycoSceneBuilder도 같이 맞춰 줘.\n\n${job.design}`, { autoApprove: true, extraSystem: UNITY_RULES });
    await buildOne(job, b);
    job.status = job.builds.every((x) => x.status === 'done') ? 'done' : 'partial';
    save();
  })();
  return job;
}


// 🎮 플레이 테스트만 다시
async function playtest(id, projectName) {
  const job = find(id);
  const b = job.builds.find((x) => x.projectName === projectName) || job.builds[0];
  if (!appCheck) throw new Error('이 환경에서는 플레이 테스트를 할 수 없어요');
  const prev = b.status;
  const r = await runPlaytest(job, b, (st) => { b.status = st; save(); });
  b.status = prev === 'playtesting' ? 'done' : prev;
  save();
  if (!r) throw new Error('실행 파일이 아직 없어요');
  return b.playtest;
}
function shot(id, projectName) {
  const job = find(id);
  const b = job.builds.find((x) => x.projectName === projectName) || job.builds[0];
  try { return { mediaType: 'image/jpeg', base64: fs.readFileSync(shotFile(job, b)).toString('base64') }; } catch { return null; }
}
// 💬 플레이 화면을 보여 주고 묻기
async function askScreen(id, projectName, question) {
  const job = find(id);
  const b = job.builds.find((x) => x.projectName === projectName) || job.builds[0];
  const image = shot(id, projectName);
  const pt = b.playtest;
  const context = `[🎮 "${job.name}" 자동 플레이 테스트 결과] ${pt ? `${pt.windowFound ? '창 확인' : '창 없음'}, 오류 ${pt.errors.length}개\n${pt.errors.join('\n')}` : '없음'}\n[기획서]\n${job.design.slice(0, 3000)}`;
  return company.chat(b.agentId, question || '이 게임 화면을 기획서와 비교해서 빠진 것, 이상한 것, 고칠 점을 알려 줘.', { image, context });
}

// ── 🎛️ 조정 값 (토큰 0원, 다시 빌드도 필요 없음) ─────────────────
const cfgPaths = (b) => {
  const dir = projectDir(b.projectName);
  return {
    project: path.join(dir, 'Assets', 'StreamingAssets', 'myco-config.json'),
    build: path.join(dir, 'Builds', 'Win', 'Game_Data', 'StreamingAssets', 'myco-config.json'),
    defaults: path.join(dir, 'Assets', 'StreamingAssets', 'myco-config.default.json'),
  };
};
const buildOf = (id, projectName) => { const job = find(id); return { job, b: job.builds.find((x) => x.projectName === projectName) || job.builds[0] }; };

function getConfig(id, projectName) {
  const { b } = buildOf(id, projectName);
  const p = cfgPaths(b);
  if (!fs.existsSync(p.project)) return { items: [], missing: true };
  const data = JSON.parse(fs.readFileSync(p.project, 'utf8'));
  if (!fs.existsSync(p.defaults)) fs.writeFileSync(p.defaults, JSON.stringify(data, null, 2)); // 처음 값 보관 (되돌리기용)
  return { items: Array.isArray(data.items) ? data.items : [], live: fs.existsSync(path.dirname(p.build)) };
}

// values: { key: number|string } — 있는 key만, 범위 안으로
function setConfig(id, projectName, values) {
  const { b } = buildOf(id, projectName);
  const p = cfgPaths(b);
  const data = JSON.parse(fs.readFileSync(p.project, 'utf8'));
  for (const it of data.items || []) {
    if (!(it.key in values)) continue;
    const v = values[it.key];
    if (it.type === 'color' || it.type === 'text') {
      const t = String(v).slice(0, 200);
      if (it.type === 'color' && !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(t)) continue;
      it.text = t;
    } else {
      let n = Number(v);
      if (!Number.isFinite(n)) continue;
      if (it.type === 'bool') n = n >= 0.5 ? 1 : 0;
      else {
        if (typeof it.min === 'number' && it.max > it.min) n = Math.min(it.max, Math.max(it.min, n));
      }
      it.value = n;
    }
  }
  const text = JSON.stringify(data, null, 2);
  fs.writeFileSync(p.project, text);
  // 이미 만든 .exe 쪽에도 써서 게임을 다시 빌드하지 않고 바로 반영 (실행 중이면 1초 안에)
  let live = false;
  if (fs.existsSync(path.dirname(p.build))) { fs.writeFileSync(p.build, text); live = true; }
  return { items: data.items, live };
}

function resetConfig(id, projectName) {
  const { b } = buildOf(id, projectName);
  const p = cfgPaths(b);
  if (!fs.existsSync(p.defaults)) throw new Error('처음 값이 없어요');
  const d = JSON.parse(fs.readFileSync(p.defaults, 'utf8'));
  const values = Object.fromEntries((d.items || []).map((i) => [i.key, i.type === 'color' || i.type === 'text' ? i.text : i.value]));
  return setConfig(id, projectName, values);
}

// ── 📝 코드 보기·편집 (Assets/Myco 안, 프로그램 관리 파일은 읽기 전용) ─────
const LOCKED = new Set(['Assets/Myco/Editor/MycoBuild.cs', 'Assets/Myco/Scripts/MycoConfig.cs']);
function safeRel(dir, rel) {
  const full = path.resolve(dir, String(rel || ''));
  const root = path.resolve(dir, 'Assets');
  if (!full.startsWith(root + path.sep)) throw new Error('Assets 폴더 안 파일만 열 수 있어요');
  if (!/\.(cs|json|txt|shader|md)$/i.test(full)) throw new Error('코드·설정 파일만 열 수 있어요');
  return full;
}
function listFiles(id, projectName) {
  const { b } = buildOf(id, projectName);
  const dir = projectDir(b.projectName);
  const out = [];
  const walk = (d) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.(cs|json)$/i.test(e.name) && !e.name.endsWith('.meta') && !e.name.includes('.default.')) {
        const rel = path.relative(dir, f).split(path.sep).join('/');
        out.push({ path: rel, size: fs.statSync(f).size, locked: LOCKED.has(rel) });
      }
    }
  };
  walk(path.join(dir, 'Assets', 'Myco'));
  walk(path.join(dir, 'Assets', 'StreamingAssets'));
  return out.sort((a, b2) => Number(a.locked) - Number(b2.locked) || a.path.localeCompare(b2.path));
}
function readFile(id, projectName, rel) {
  const { b } = buildOf(id, projectName);
  return { path: rel, text: fs.readFileSync(safeRel(projectDir(b.projectName), rel), 'utf8'), locked: LOCKED.has(rel) };
}
function writeFile(id, projectName, rel, text) {
  const { job, b } = buildOf(id, projectName);
  if (LOCKED.has(rel)) throw new Error('프로그램이 관리하는 파일이라 고칠 수 없어요');
  const full = safeRel(projectDir(b.projectName), rel);
  if (!fs.existsSync(full)) throw new Error('없는 파일이에요');
  if (rel.endsWith('.json')) JSON.parse(text); // JSON 형식 확인
  fs.writeFileSync(full, String(text));
  log(job, `[${b.projectName}] 📝 직접 수정: ${rel}`);
  return { saved: true };
}

function play(id, projectName) {
  const job = find(id);
  const b = job.builds.find((x) => x.projectName === projectName) || job.builds[0];
  if (!b.exe || !fs.existsSync(b.exe)) throw new Error('실행 파일이 아직 없어요');
  spawn(b.exe, [], { detached: true, stdio: 'ignore', cwd: path.dirname(b.exe) }).unref();
  return true;
}
function openInUnity(id, projectName) {
  const job = find(id);
  const b = job.builds.find((x) => x.projectName === projectName) || job.builds[0];
  return u.openProject(projectDir(b.projectName));
}
function cancel(id) {
  const r = running.get(id);
  try { r?.child.kill(); } catch {}
  return true;
}
function remove(id) {
  jobs = jobs.filter((j) => j.id !== id);
  save();
  return true;
}
function list() {
  return jobs.map((j) => ({ ...j, builds: j.builds.map((b) => ({ ...b, agentName: company.listAgents().find((a) => a.id === b.agentId)?.name || b.agentId })) }));
}

module.exports = { getConfig, setConfig, resetConfig, listFiles, readFile, writeFile, playtest, shot, askScreen, init, create, interview, answer, plan, updateDesign, build, rebuild, revise, play, openInUnity, cancel, remove, list, GENRES, UNITY_RULES, _parseErrors: parseErrors };
