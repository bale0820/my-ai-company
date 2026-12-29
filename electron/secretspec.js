// 🔒 비밀 자료로 만들기: 비밀 자료는 내 PC에 두고, "모양"만 클라우드 직원에게 준다
//   1) 내 PC에서 비밀 없는 명세서 + 가짜 샘플을 만든다
//      - 표·JSON: 열 이름·종류만 (원하면 열 이름도 열1, 열2로), 값은 규칙으로 만든 가짜
//      - 문서: 🏠 사내 AI가 구조·요구사항만 설명 (고유명사·숫자 빼고) → 자동 가리기
//   2) 🔍 비밀 검사: 명세서에 진짜 값(표의 실제 값, 문서 문장)이 섞였는지 찾아서 보여 줌
//   3) CEO가 확인·수정 → 프로젝트에 docs/SPEC.md + samples/ 를 쓰고 개발 직원에게 맡김 (🔀 PR)
//   4) ▶ 진짜 데이터로 실행: 직원이 만든 프로그램을 내 PC에서 진짜 파일로 돌림 (결과도 내 PC에만)
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { randomUUID } = require('crypto');

let deps = {}; // { companyDir, datastore, company, localAI, buildEnv, nodePath, pythonExe, bus }
let state = { builds: [] };
const file = () => path.join(deps.companyDir, 'secret-builds.json');
function save() { fs.writeFileSync(file(), JSON.stringify(state, null, 2)); deps.bus?.emit('secret-changed'); }
function init(d) {
  deps = d;
  try { state = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { state = { builds: [] }; }
}

// ── 자동 가리기 ──────────────────────────────────────────────────
const PATTERNS = [
  [/[가-힣]{2,4}\s?(?:님|씨|매니저|대리|과장|차장|부장|팀장|대표|사원|주임|실장|이사|점장|선생님|고객)(?![가-힣])/g, '사람'],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/g, '이메일'],
  [/\b\d{6}-?[1-4]\d{6}\b/g, '주민번호'],
  [/\b01[016789]-?\d{3,4}-?\d{4}\b/g, '전화'],
  [/\b0\d{1,2}-\d{3,4}-\d{4}\b/g, '전화'],
  [/\b(?:\d{4}[- ]?){3}\d{4}\b/g, '카드'],
  [/\b(?!\d{4}-\d{1,2}-\d{1,2}\b)\d{2,6}-\d{2,6}-\d{2,7}\b/g, '계좌'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, 'IP'],
  [/(?:₩\s?)?\d{1,3}(?:,\d{3})+(?:\.\d+)?\s?(?:원|만원|억원)?|\d+(?:\.\d+)?\s?(?:원|만원|억원|억)/g, '금액'],
  [/https?:\/\/[^\s)]+/g, '주소'],
];
function mask(text, realValues = []) {
  let out = String(text || '');
  const counters = {};
  const tag = (k) => `[${k}${(counters[k] = (counters[k] || 0) + 1)}]`;
  // 실제 데이터에 있는 값 (긴 것부터) → [값n]
  for (const v of [...realValues].filter((x) => x.length >= 3).sort((a, b) => b.length - a.length).slice(0, 5000)) {
    if (out.includes(v)) out = out.split(v).join(tag('값'));
  }
  for (const [re, k] of PATTERNS) out = out.replace(re, () => tag(k));
  return out;
}
// 문서에 나온 사람 이름 후보 (흔한 성 + 두 글자, 조사 떼고) — 사내 AI 설명에 섞이면 가린다
const SURNAMES = new Set('김이박최정강조윤장임한오서신권황안송류전홍고문양손배백허유남심노하곽성차주우구민진나지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용예경봉사부'.split(''));
const JOSA = /(?:이가|에게|께서|가|이|은|는|을|를|의|에|와|과|도|로|랑|님|씨)$/;
function docNames(id) {
  const out = new Set();
  let text = '';
  try { text = JSON.parse(fs.readFileSync(path.join(deps.companyDir, 'datastore', `chunks-${id}.json`), 'utf8')).map((c) => c.t).join('\n'); } catch { return []; }
  for (const m of text.matchAll(/(?<![가-힣])([가-힣]{3,5})(?![가-힣])/g)) {
    const w = m[1].length > 3 ? m[1].replace(JOSA, '') : m[1];
    if (w.length === 3 && SURNAMES.has(w[0]) && out.size < 3000) out.add(w);
  }
  return [...out];
}

// 🔍 진짜 값이 남았는지
function leakCheck(text, datasetIds, { patterns = true } = {}) {
  const found = new Map();
  const t = String(text || '');
  for (const id of datasetIds || []) {
    let vals = [];
    try { vals = deps.datastore.realValues(id); } catch {}
    for (const v of vals) if (v.length >= 3 && t.includes(v) && found.size < 50) found.set(v, '표·JSON의 실제 값');
    for (const nm of docNames(id)) if (t.includes(nm) && found.size < 50) found.set(nm, '문서에 나온 이름');
    // 문서: 원문 문장(15자 이상)이 그대로 들어 있는지
    try {
      const d = deps.datastore.get(id);
      if (d.kind === 'unstructured' || d.kind === 'semi') {
        const src = fs.readFileSync(path.join(deps.companyDir, 'datastore', `chunks-${id}.json`), 'utf8');
        for (const sent of t.split(/[\n.!?。]+/).map((s) => s.trim()).filter((s) => s.length >= 15)) {
          if (src.includes(JSON.stringify(sent).slice(1, -1)) && found.size < 50) found.set(sent.slice(0, 60), '문서 원문 문장');
        }
      }
    } catch {}
  }
  if (patterns) for (const [re, k] of PATTERNS) for (const m of t.match(re) || []) if (!/^\[/.test(m) && found.size < 50) found.set(m, k);
  return [...found.entries()].map(([value, why]) => ({ value, why }));
}

// ── 가짜 샘플 ────────────────────────────────────────────────────
function rand(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function fakeValue(col, i, r, label) {
  if (col.type === 'number') {
    const big = Math.abs(col.max || 0) > 1000;
    const dec = String(col.mean || '').includes('.');
    const v = big ? Math.round(1000 + r() * 99000) : Math.round(1 + r() * 99);
    return dec ? (v + Math.round(r() * 99) / 100).toFixed(2) : String(v);
  }
  if (col.type === 'date') return `2026-01-${String(1 + (i % 28)).padStart(2, '0')}`;
  if ((col.distinct || 99) <= 12) return `${label}_${'ABCDEFGHIJKL'[Math.floor(r() * Math.min(col.distinct || 5, 12))]}`;
  return `${label}_${i + 1}`;
}
function csvCell(v) { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }

async function makeSpec({ goal, datasetIds = [], hideColumns = false }) {
  const g = String(goal || '').trim();
  if (g.length < 2) throw new Error('무엇을 만들고 싶은지 적어 주세요');
  const allValues = datasetIds.flatMap((id) => deps.datastore.realValues(id));
  const parts = [];
  const samples = [];
  let n = 0;
  for (const id of datasetIds) {
    const d = deps.datastore.get(id);
    n++;
    const label = `자료${n}`;
    if (d.profiles?.length) {
      for (const [ti, p] of d.profiles.entries()) {
        const names = p.columns.map((c, i) => (hideColumns ? `열${i + 1}` : c.name));
        const sname = `${label}${d.profiles.length > 1 ? `_표${ti + 1}` : ''}`;
        const r = rand(p.rowCount * 31 + ti + 7);
        const rows = Array.from({ length: 10 }, (_, i) => p.columns.map((c, ci) => fakeValue(c, i, r, hideColumns ? `값${ci + 1}` : `${names[ci]}`.slice(0, 8))));
        samples.push({ name: `samples/${sname}.csv`, content: [names, ...rows].map((row) => row.map(csvCell).join(',')).join('\n') + '\n' });
        const size = p.rowCount < 100 ? '100행 미만' : p.rowCount < 10000 ? '수천 행' : '1만 행 이상';
        parts.push(`### ${sname} (표 · ${d.format.toUpperCase()} · ${size})\n가짜 샘플: \`samples/${sname}.csv\` (값은 전부 가짜, 형식만 같음)\n\n| 열 | 종류 | 비고 |\n|---|---|---|\n` +
          p.columns.map((c, i) => `| ${names[i]} | ${{ number: '숫자', date: '날짜(YYYY-MM-DD)', text: '글자' }[c.type]} | ${c.empty ? '빈 칸 있음' : ''}${c.type === 'text' && c.distinct <= 12 ? ` 분류형 (${c.distinct}가지)` : ''} |`).join('\n'));
      }
    } else if (d.keyPaths?.length) {
      const fake = {};
      d.keyPaths.slice(0, 30).forEach((k, i) => { fake[hideColumns ? `key${i + 1}` : k] = `값${i + 1}`; });
      samples.push({ name: `samples/${label}.json`, content: JSON.stringify(fake, null, 2) + '\n' });
      parts.push(`### ${label} (반정형 · ${d.format.toUpperCase()})\n키 구조 (값은 가짜): \`samples/${label}.json\`\n` + (hideColumns ? '' : d.keyPaths.slice(0, 30).map((k) => `- \`${k}\``).join('\n')));
    } else if (d.format === 'log') {
      parts.push(`### ${label} (로그 파일 · 약 ${d.lines}줄)\n한 줄에 한 기록. 형식은 아래 「문서 설명」을 참고.`);
      parts.push(await describeDoc(id, label, allValues));
    } else {
      parts.push(await describeDoc(id, label, allValues));
    }
  }
  const spec = `# 구현 명세서 (비밀 없는 버전)\n\n> 이 명세서와 samples/ 의 데이터는 **가짜**예요. 진짜 데이터는 CEO의 PC에만 있고, 완성된 프로그램을 CEO가 직접 진짜 파일로 실행해요.\n\n## 만들 것\n${mask(g, allValues)}\n\n## 데이터 형식\n${parts.join('\n\n')}\n\n## 꼭 지킬 것\n- 입력 파일 경로와 결과 폴더를 **실행 인자로 받기**: \`프로그램 <입력파일> <결과폴더>\` (경로를 코드에 박지 말 것)\n- 프로젝트 맨 위에 \`myco-run.json\`을 만들기. 예: \`{"cmd": "node", "args": ["src/main.js", "{input}", "{output}"]}\` (cmd는 node 또는 python)\n- samples/ 의 가짜 데이터로 직접 실행해서 결과가 나오는지 확인하기\n- 데이터 내용을 외부로 보내는 코드(네트워크 요청) 금지 · 결과는 결과 폴더에만 쓰기\n- README.md에 실행 방법과 결과 설명\n`;
  return { spec, samples, leaks: leakCheck(spec, datasetIds) };
}
// 문서: 사내 AI가 구조만 설명 → 자동 가리기
async function describeDoc(id, label, allValues) {
  const d = deps.datastore.get(id);
  let text = '';
  try { text = JSON.parse(fs.readFileSync(path.join(deps.companyDir, 'datastore', `chunks-${id}.json`), 'utf8')).slice(0, 8).map((c) => c.t).join('\n\n').slice(0, 6000); } catch {}
  let desc = '';
  if (deps.localAI?.chat) {
    try {
      const r = await deps.localAI.chat({
        system: '너는 보안 담당자야. 문서 내용은 절대 옮기지 말고, 개발자가 프로그램을 만들 때 필요한 "구조"만 설명해. 사람·회사·제품 이름, 숫자, 날짜, 주소는 절대 쓰지 마.',
        messages: [{ role: 'user', content: `아래 문서의 구조를 5~10줄로 설명해: 어떤 종류의 문서인지, 어떤 항목/섹션이 반복되는지, 각 항목의 형식(예: "날짜 - 담당자 - 내용"). 실제 내용은 쓰지 마.\n\n${text}` }],
        maxTokens: 500,
      });
      desc = r.text;
    } catch {}
  }
  if (!desc) desc = `(🏠 사내 AI가 꺼져 있어서 자동 설명을 못 만들었어요. 문서의 구조를 직접 적어 주세요: 어떤 항목이 있고 각 항목의 형식이 무엇인지)`;
  return `### ${label} (문서 · ${d.format.toUpperCase()}${d.textChars ? ` · ${d.textChars < 1000 ? '1천 자 미만' : `약 ${Math.round(d.textChars / 1000)}천 자`}` : ''})\n${mask(desc, allValues.concat(docNames(id)))}`;
}

// ── 개발 맡기기 ──────────────────────────────────────────────────
async function build({ projectName, spec, samples = [], datasetIds = [], agentId, force = false }) {
  // 샘플은 규칙으로 만든 가짜라 진짜 값만 검사 (CSV의 숫자·날짜가 패턴에 걸리지 않게)
  const leaks = leakCheck(`${spec}\n${projectName}`, datasetIds).concat(...samples.map((s) => leakCheck(s.content, datasetIds, { patterns: false })));
  if (leaks.length && !force) return { ok: false, code: 'LEAKS', leaks, error: `명세서에 진짜 값으로 보이는 것이 ${leaks.length}개 있어요` };
  let project;
  try { project = deps.company.findProject(projectName); } catch { project = deps.company.createProject(projectName); }
  // PR 방식이 켜져 있으면 work()가 PR 작업 폴더에서 일한다 — 명세서는 본 프로젝트에 먼저 둔다
  const dir = project.path;
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs', 'SPEC.md'), spec);
  for (const s of samples) {
    const p = path.join(dir, s.name);
    if (!p.startsWith(dir + path.sep)) continue;
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, s.content);
  }
  // 진짜 데이터가 프로젝트에 섞이지 않게: data/ 는 올리지 않음
  try { const gi = path.join(dir, '.gitignore'); const cur = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : ''; if (!cur.includes('🔒 진짜 데이터')) fs.appendFileSync(gi, '\n# 🔒 진짜 데이터·결과는 올리지 않음\ndata/\noutput/\n'); } catch {}
  await deps.company.versions.snapshot({ name: project.name, path: dir }, '🔒 비밀 없는 명세서·가짜 샘플 추가').catch(() => null);
  const b = { id: randomUUID().slice(0, 8), project: project.name, datasetIds, agentId, createdAt: Date.now(), runs: [] };
  state.builds.unshift(b);
  state.builds = state.builds.slice(0, 50);
  save();
  if (agentId) {
    deps.company.work(agentId, project.name,
      '🔒 docs/SPEC.md 명세서대로 프로그램을 만들어줘. samples/ 폴더의 데이터는 가짜야 (진짜 데이터는 CEO만 갖고 있고, 완성된 프로그램을 CEO가 진짜 파일로 직접 실행해). ' +
      '명세서의 「꼭 지킬 것」을 모두 지키고, 특히 myco-run.json과 실행 인자 {input} {output}을 꼭 만들고, 가짜 샘플로 실행해서 결과가 나오는지 확인해줘.').catch(() => {});
  }
  return { ok: true, build: b, project: project.name };
}

// ── ▶ 진짜 데이터로 실행 (내 PC에서만) ───────────────────────────
function runReal({ projectName, datasetId, buildId }) {
  const project = deps.company.findProject(projectName); // "이름#PR3"도 가능 (합치기 전 PR로 시험)
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(path.join(project.path, 'myco-run.json'), 'utf8')); } catch { throw new Error('myco-run.json이 없어요. 직원이 아직 만들고 있거나, PR을 합치기 전이에요 (🔀 PR 탭에서 합치거나 PR 폴더로 실행하세요)'); }
  const cmdName = String(cfg.cmd || '');
  const cmd = cmdName === 'node' ? deps.nodePath() : cmdName === 'python' || cmdName === 'python3' ? deps.pythonExe() : null;
  if (!cmd) throw new Error('myco-run.json의 cmd는 node 또는 python만 쓸 수 있어요');
  const input = deps.datastore.filePathOf(datasetId);
  const outDir = path.join(deps.companyDir, 'datastore', 'outputs', `${projectName.replace(/[^\p{L}\p{N}_-]/gu, '_')}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`);
  fs.mkdirSync(outDir, { recursive: true });
  const args = (Array.isArray(cfg.args) ? cfg.args : []).map((a) => String(a).replace('{input}', input).replace('{output}', outDir));
  for (const a of args) if (/[;&|`]/.test(a)) throw new Error('실행 인자에 쓸 수 없는 문자가 있어요');
  return new Promise((resolve) => {
    let log = '';
    const child = spawn(cmd, args, { cwd: project.path, env: deps.buildEnv({ ELECTRON_RUN_AS_NODE: '1', MYCO_INPUT: input, MYCO_OUTPUT: outDir }), windowsHide: true });
    const add = (b) => { log += b.toString(); if (log.length > 100000) log = log.slice(-50000); };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const timer = setTimeout(() => { try { child.kill(); } catch {} log += '\n⏱️ 10분이 지나서 멈췄어요'; }, 10 * 60 * 1000);
    child.on('error', (e) => { clearTimeout(timer); resolve(finishRun(buildId, { code: -1, log: log + e.message, outDir })); });
    child.on('close', (code) => { clearTimeout(timer); resolve(finishRun(buildId, { code, log, outDir })); });
  });
}
function finishRun(buildId, r) {
  let files = [];
  try { files = fs.readdirSync(r.outDir).slice(0, 50); } catch {}
  const run = { at: Date.now(), code: r.code, outDir: r.outDir, files, log: r.log.slice(-6000) };
  const b = state.builds.find((x) => x.id === buildId);
  if (b) { b.runs = [run, ...(b.runs || [])].slice(0, 10); save(); }
  return run;
}
// 오류를 직원에게 보낼 때: 진짜 값 가리고 CEO가 확인한 뒤
function maskedError(log, datasetIds) {
  const vals = (datasetIds || []).flatMap((id) => { try { return deps.datastore.realValues(id); } catch { return []; } });
  let t = mask(String(log || '').slice(-4000), vals);
  for (const id of datasetIds || []) { try { t = t.split(deps.datastore.filePathOf(id)).join('<입력파일>'); } catch {} }
  t = t.replace(/[A-Za-z]:\\[^\s'"]+|\/(?:home|Users)\/[^\s'"]+/g, '<경로>');
  return { text: t, leaks: leakCheck(t, datasetIds) };
}
const list = () => state.builds;

module.exports = { init, makeSpec, leakCheck, build, runReal, maskedError, mask, list };
