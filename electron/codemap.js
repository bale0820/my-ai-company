// 🗺️ 코드 지도: 프로젝트의 파일 목록과 각 파일 안의 주요 이름(함수·클래스·내보내기·연결된 파일)을 짧게 정리한다.
// 직원이 프로젝트에서 일할 때 이 지도를 먼저 보여 주면, 파일을 이것저것 열어 보며 찾는 시간과 토큰이 줄어든다.
// - AI를 쓰지 않고 규칙(정규식)으로 만든다 → 0원, 1초 안팎
// - 파일의 수정 시각·크기가 그대로면 이전 결과를 재사용한다 (바뀐 파일만 다시 읽음)
const fs = require('fs');
const path = require('path');

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'release', '.next', 'coverage', '__pycache__', '.venv', 'venv', '.myco-releases', '.cache', 'target', 'out', '.idea', '.vscode', 'vendor', 'Library', 'Temp', 'Logs', 'UserSettings', 'Builds']);
const LOCKS = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'poetry.lock', 'Cargo.lock', 'composer.lock', '.DS_Store']);
const MAX_FILE = 300 * 1024; // 이보다 큰 파일은 이름만 (번들·데이터 파일일 가능성)
const MAX_FILES = 2000;
const MAP_BUDGET = 14000; // 지도 글자 수 상한 (약 4천 토큰)

let ROOT = null;
function init(companyDir) {
  ROOT = path.join(companyDir, 'codemaps');
  fs.mkdirSync(ROOT, { recursive: true });
}
const cacheFile = (name) => path.join(ROOT, String(name).replace(/[^\p{L}\p{N}_.-]/gu, '_') + '.json');

const LANG = {
  '.js': 'js', '.jsx': 'js', '.mjs': 'js', '.cjs': 'js', '.ts': 'js', '.tsx': 'js', '.vue': 'js', '.svelte': 'js',
  '.py': 'py', '.go': 'go', '.rs': 'rs', '.java': 'java', '.kt': 'java', '.cs': 'java',
  '.c': 'c', '.h': 'c', '.cpp': 'c', '.hpp': 'c', '.cc': 'c',
  '.rb': 'rb', '.php': 'php', '.swift': 'java', '.dart': 'java',
  '.html': 'html', '.htm': 'html', '.css': 'css', '.scss': 'css',
  '.md': 'md', '.json': 'json', '.sql': 'sql', '.sh': 'sh', '.ps1': 'sh', '.bat': 'sh', '.yml': 'yml', '.yaml': 'yml', '.toml': 'yml', '.env.example': 'yml',
};
const BINARY = /\.(png|jpe?g|gif|webp|ico|svg|bmp|mp[34]|wav|ogg|webm|mov|zip|gz|tar|7z|rar|exe|dll|so|dylib|bin|pdf|woff2?|ttf|otf|eot|lock|db|sqlite|gguf|pt|onnx|class|jar|pyc)$/i;

const uniq = (arr, n = 14) => [...new Set(arr.filter(Boolean))].slice(0, n);
function all(re, text, g = 1) {
  const out = [];
  for (const m of text.matchAll(re)) out.push(m[g]);
  return out;
}

// 파일 하나에서 뽑는 것: 정의된 이름(sym), 연결된 파일(dep), 한 줄 설명(note)
function extract(lang, text, rel) {
  const r = { sym: [], dep: [], note: '' };
  if (lang === 'js') {
    r.sym = uniq([
      ...all(/^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm, text),
      ...all(/^(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/gm, text),
      ...all(/^class\s+([A-Za-z_$][\w$]*)/gm, text),
      ...all(/^const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/gm, text),
      ...all(/^\s*(?:app|router)\.(?:get|post|put|patch|delete|use)\(\s*['"`]([^'"`]+)/gm, text).map((p) => `[route ${p}]`),
    ]);
    const ex = text.match(/module\.exports\s*=\s*\{([^}]{1,400})\}/);
    if (ex) r.sym = uniq([...r.sym, ...ex[1].split(',').map((s) => s.split(':')[0].trim()).filter((s) => /^[\w$]+$/.test(s))], 18);
    r.dep = uniq([...all(/(?:from\s+|require\(\s*|import\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g, text)], 10);
  } else if (lang === 'py') {
    r.sym = uniq([...all(/^(?:async\s+)?def\s+([A-Za-z_]\w*)/gm, text), ...all(/^class\s+([A-Za-z_]\w*)/gm, text), ...all(/^@(?:app|router|bp)\.(?:get|post|put|delete|route)\(\s*['"]([^'"]+)/gm, text).map((p) => `[route ${p}]`)]);
    r.dep = uniq(all(/^from\s+(\.[\w.]*)\s+import/gm, text), 10);
    const doc = text.match(/^\s*(?:"""|''')([^\n"']{3,100})/);
    if (doc) r.note = doc[1].trim();
  } else if (lang === 'go') {
    r.sym = uniq([...all(/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/gm, text), ...all(/^type\s+([A-Za-z_]\w*)/gm, text)]);
  } else if (lang === 'rs') {
    r.sym = uniq([...all(/^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/gm, text), ...all(/^\s*(?:pub\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)/gm, text)]);
  } else if (lang === 'java') {
    r.sym = uniq([...all(/\b(?:class|interface|enum|record|object)\s+([A-Z]\w*)/g, text), ...all(/^\s*(?:public|private|protected|internal|static|override|suspend|fun|\s)+[\w<>\[\],\s]*?\b([a-z]\w*)\s*\([^)]*\)\s*(?:\{|:|=|throws)/gm, text)]);
  } else if (lang === 'c') {
    r.sym = uniq([...all(/^[A-Za-z_][\w\s\*]*?\b([A-Za-z_]\w*)\s*\([^;{]*\)\s*\{/gm, text), ...all(/^(?:typedef\s+)?struct\s+([A-Za-z_]\w*)/gm, text)]);
    r.dep = uniq(all(/#include\s+"([^"]+)"/g, text), 10);
  } else if (lang === 'rb' || lang === 'php') {
    r.sym = uniq([...all(/^\s*(?:def|function)\s+([A-Za-z_]\w*[?!]?)/gm, text), ...all(/^\s*class\s+([A-Za-z_]\w*)/gm, text)]);
  } else if (lang === 'html') {
    const t = text.match(/<title>([^<]{1,80})<\/title>/i);
    r.note = t ? `제목: ${t[1].trim()}` : '';
    r.dep = uniq([...all(/<script[^>]+src=["']([^"':]+)["']/gi, text), ...all(/<link[^>]+href=["']([^"':]+\.css)["']/gi, text)], 10);
    r.sym = uniq(all(/\bid=["']([\w-]+)["']/g, text).map((x) => '#' + x), 10);
  } else if (lang === 'css') {
    r.note = `선택자 ${(text.match(/\{/g) || []).length}개`;
  } else if (lang === 'md') {
    r.sym = uniq(all(/^#{1,3}\s+(.+)$/gm, text).map((h) => h.trim().slice(0, 40)), 8);
  } else if (lang === 'json' && path.basename(rel) === 'package.json') {
    try {
      const p = JSON.parse(text);
      r.note = [p.name && `이름 ${p.name}`, p.main && `시작 ${p.main}`].filter(Boolean).join(' · ');
      r.sym = Object.keys(p.scripts || {}).map((s) => `npm run ${s}`).slice(0, 10);
      r.dep = Object.keys({ ...p.dependencies }).slice(0, 15);
    } catch {}
  } else if (lang === 'sql') {
    r.sym = uniq(all(/create\s+table\s+(?:if\s+not\s+exists\s+)?[`"]?(\w+)/gi, text).map((t) => `table ${t}`));
  }
  return r;
}

function walk(dir, rel = '', out = []) {
  let ents;
  try { ents = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return out; }
  ents.sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? 1 : -1));
  for (const e of ents) {
    if (out.length >= MAX_FILES) break;
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(dir, p, out);
    } else if (e.isFile() && !BINARY.test(e.name) && !LOCKS.has(e.name)) out.push(p);
  }
  return out;
}

/**
 * 지도를 만든다 (바뀐 파일만 다시 읽음).
 * @returns { text, files, lines, mapChars, codeChars, builtAt, reparsed }
 */
function build(project) {
  const dir = project.path;
  const prev = (() => { try { return JSON.parse(fs.readFileSync(cacheFile(project.name), 'utf8')); } catch { return { files: {} }; } })();
  const files = {};
  let reparsed = 0;
  let codeChars = 0;
  for (const rel of walk(dir)) {
    let st;
    try { st = fs.statSync(path.join(dir, rel)); } catch { continue; }
    const old = prev.files[rel];
    if (old && old.mtime === st.mtimeMs && old.size === st.size) { files[rel] = old; codeChars += old.size; continue; }
    const ext = rel.endsWith('.env.example') ? '.env.example' : path.extname(rel).toLowerCase();
    const lang = LANG[ext] || null;
    const info = { mtime: st.mtimeMs, size: st.size, lines: 0, sym: [], dep: [], note: '' };
    if (lang && st.size <= MAX_FILE) {
      const text = fs.readFileSync(path.join(dir, rel), 'utf8');
      info.lines = text.split('\n').length;
      Object.assign(info, extract(lang, text, rel));
    } else if (st.size > MAX_FILE) info.note = '큰 파일';
    files[rel] = info;
    codeChars += st.size;
    reparsed++;
  }
  const text = render(project.name, files);
  const data = { files, builtAt: Date.now() };
  fs.writeFileSync(cacheFile(project.name), JSON.stringify(data));
  const list = Object.values(files);
  return { text, files: list.length, lines: list.reduce((a, f) => a + (f.lines || 0), 0), mapChars: text.length, codeChars, builtAt: data.builtAt, reparsed };
}

// 사람도 AI도 읽기 쉬운 짧은 글로 만든다. 너무 길면 중요한 것부터 남기고 줄인다.
function render(name, files) {
  const paths = Object.keys(files);
  const line = (p, detail) => {
    const f = files[p];
    const bits = [];
    if (f.lines) bits.push(`${f.lines}줄`);
    if (f.note) bits.push(f.note);
    let s = `${p} (${bits.join(', ') || '-'})`;
    if (detail && f.sym.length) s += `\n    · ${f.sym.join(', ')}`;
    if (detail && f.dep.length) s += `\n    → ${f.dep.join(', ')}`;
    return s;
  };
  const head = `[🗺️ "${name}" 코드 지도 — 파일 ${paths.length}개]\n`;
  // 1차: 모두 자세히. 넘치면 2차: 큰 파일·진입점 위주로 자세히, 나머지는 이름만. 그래도 넘치면 폴더 요약.
  let body = paths.map((p) => line(p, true)).join('\n');
  if (head.length + body.length > MAP_BUDGET) {
    const important = new Set(paths.filter((p) => /(^|\/)(index|main|app|server|routes?|api|package\.json|README)/i.test(p)).concat([...paths].sort((a, b) => (files[b].sym.length || 0) - (files[a].sym.length || 0)).slice(0, 60)));
    body = paths.map((p) => line(p, important.has(p))).join('\n');
  }
  if (head.length + body.length > MAP_BUDGET) {
    const byDir = {};
    for (const p of paths) { const d = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '.'; (byDir[d] ||= []).push(p.slice(p.lastIndexOf('/') + 1)); }
    body = Object.entries(byDir).map(([d, fs_]) => `${d}/ (${fs_.length}개): ${fs_.slice(0, 12).join(', ')}${fs_.length > 12 ? ' …' : ''}`).join('\n').slice(0, MAP_BUDGET - head.length);
  }
  return head + body;
}

// 직원 작업 지시 앞에 붙일 안내
function promptBlock(project) {
  const m = build(project);
  if (!m.files) return { block: '', map: m };
  return {
    block:
      `${m.text}\n\n` +
      '[코드 지도 사용법] 위 지도에 파일 목록, 각 파일의 주요 함수·클래스(·), 연결된 파일(→)이 있다. ' +
      '먼저 지도를 보고 관련 있는 파일만 골라 읽는다. 폴더 전체를 훑거나 같은 파일을 여러 번 읽지 않는다. 지도는 작업 직전 상태다.',
    map: m,
  };
}

function info(project) {
  const m = build(project);
  return { ...m, estMapTokens: Math.ceil(m.mapChars / 3.2), estCodeTokens: Math.ceil(m.codeChars / 3.2) };
}

module.exports = { init, build, info, promptBlock, _extract: extract, _render: render };
