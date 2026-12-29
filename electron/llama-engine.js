// 🧩 내장 사내 AI 엔진: llama.cpp의 llama-server를 프로그램이 직접 받아서 실행한다 (Ollama 설치 불필요).
// - 엔진: GitHub ggml-org/llama.cpp 릴리스의 Vulkan판 (NVIDIA·AMD·Intel 그래픽 모두 지원, 약 40MB)
// - 모델: Hugging Face의 GGUF 파일 (이어받기 + SHA-256 검사)
// - 실행: 대화용 서버 1개 + (지식 창고용) 임베딩 서버 1개. 프로그램이 꺼질 때 같이 끈다.
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const isWin = process.platform === 'win32';
const PINNED = 'b12387'; // GitHub API를 못 쓸 때 쓰는 검증된 빌드
const ASSET_RE = isWin ? /^llama-b\d+-bin-win-vulkan-x64\.zip$/ : /^llama-b\d+-bin-ubuntu-x64\.tar\.gz$/;
const pinnedAsset = (tag) => `llama-${tag}-bin-${isWin ? 'win-vulkan-x64.zip' : 'ubuntu-x64.tar.gz'}`;

const CATALOG = [
  { id: 'qwen3-4b', label: 'Qwen3 4B', repo: 'Qwen/Qwen3-4B-GGUF', file: 'Qwen3-4B-Q4_K_M.gguf', size: '2.5GB', note: '가벼움 · 노트북 / 내장 그래픽' },
  { id: 'qwen3-8b', label: 'Qwen3 8B', repo: 'Qwen/Qwen3-8B-GGUF', file: 'Qwen3-8B-Q4_K_M.gguf', size: '5.0GB', note: 'VRAM 8GB 추천 (RTX 4060 등)' },
  { id: 'qwen3-14b', label: 'Qwen3 14B', repo: 'Qwen/Qwen3-14B-GGUF', file: 'Qwen3-14B-Q4_K_M.gguf', size: '9.0GB', note: 'VRAM 12~16GB' },
  // 💻 코딩 전용 (파일을 직접 고치는 💻 코딩 사내 AI 직원용 · 대화 길이 넉넉히)
  { id: 'qwen2.5-coder-7b', label: '💻 Qwen2.5-Coder 7B', repo: 'Qwen/Qwen2.5-Coder-7B-Instruct-GGUF', file: 'qwen2.5-coder-7b-instruct-q4_k_m.gguf', size: '4.7GB', note: '코딩 전용 · VRAM 8GB (RTX 4060)', coder: true, ctx: 16384 },
  { id: 'qwen3-coder-30b', label: '💻 Qwen3-Coder 30B-A3B', repo: 'lmstudio-community/Qwen3-Coder-30B-A3B-Instruct-GGUF', file: 'Qwen3-Coder-30B-A3B-Instruct-Q4_K_M.gguf', size: '18.6GB', note: '코딩 전용 · 램 32GB 노트북 (그래픽카드 없어도 돌아감, MoE라 빠른 편)', coder: true, ctx: 16384 },
];
const EMBED = { id: 'bge-m3', label: 'BGE-M3 (지식 창고 검색)', repo: 'gpustack/bge-m3-GGUF', file: 'bge-m3-Q8_0.gguf', size: '0.6GB', embed: true };

let ROOT = null; // userData/engines/llama
let MODELS = null; // userData/models
let HF = 'https://huggingface.co'; // 테스트에서 바꿀 수 있게
let GH_API = 'https://api.github.com';
let emit = () => {};
let getOpts = () => ({ share: false, shareKey: '' });

const jobs = new Map(); // id -> AbortController (엔진/모델 받기)
const servers = { chat: null, embed: null }; // { proc, port, modelId, gpu, logs }
let starting = { chat: null, embed: null }; // 시작 중인 Promise (동시에 두 번 켜지 않게)

function init({ userDataDir, bus, options, hfBase, ghApi }) {
  ROOT = path.join(userDataDir, 'engines', 'llama');
  MODELS = path.join(userDataDir, 'models');
  fs.mkdirSync(ROOT, { recursive: true });
  fs.mkdirSync(MODELS, { recursive: true });
  if (bus) emit = (ev, d) => bus.emit(ev, d);
  if (options) getOpts = options;
  if (hfBase) HF = hfBase;
  if (ghApi) GH_API = ghApi;
}

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2));
const engineInfo = () => readJson(path.join(ROOT, 'current.json'), null);
const modelIndex = () => readJson(path.join(MODELS, 'index.json'), []);
const saveIndex = (list) => writeJson(path.join(MODELS, 'index.json'), list);

function progress(id, data) {
  emit('local-pull', { model: id, ...data });
}

// ── 파일 받기 (진행률, 이어받기, SHA-256 검사) ─────────────────────
async function download(url, dest, { id, sha256, size, signal, headers = {}, onProgress }) {
  const part = dest + '.part';
  let start = 0;
  const hash = crypto.createHash('sha256');
  if (fs.existsSync(part)) {
    start = fs.statSync(part).size;
    if (size && start >= size) { fs.rmSync(part); start = 0; }
    else if (start) await new Promise((res, rej) => fs.createReadStream(part).on('data', (c) => hash.update(c)).on('end', res).on('error', rej));
  }
  const res = await fetch(url, { headers: { 'User-Agent': 'my-ai-company', ...headers, ...(start ? { Range: `bytes=${start}-` } : {}) }, signal, redirect: 'follow' });
  if (!res.ok) throw new Error(`다운로드 실패 (HTTP ${res.status})`);
  if (start && res.status !== 206) {
    // 서버가 이어받기를 지원하지 않음 → 처음부터
    await res.body?.cancel().catch(() => {});
    fs.rmSync(part, { force: true });
    return download(url, dest, { id, sha256, size, signal, headers, onProgress });
  }
  const total = size || (start + Number(res.headers.get('content-length') || 0)) || null;
  const out = fs.createWriteStream(part, { flags: start ? 'a' : 'w' });
  let done = start;
  let last = 0;
  try {
    for await (const chunk of res.body) {
      const buf = Buffer.from(chunk);
      hash.update(buf);
      if (!out.write(buf)) await new Promise((r) => out.once('drain', r));
      done += buf.length;
      if (Date.now() - last > 400) {
        last = Date.now();
        (onProgress || ((d) => progress(id, d)))({ status: '받는 중', percent: total ? Math.floor((done / total) * 100) : null, totalGb: total ? +(total / 1e9).toFixed(2) : null });
      }
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
  const digest = hash.digest('hex');
  if (sha256 && digest !== sha256.toLowerCase()) {
    fs.rmSync(part, { force: true });
    throw new Error('받은 파일이 손상됐어요 (SHA-256 불일치). 다시 받아 주세요.');
  }
  fs.renameSync(part, dest);
  return { sha256: digest, bytes: done };
}

// ── 엔진 받기 ────────────────────────────────────────────────────
async function latestRelease() {
  try {
    const res = await fetch(`${GH_API}/repos/ggml-org/llama.cpp/releases?per_page=15`, { headers: { 'User-Agent': 'my-ai-company', Accept: 'application/vnd.github+json' } });
    if (res.ok) {
      for (const rel of await res.json()) {
        const a = (rel.assets || []).find((x) => ASSET_RE.test(x.name));
        if (a) return { tag: rel.tag_name, url: a.browser_download_url, size: a.size, sha256: String(a.digest || '').replace(/^sha256:/, '') || null };
      }
    }
  } catch {}
  // GitHub API 한도 초과 등 → 고정 빌드
  return { tag: PINNED, url: `https://github.com/ggml-org/llama.cpp/releases/download/${PINNED}/${pinnedAsset(PINNED)}`, size: null, sha256: null };
}

function findFile(dir, name) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isFile() && ent.name === name) return p;
    if (ent.isDirectory()) { const f = findFile(p, name); if (f) return f; }
  }
  return null;
}

async function extract(archive, dir) {
  fs.mkdirSync(dir, { recursive: true });
  if (archive.endsWith('.zip')) {
    const AdmZip = require('adm-zip');
    const zip = new AdmZip(archive);
    for (const e of zip.getEntries()) {
      const target = path.resolve(dir, e.entryName);
      if (!target.startsWith(path.resolve(dir) + path.sep)) throw new Error('엔진 압축 파일이 이상해요 (경로 오류)');
    }
    zip.extractAllTo(dir, true);
  } else {
    await require('tar').x({ file: archive, cwd: dir, filter: (p) => !p.split(/[\\/]/).includes('..') });
  }
}

async function installEngine() {
  if (jobs.has('engine')) throw new Error('엔진을 받는 중이에요');
  const ctrl = new AbortController();
  jobs.set('engine', ctrl);
  try {
    progress('engine', { status: '엔진 찾는 중', percent: 0 });
    const rel = await latestRelease();
    const dir = path.join(ROOT, rel.tag);
    const exeName = isWin ? 'llama-server.exe' : 'llama-server';
    let exe = fs.existsSync(dir) ? findFile(dir, exeName) : null;
    if (!exe) {
      const archive = path.join(ROOT, path.basename(new URL(rel.url).pathname));
      await download(rel.url, archive, { id: 'engine', sha256: rel.sha256, size: rel.size, signal: ctrl.signal });
      progress('engine', { status: '압축 푸는 중', percent: 100 });
      fs.rmSync(dir, { recursive: true, force: true });
      await extract(archive, dir);
      fs.rmSync(archive, { force: true });
      exe = findFile(dir, exeName);
      if (!exe) throw new Error('엔진 파일(llama-server)을 찾지 못했어요');
      if (!isWin) fs.chmodSync(exe, 0o755);
    }
    // 예전 버전 정리
    for (const d of fs.readdirSync(ROOT)) if (d !== rel.tag && /^b\d+$/.test(d)) fs.rmSync(path.join(ROOT, d), { recursive: true, force: true });
    writeJson(path.join(ROOT, 'current.json'), { tag: rel.tag, exe, verified: !!rel.sha256, installedAt: Date.now() });
    progress('engine', { status: 'success', percent: 100, done: true });
    return engineInfo();
  } catch (err) {
    const msg = ctrl.signal.aborted ? '취소했어요' : err.message;
    progress('engine', { status: 'error', error: msg, done: true });
    throw new Error(msg);
  } finally {
    jobs.delete('engine');
  }
}

// ── 모델 받기 ────────────────────────────────────────────────────
// "작성자/저장소/파일.gguf" 또는 Hugging Face 주소도 받는다
function parseModelRef(ref) {
  const known = [...CATALOG, EMBED].find((m) => m.id === ref);
  if (known) return known;
  const s = String(ref || '').trim();
  const m = s.match(/^(?:https:\/\/huggingface\.co\/)?([\w.-]+\/[\w.-]+)\/(?:(?:resolve|blob)\/main\/)?([\w.\-/]+\.gguf)$/i);
  if (!m) throw new Error('모델 형식: 작성자/저장소/파일.gguf (예: Qwen/Qwen3-8B-GGUF/Qwen3-8B-Q4_K_M.gguf) 또는 Hugging Face 주소');
  const file = m[2];
  return { id: path.basename(file, '.gguf').toLowerCase(), label: path.basename(file, '.gguf'), repo: m[1], file, embed: /embed|bge|e5-|gte-|minilm/i.test(file) };
}

async function pullModel(ref) {
  const spec = parseModelRef(ref);
  if (jobs.has(spec.id)) throw new Error('이미 받는 중이에요');
  const ctrl = new AbortController();
  jobs.set(spec.id, ctrl);
  try {
    if (!engineInfo()) await installEngine(); // 엔진이 없으면 같이 받는다
    progress(spec.id, { status: '파일 정보 확인', percent: 0 });
    let meta = null; // null = 정보를 못 가져옴 (검사 없이 받기), false = 파일 없음
    let noRepo = false;
    try {
      const r = await fetch(`${HF}/api/models/${spec.repo}/tree/main?recursive=true`, { headers: { 'User-Agent': 'my-ai-company' }, signal: ctrl.signal });
      if (r.status === 404 || r.status === 401) noRepo = true;
      else if (r.ok) meta = (await r.json()).find((f) => f.path === spec.file) || false;
    } catch {}
    if (noRepo) throw new Error(`Hugging Face에 "${spec.repo}" 저장소가 없어요 (또는 로그인이 필요한 비공개 모델)`);
    if (meta === false) throw new Error(`"${spec.repo}"에 ${spec.file} 파일이 없어요`);
    const dest = path.join(MODELS, path.basename(spec.file));
    const url = `${HF}/${spec.repo}/resolve/main/${spec.file}`;
    const r = await download(url, dest, { id: spec.id, sha256: meta?.lfs?.oid || null, size: meta?.lfs?.size || meta?.size || null, signal: ctrl.signal });
    const list = modelIndex().filter((m) => m.id !== spec.id);
    list.push({ id: spec.id, label: spec.label, repo: spec.repo, file: path.basename(spec.file), bytes: r.bytes, sha256: r.sha256, embed: !!spec.embed, verified: !!meta?.lfs?.oid, addedAt: Date.now() });
    saveIndex(list);
    progress(spec.id, { status: 'success', percent: 100, done: true });
    if (!spec.embed) emit('local-default', spec.id);
    return spec.id;
  } catch (err) {
    const msg = ctrl.signal.aborted ? '취소했어요' : err.message;
    progress(spec.id, { status: 'error', error: msg, done: true });
    throw new Error(msg);
  } finally {
    jobs.delete(spec.id);
  }
}

// 📥 내 PC의 GGUF 파일 불러오기 (직접 학습한 모델 — 인터넷에 올리지 않고)
async function importModel(filePath, label) {
  const fd = fs.openSync(filePath, 'r');
  const head = Buffer.alloc(4);
  fs.readSync(fd, head, 0, 4, 0);
  fs.closeSync(fd);
  if (head.toString('latin1') !== 'GGUF') throw new Error('GGUF 모델 파일이 아니에요');
  const base = String(label || path.basename(filePath, '.gguf')).replace(/[^\w.\-가-힣]+/g, '-').slice(0, 60) || 'my-model';
  const id = ('my-' + base).toLowerCase();
  const file = `${id}.gguf`;
  const dest = path.join(MODELS, file);
  if (servers.chat?.modelId === id) await stop('chat');
  await fs.promises.copyFile(filePath, dest);
  const hash = require('crypto').createHash('sha256');
  await new Promise((res, rej) => fs.createReadStream(dest).on('data', (b) => hash.update(b)).on('end', res).on('error', rej));
  const list = modelIndex().filter((m) => m.id !== id);
  list.push({ id, label: base, repo: '(내 PC)', file, bytes: fs.statSync(dest).size, sha256: hash.digest('hex'), embed: false, verified: false, local: true, addedAt: Date.now() });
  saveIndex(list);
  return id;
}

function cancel(id) {
  jobs.get(id)?.abort();
  return true;
}

async function removeModel(id) {
  const m = modelIndex().find((x) => x.id === id);
  if (!m) throw new Error('없는 모델이에요');
  for (const k of ['chat', 'embed']) if (servers[k]?.modelId === id) await stop(k);
  fs.rmSync(path.join(MODELS, m.file), { force: true });
  saveIndex(modelIndex().filter((x) => x.id !== id));
  return true;
}

// ── 서버 실행 ────────────────────────────────────────────────────
function freePort(preferred) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => { const t = net.createServer(); t.listen(0, '127.0.0.1', () => { const p = t.address().port; t.close(() => resolve(p)); }); });
    s.listen(preferred, '127.0.0.1', () => s.close(() => resolve(preferred)));
  });
}

async function waitHealthy(port, proc, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (proc.exitCode !== null) return false;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`);
      if (r.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

async function launch(kind, model, { gpu }) {
  const eng = engineInfo();
  if (!eng || !fs.existsSync(eng.exe)) throw new Error('사내 AI 엔진이 없어요. ⚙️ 설정 → 🏠 사내 AI에서 모델을 받으면 엔진도 같이 받아요.');
  const opts = getOpts();
  const shared = kind === 'chat' && opts.share && opts.shareKey;
  const port = await freePort(kind === 'chat' ? 11435 : 11436);
  const args = ['-m', path.join(MODELS, model.file), '--host', shared ? '0.0.0.0' : '127.0.0.1', '--port', String(port), '-c', String((CATALOG.find((c) => c.id === model.id) || model).ctx || 8192), '-ngl', gpu ? '99' : '0'];
  if (kind === 'chat') args.push('--jinja');
  else args.push('--embedding', '--pooling', 'cls');
  if (shared) args.push('--api-key', opts.shareKey);
  const logs = [];
  const proc = spawn(eng.exe, args, { cwd: path.dirname(eng.exe), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const keep = (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) { logs.push(l); if (logs.length > 80) logs.shift(); } };
  proc.stdout.on('data', keep);
  proc.stderr.on('data', keep);
  const ok = await waitHealthy(port, proc, 180000);
  if (!ok) {
    try { proc.kill(); } catch {}
    const code = proc.exitCode;
    // 0xC0000135 = 필요한 DLL(Visual C++ 런타임) 없음
    if (code === 3221225781 || code === -1073741515) {
      const e = new Error('사내 AI 엔진에 필요한 Microsoft Visual C++ 런타임이 없어요. ⚙️ 설정 → 🏠 사내 AI → [런타임 설치]를 누른 뒤 다시 시도하세요.');
      e.vcredist = true;
      throw e;
    }
    const tail = logs.slice(-6).join('\n');
    const e = new Error(`사내 AI 엔진을 켜지 못했어요${tail ? ':\n' + tail : ''}`);
    e.gpuMaybe = gpu;
    throw e;
  }
  proc.on('exit', () => { if (servers[kind]?.proc === proc) { servers[kind] = null; emit('local-engine', status()); } });
  servers[kind] = { proc, port, modelId: model.id, gpu, logs, shared: !!shared };
  emit('local-engine', status());
  return servers[kind];
}

// 원하는 모델로 서버가 켜져 있게 한다 (다른 모델이면 바꿔서 다시 켠다). 그래픽카드로 실패하면 CPU로 다시.
async function ensure(kind, modelId) {
  const list = modelIndex();
  const model = list.find((m) => m.id === modelId) || (kind === 'embed' ? list.find((m) => m.embed) : null);
  if (!model) throw new Error(`사내 AI 모델 "${modelId}"을 아직 받지 않았어요. ⚙️ 설정 → 🏠 사내 AI에서 받아 주세요.`);
  const cur = servers[kind];
  if (cur && cur.modelId === model.id && cur.proc.exitCode === null) return cur;
  if (starting[kind]) { await starting[kind].catch(() => {}); return ensure(kind, modelId); }
  starting[kind] = (async () => {
    if (cur) await stop(kind);
    try {
      return await launch(kind, model, { gpu: true });
    } catch (err) {
      if (!err.gpuMaybe) throw err;
      return launch(kind, model, { gpu: false }); // 그래픽카드 메모리 부족 등 → CPU로
    }
  })();
  try {
    return await starting[kind];
  } finally {
    starting[kind] = null;
  }
}

function stop(kind) {
  const s = servers[kind];
  servers[kind] = null;
  if (!s) return Promise.resolve();
  return new Promise((resolve) => {
    s.proc.once('exit', resolve);
    try { s.proc.kill(); } catch { resolve(); }
    setTimeout(resolve, 3000);
  });
}
function stopAll() {
  for (const k of ['chat', 'embed']) { try { servers[k]?.proc.kill(); } catch {} servers[k] = null; }
}

// ── API ─────────────────────────────────────────────────────────
async function chat({ modelId, system, messages, maxTokens }) {
  const s = await ensure('chat', modelId);
  const headers = { 'Content-Type': 'application/json' };
  if (s.shared) headers.Authorization = 'Bearer ' + getOpts().shareKey;
  const res = await fetch(`http://127.0.0.1:${s.port}/v1/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      messages: [{ role: 'system', content: system }, ...messages],
      max_tokens: maxTokens,
      temperature: 0.7,
      chat_template_kwargs: { enable_thinking: false }, // Qwen3의 "생각" 단계 끄기 (빠르게)
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error('사내 AI 오류: ' + (data.error?.message || res.status));
  const text = String(data.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  return { text, usage: { input: data.usage?.prompt_tokens || 0, output: data.usage?.completion_tokens || 0 }, model: 'local:' + modelId };
}

// 💻 도구 호출(tool_calls)을 쓰는 대화 — 코딩 사내 AI 직원용
async function chatTools({ modelId, messages, tools, maxTokens = 2048, signal }) {
  const s = await ensure('chat', modelId);
  const headers = { 'Content-Type': 'application/json' };
  if (s.shared) headers.Authorization = 'Bearer ' + getOpts().shareKey;
  const res = await fetch(`http://127.0.0.1:${s.port}/v1/chat/completions`, {
    method: 'POST', headers, signal,
    body: JSON.stringify({ messages, tools, tool_choice: 'auto', max_tokens: maxTokens, temperature: 0.3, chat_template_kwargs: { enable_thinking: false } }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error('사내 AI 오류: ' + (data.error?.message || res.status));
  return { message: data.choices?.[0]?.message || {}, usage: { input: data.usage?.prompt_tokens || 0, output: data.usage?.completion_tokens || 0 } };
}

async function embed(texts) {
  const model = modelIndex().find((m) => m.embed);
  if (!model || !engineInfo()) return null;
  try {
    const s = await ensure('embed', model.id);
    const res = await fetch(`http://127.0.0.1:${s.port}/v1/embeddings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ input: texts }) });
    if (!res.ok) return null;
    const data = await res.json();
    return (data.data || []).sort((a, b) => a.index - b.index).map((d) => d.embedding);
  } catch {
    return null;
  }
}

function status() {
  const eng = engineInfo();
  const list = modelIndex();
  const srv = (k) => servers[k] && { modelId: servers[k].modelId, port: servers[k].port, gpu: servers[k].gpu, shared: servers[k].shared };
  return {
    engine: eng ? { tag: eng.tag, verified: eng.verified, ok: fs.existsSync(eng.exe) } : null,
    models: list.filter((m) => fs.existsSync(path.join(MODELS, m.file))).map((m) => ({ id: m.id, label: m.label, sizeGb: +(m.bytes / 1e9).toFixed(1), embed: m.embed, verified: m.verified })),
    catalog: CATALOG,
    embedSpec: EMBED,
    running: { chat: srv('chat'), embed: srv('embed') },
    jobs: [...jobs.keys()],
  };
}

function lastLogs(kind = 'chat') {
  return servers[kind]?.logs.slice(-30) || [];
}

module.exports = { init, status, installEngine, pullModel, importModel, chatTools, removeModel, cancel, chat, embed, ensure, stop, stopAll, lastLogs, parseModelRef, CATALOG, EMBED, _download: download };
