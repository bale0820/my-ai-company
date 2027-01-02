// 🪄 무엇이든 만들기: "이거 만들어 줘" 한 줄 → 종류 판단 → 틀(템플릿) 프로젝트 → 🤖 자율 모드로 만들기
//   1) understand(text): 비서실장이 종류·이름·기술·단계를 JSON으로 (AI가 안 되면 낱말로 대충 판단)
//   2) build(plan): 프로젝트 만들고 틀 파일을 깔고, 요청서(docs/REQUEST.md)를 남긴 뒤 자율 모드 시작
const fs = require('fs');
const path = require('path');

let deps = {}; // { company, autopilot, getDepartments }

const KINDS = {
  web: { icon: '🌐', label: '웹사이트', stack: 'HTML · CSS · JavaScript (브라우저에서 바로 열림)', check: 'index.html을 브라우저로 열어 확인' },
  api: { icon: '🔧', label: '백엔드 API 서버', stack: 'Node.js · Express · node:test', check: 'npm test, npm start 후 /health' },
  fullstack: { icon: '🧩', label: '웹 서비스 (화면 + 서버)', stack: 'Node.js · Express · 정적 화면(public/)', check: 'npm start 후 http://localhost:3000' },
  desktop: { icon: '🖥️', label: '데스크톱 프로그램', stack: 'Electron', check: 'npm start' },
  game: { icon: '🎮', label: '게임', stack: 'HTML5 Canvas · JavaScript (브라우저에서 바로 실행)', check: 'index.html을 브라우저로 열어 플레이' },
  script: { icon: '⚙️', label: '자동화 도구', stack: 'Node.js 명령줄 도구', check: 'node index.js --help' },
  doc: { icon: '📄', label: '문서', stack: 'Markdown (docs/)', check: 'docs/ 폴더의 문서를 읽어 확인' },
};

function init(d) { deps = d; }

// ── 1) 이해하기 ───────────────────────────────────────────────────
function guessKind(text) {
  const t = String(text).toLowerCase();
  if (/게임|game|점프|슈팅|퍼즐|플랫포머/.test(t)) return 'game';
  if (/보고서|문서|기획서|제안서|매뉴얼|계약서|이력서|자기소개서|정리해/.test(t)) return 'doc';
  if (/데스크톱|윈도우 프로그램|설치형|desktop|electron/.test(t)) return 'desktop';
  if (/api|백엔드|서버만|rest|엔드포인트/.test(t)) return 'api';
  if (/로그인|회원|예약|주문|게시판|관리자|db|데이터베이스|서비스/.test(t)) return 'fullstack';
  if (/자동화|스크립트|크롤|변환|일괄|매일 자동/.test(t)) return 'script';
  return 'web';
}
function slug(s) {
  const base = String(s || '').trim().replace(/[\\/:*?"<>|.#]+/g, '-').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  return base || 'new-project';
}
function fallbackPlan(text) {
  const kind = guessKind(text);
  const words = String(text).replace(/(만들어\s*줘|만들어|해\s*줘|주세요|좀)/g, '').trim();
  return { kind, name: slug(words.slice(0, 24)), title: words.slice(0, 60) || KINDS[kind].label, summary: String(text).slice(0, 300), features: [], steps: [], byAI: false };
}

async function understand(text) {
  const req = String(text || '').trim();
  if (req.length < 3) throw new Error('무엇을 만들지 조금 더 적어 주세요');
  if (req.length > 2000) throw new Error('2000자 안으로 적어 주세요');
  const chief = deps.company.findAgent('chief') || deps.company.findAgent('planner');
  let plan = null;
  if (chief) {
    try {
      const r = await deps.company.ask(chief,
        `[🪄 무엇이든 만들기] CEO의 요청을 보고 어떤 종류로 만들지 정해 줘. JSON만 출력해.\n` +
        `종류(kind): ${Object.entries(KINDS).map(([k, v]) => `${k}=${v.label}`).join(', ')}\n` +
        `- 화면만 있으면 web, 로그인·저장·예약·주문처럼 서버가 필요하면 fullstack, 서버만이면 api\n` +
        `- 문서·보고서·기획서는 doc, 게임은 game\n` +
        `형식: {"kind":"web","name":"영문-소문자-폴더이름","title":"한국어 제목","summary":"한두 문장 설명","features":["핵심 기능 3~6개"],"steps":["만드는 순서 3~6단계"]}\n\n` +
        `CEO 요청: ${req}`, 800);
      const m = String(r.text).match(/\{[\s\S]*\}/);
      const j = m ? JSON.parse(m[0]) : null;
      // AI가 연결 안 돼서 질문을 그대로 돌려준 경우(형식 예시) 는 버린다
      const echoed = !j || /한국어 제목|영문-소문자|핵심 기능 3~6개/.test(JSON.stringify(j)) || String(r.text).includes('CEO 요청:');
      if (j && !echoed && KINDS[j.kind]) {
        plan = {
          kind: j.kind, name: slug(j.name || j.title), title: String(j.title || '').slice(0, 60),
          summary: String(j.summary || '').slice(0, 400),
          features: (Array.isArray(j.features) ? j.features : []).map((x) => String(x).slice(0, 100)).slice(0, 8),
          steps: (Array.isArray(j.steps) ? j.steps : []).map((x) => String(x).slice(0, 120)).slice(0, 8), byAI: true,
        };
      }
    } catch {}
  }
  plan = plan || fallbackPlan(req);
  return { ...plan, request: req, kindInfo: KINDS[plan.kind], kinds: KINDS, name: uniqueName(plan.name) };
}

function uniqueName(name) {
  const existing = new Set(deps.company.listProjects().map((p) => (typeof p === 'string' ? p : p.name)));
  let n = slug(name), i = 2;
  const base = n;
  while (existing.has(n)) n = `${base}-${i++}`;
  return n;
}

// ── 2) 틀(템플릿) ─────────────────────────────────────────────────
function templateFiles(kind, p) {
  const title = p.title || p.name;
  const esc = (s) => String(s).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
  const pkg = (extra) => JSON.stringify({ name: p.name.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+/, '') || 'app', version: '0.1.0', private: true, ...extra }, null, 2) + '\n';
  switch (kind) {
    case 'web':
      return {
        'index.html': `<!doctype html>\n<html lang="ko">\n<head>\n  <meta charset="utf-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1" />\n  <title>${esc(title)}</title>\n  <link rel="stylesheet" href="style.css" />\n</head>\n<body>\n  <main id="app">\n    <h1>${esc(title)}</h1>\n    <p>만드는 중이에요.</p>\n  </main>\n  <script src="app.js"></script>\n</body>\n</html>\n`,
        'style.css': `* { box-sizing: border-box; }\nbody { margin: 0; font-family: system-ui, -apple-system, 'Malgun Gothic', sans-serif; line-height: 1.6; color: #1f2937; }\nmain { max-width: 960px; margin: 0 auto; padding: 24px; }\n`,
        'app.js': `// ${title}\nconsole.log('ready');\n`,
      };
    case 'game':
      return {
        'index.html': `<!doctype html>\n<html lang="ko">\n<head>\n  <meta charset="utf-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1" />\n  <title>${esc(title)}</title>\n  <style>html,body{margin:0;height:100%;background:#111;display:grid;place-items:center}canvas{background:#1e293b;max-width:100%}</style>\n</head>\n<body>\n  <canvas id="game" width="800" height="450"></canvas>\n  <script src="game.js"></script>\n</body>\n</html>\n`,
        'game.js': `// ${title} — 게임 루프 틀\nconst canvas = document.getElementById('game');\nconst ctx = canvas.getContext('2d');\nconst keys = new Set();\naddEventListener('keydown', (e) => keys.add(e.key));\naddEventListener('keyup', (e) => keys.delete(e.key));\nlet last = performance.now();\nfunction update(dt) {}\nfunction draw() {\n  ctx.clearRect(0, 0, canvas.width, canvas.height);\n  ctx.fillStyle = '#e2e8f0';\n  ctx.font = '24px sans-serif';\n  ctx.fillText(${JSON.stringify(title)}, 24, 48);\n}\nfunction loop(now) {\n  update((now - last) / 1000);\n  last = now;\n  draw();\n  requestAnimationFrame(loop);\n}\nrequestAnimationFrame(loop);\n`,
      };
    case 'api':
      return {
        'package.json': pkg({ main: 'src/server.js', scripts: { start: 'node src/server.js', test: 'node --test' }, dependencies: { express: '^4.21.0' } }),
        'src/app.js': `const express = require('express');\n\nfunction createApp() {\n  const app = express();\n  app.use(express.json());\n  app.get('/health', (req, res) => res.json({ ok: true }));\n  return app;\n}\n\nmodule.exports = { createApp };\n`,
        'src/server.js': `const { createApp } = require('./app');\nconst port = process.env.PORT || 3000;\ncreateApp().listen(port, () => console.log(\`listening on http://localhost:\${port}\`));\n`,
        'test/health.test.js': `const test = require('node:test');\nconst assert = require('node:assert');\nconst { createApp } = require('../src/app');\n\ntest('GET /health', async () => {\n  const server = createApp().listen(0);\n  const { port } = server.address();\n  const res = await fetch(\`http://127.0.0.1:\${port}/health\`);\n  assert.deepStrictEqual(await res.json(), { ok: true });\n  server.close();\n});\n`,
      };
    case 'fullstack':
      return {
        'package.json': pkg({ main: 'src/server.js', scripts: { start: 'node src/server.js', test: 'node --test' }, dependencies: { express: '^4.21.0' } }),
        'src/app.js': `const path = require('path');\nconst express = require('express');\n\nfunction createApp() {\n  const app = express();\n  app.use(express.json());\n  app.use(express.static(path.join(__dirname, '..', 'public')));\n  app.get('/api/health', (req, res) => res.json({ ok: true }));\n  return app;\n}\n\nmodule.exports = { createApp };\n`,
        'src/server.js': `const { createApp } = require('./app');\nconst port = process.env.PORT || 3000;\ncreateApp().listen(port, () => console.log(\`open http://localhost:\${port}\`));\n`,
        'public/index.html': `<!doctype html>\n<html lang="ko">\n<head>\n  <meta charset="utf-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1" />\n  <title>${esc(title)}</title>\n</head>\n<body>\n  <h1>${esc(title)}</h1>\n  <script src="app.js"></script>\n</body>\n</html>\n`,
        'public/app.js': `fetch('/api/health').then((r) => r.json()).then((j) => console.log('server', j));\n`,
        'test/health.test.js': `const test = require('node:test');\nconst assert = require('node:assert');\nconst { createApp } = require('../src/app');\n\ntest('GET /api/health', async () => {\n  const server = createApp().listen(0);\n  const { port } = server.address();\n  const res = await fetch(\`http://127.0.0.1:\${port}/api/health\`);\n  assert.deepStrictEqual(await res.json(), { ok: true });\n  server.close();\n});\n`,
      };
    case 'desktop':
      return {
        'package.json': pkg({ main: 'main.js', scripts: { start: 'electron .' }, devDependencies: { electron: '^45.0.0' } }),
        'main.js': `const { app, BrowserWindow } = require('electron');\n\napp.whenReady().then(() => {\n  const win = new BrowserWindow({ width: 1000, height: 700, webPreferences: { contextIsolation: true, sandbox: true } });\n  win.loadFile('index.html');\n});\napp.on('window-all-closed', () => app.quit());\n`,
        'index.html': `<!doctype html>\n<html lang="ko">\n<head><meta charset="utf-8" /><title>${esc(title)}</title></head>\n<body>\n  <h1>${esc(title)}</h1>\n</body>\n</html>\n`,
      };
    case 'script':
      return {
        'package.json': pkg({ main: 'index.js', bin: { [p.name.toLowerCase().replace(/[^a-z0-9-]/g, '-') || 'tool']: 'index.js' }, scripts: { start: 'node index.js', test: 'node --test' } }),
        'index.js': `#!/usr/bin/env node\n// ${title}\nconst args = process.argv.slice(2);\nif (args.includes('--help')) {\n  console.log(${JSON.stringify(title)});\n  process.exit(0);\n}\n`,
      };
    case 'doc':
      return { 'docs/README.md': `# ${title}\n\n(작성 중)\n` };
    default:
      return {};
  }
}

function requestDoc(p) {
  const k = KINDS[p.kind];
  return `# 🪄 요청서: ${p.title || p.name}\n\n` +
    `> CEO 요청: ${p.request}\n\n` +
    `- 종류: ${k.icon} ${k.label}\n- 기술: ${k.stack}\n- 확인 방법: ${k.check}\n\n` +
    (p.summary ? `## 설명\n${p.summary}\n\n` : '') +
    (p.features?.length ? `## 핵심 기능\n${p.features.map((f) => `- ${f}`).join('\n')}\n\n` : '') +
    (p.steps?.length ? `## 만드는 순서\n${p.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n` : '');
}

function goalText(p) {
  const k = KINDS[p.kind];
  return `[🪄 무엇이든 만들기] ${p.request}\n\n` +
    `종류: ${k.label} (${k.stack}). 프로젝트에 기본 틀이 이미 깔려 있으니 그 위에 만든다. 요청서는 docs/REQUEST.md.\n` +
    (p.features?.length ? `핵심 기능: ${p.features.join(' / ')}\n` : '') +
    `완성 기준: ${k.check}가 되고, 실제로 쓸 수 있는 첫 버전. README에 실행 방법을 적는다.`;
}

// ── 3) 만들기 ─────────────────────────────────────────────────────
async function build(p, { budgetUsd = 5, hours = 3, maxTasks = 8, startNow = true } = {}) {
  if (!KINDS[p?.kind]) throw new Error('종류를 골라 주세요');
  if (!String(p.request || '').trim()) throw new Error('요청 내용이 없어요');
  const name = uniqueName(p.name || p.title);
  const proj = deps.company.createProject(name);
  const files = { ...templateFiles(p.kind, { ...p, name }), 'docs/REQUEST.md': requestDoc({ ...p, name }) };
  for (const [rel, body] of Object.entries(files)) {
    const f = path.join(proj.path, rel);
    if (!path.resolve(f).startsWith(path.resolve(proj.path) + path.sep)) continue;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body);
  }
  const readme = path.join(proj.path, 'README.md');
  fs.writeFileSync(readme, `# ${p.title || name}\n\n${p.summary || p.request}\n\n- 종류: ${KINDS[p.kind].icon} ${KINDS[p.kind].label}\n- 기술: ${KINDS[p.kind].stack}\n- 요청서: docs/REQUEST.md\n`);
  let run = null, runError = '';
  if (deps.autopilot.active()) runError = '이미 진행 중인 자율 작업이 있어서 프로젝트와 틀만 만들었어요. 그 작업이 끝나면 🤖 자율 탭에서 이 프로젝트로 시작하세요';
  else {
    try { run = await deps.autopilot.plan({ project: name, goal: goalText({ ...p, name }), budgetUsd, hours, maxTasks, startNow }); }
    catch (err) { runError = '프로젝트와 틀은 만들었지만 자율 작업을 시작하지 못했어요: ' + err.message; }
  }
  return { project: name, files: Object.keys(files), runId: run?.id || null, tasks: run?.tasks?.length || 0, runError };
}

module.exports = { init, understand, build, KINDS, _guessKind: guessKind, _templateFiles: templateFiles, _slug: slug, _goalText: goalText };
