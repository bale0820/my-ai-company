// 🏠 사내 AI: 엔진 세 가지를 같은 방식으로 쓰게 해 주는 창구
//   builtin : 🧩 내장 엔진 (llama.cpp, 프로그램이 직접 받아서 실행) — 기본값, 따로 설치할 것 없음
//   ollama  : 🦙 PC에 설치한 Ollama
//   remote  : 💻 같은 공유기에 있는 다른 PC의 My AI Company (그 PC에서 "공유"를 켠 경우)
const os = require('os');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const { setLocalModels } = require('../src/pricing');
const llama = require('./llama-engine');

const isWin = process.platform === 'win32';
let getSettings = () => ({});
let saveSettings = () => {};
let emit = () => {};
let lastStatus = null;
let lastModelsKey = '';
const pulls = new Map(); // Ollama 받기 (model -> AbortController)

function init({ settings, setSettings, bus, userDataDir }) {
  getSettings = settings;
  if (setSettings) saveSettings = setSettings;
  emit = (event, data) => bus.emit(event, data);
  llama.init({ userDataDir, bus, options: () => ({ share: !!getSettings().localShare, shareKey: getSettings().localShareKey || '' }) });
  publish();
}

const engine = () => getSettings().localEngine || 'builtin';
const ollamaUrl = () => String(getSettings().ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const remoteUrl = () => String(getSettings().remoteUrl || '').replace(/\/+$/, '');

function defaultModel() {
  return String(getSettings().localModel || lastStatus?.defaultModel || '');
}
// 다른 모듈이 "사내 AI를 쓸 수 있는지" 알도록 환경변수로 알려 준다 (자동 분배가 이걸 본다)
function publish() {
  process.env.MYCO_LOCAL_MODEL = engine() === 'remote' ? (remoteUrl() ? 'remote' : '') : defaultModel();
  process.env.MYCO_OLLAMA_URL = ollamaUrl();
}

function run(cmd, args, timeout = 6000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout) => resolve(err ? null : String(stdout).trim()));
  });
}

async function getJson(url, opts = {}, timeoutMs = 4000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...opts, signal: opts.signal || ctrl.signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error?.message || data.error || `HTTP ${res.status}`), { status: res.status });
    return data;
  } finally {
    clearTimeout(t);
  }
}

// ── 그래픽카드 확인 → 추천 모델 ─────────────────────────────────────
let gpuCache = null;
async function gpu() {
  if (gpuCache) return gpuCache;
  let name = null;
  let vramGb = 0;
  const nv = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
  if (nv) {
    const [n, mem] = nv.split('\n')[0].split(',').map((s) => s.trim());
    name = n;
    vramGb = Math.round(Number(mem) / 1024);
  } else if (isWin) {
    name = (await run('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance Win32_VideoController).Name -join "; "'])) || null;
  }
  gpuCache = { name, vramGb, nvidia: !!nv, ...recommend(vramGb, !!nv) };
  return gpuCache;
}
function recommend(vramGb, nvidia) {
  if (nvidia && vramGb >= 14) return { recommended: 'qwen3:14b', builtin: 'qwen3-14b', why: 'VRAM 16GB급: 14B 모델이 그래픽카드에 들어가요' };
  if (nvidia && vramGb >= 7) return { recommended: 'qwen3:8b', builtin: 'qwen3-8b', why: 'VRAM 8GB급: 8B 모델(약 5GB)이 그래픽카드에 들어가서 빨라요' };
  return { recommended: 'qwen3:4b', builtin: 'qwen3-4b', why: '내장 그래픽이거나 VRAM이 작아서 4B 모델이 알맞아요. 같은 공유기의 PC에 사내 AI가 있으면 그 PC를 빌려 쓰는 게 더 빨라요' };
}

// ── Ollama ──────────────────────────────────────────────────────
const OLLAMA_SUGGESTED = [
  { name: 'qwen3:4b', size: '2.6GB', note: '가벼움 · 노트북/CPU' },
  { name: 'qwen3:8b', size: '5.2GB', note: 'VRAM 8GB 추천' },
  { name: 'qwen3:14b', size: '9.3GB', note: 'VRAM 12~16GB' },
];
const OLLAMA_EMBED = 'bge-m3';

async function ollamaInstalled() {
  if (!isWin) return !!(await run('ollama', ['--version']));
  return !!(await run('where', ['ollama'])) || !!(await run(process.env.LOCALAPPDATA + '\\Programs\\Ollama\\ollama.exe', ['--version']));
}
async function ollamaStatus() {
  const s = { url: ollamaUrl(), suggested: OLLAMA_SUGGESTED, embedModel: OLLAMA_EMBED };
  try {
    const v = await getJson(ollamaUrl() + '/api/version');
    const tags = await getJson(ollamaUrl() + '/api/tags');
    s.running = true;
    s.version = v.version;
    s.models = (tags.models || []).map((m) => ({ id: m.name, label: m.name, sizeGb: +(m.size / 1e9).toFixed(1), embed: /embed|bge|minilm/i.test(m.name) }));
  } catch {
    s.running = false;
    s.models = [];
  }
  s.installed = s.running || (await ollamaInstalled());
  s.hasEmbed = s.models.some((m) => m.id.startsWith(OLLAMA_EMBED));
  return s;
}
async function ollamaChat({ tag, system, messages, maxTokens }) {
  let res;
  try {
    res = await fetch(ollamaUrl() + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: tag, stream: false, messages: [{ role: 'system', content: system }, ...messages], options: { num_predict: maxTokens, num_ctx: 8192 }, keep_alive: '15m' }),
    });
  } catch {
    throw new Error(`Ollama에 연결할 수 없어요 (${ollamaUrl()}). ⚙️ 설정 → 🏠 사내 AI에서 켜져 있는지 확인하세요.`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (/not found/i.test(data.error || '')) throw new Error(`사내 AI 모델 "${tag}"을 아직 받지 않았어요. ⚙️ 설정 → 🏠 사내 AI에서 받아 주세요.`);
    throw new Error('사내 AI 오류: ' + (data.error || res.status));
  }
  const text = String(data.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  return { text, usage: { input: data.prompt_eval_count || 0, output: data.eval_count || 0 }, model: 'local:' + tag };
}
async function ollamaEmbed(texts) {
  try {
    const d = await getJson(ollamaUrl() + '/api/embed', { method: 'POST', body: JSON.stringify({ model: OLLAMA_EMBED, input: texts }) }, 20000);
    return d.embeddings || null;
  } catch {
    return null;
  }
}
async function ollamaPull(model) {
  const name = String(model || '').trim();
  if (!/^[\w.\-/]+(:[\w.\-]+)?$/.test(name)) throw new Error('모델 이름이 올바르지 않아요 (예: qwen3:8b)');
  if (pulls.has(name)) throw new Error('이미 받는 중이에요');
  const ctrl = new AbortController();
  pulls.set(name, ctrl);
  emit('local-pull', { model: name, status: '시작', percent: 0 });
  try {
    const res = await fetch(ollamaUrl() + '/api/pull', { method: 'POST', body: JSON.stringify({ model: name, stream: true }), signal: ctrl.signal });
    if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    let buf = '';
    let lastSent = 0;
    for await (const chunk of res.body) {
      buf += Buffer.from(chunk).toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const ev = JSON.parse(line);
        if (ev.error) throw new Error(ev.error);
        if (Date.now() - lastSent > 400) {
          lastSent = Date.now();
          emit('local-pull', { model: name, status: ev.status, percent: ev.total ? Math.floor((ev.completed / ev.total) * 100) : null, totalGb: ev.total ? +(ev.total / 1e9).toFixed(1) : null });
        }
      }
    }
    emit('local-pull', { model: name, status: 'success', percent: 100, done: true });
    if (name !== OLLAMA_EMBED) emit('local-default', name);
  } catch (err) {
    const msg = ctrl.signal.aborted ? '취소했어요' : /does not exist|not found|manifest/i.test(err.message) ? `"${name}" 모델을 찾을 수 없어요 (ollama.com/library)` : err.message;
    emit('local-pull', { model: name, status: 'error', error: msg, done: true });
    throw new Error(msg);
  } finally {
    pulls.delete(name);
  }
}

// ── 다른 PC (원격) ──────────────────────────────────────────────
function remoteHeaders() {
  const h = { 'Content-Type': 'application/json' };
  if (getSettings().remoteKey) h.Authorization = 'Bearer ' + getSettings().remoteKey;
  return h;
}
async function remoteStatus() {
  if (!remoteUrl()) return { configured: false, running: false };
  try {
    const d = await getJson(remoteUrl() + '/v1/models', { headers: remoteHeaders() }, 4000);
    return { configured: true, running: true, models: (d.data || []).map((m) => m.id) };
  } catch (err) {
    return { configured: true, running: false, error: err.status === 401 ? '공유 키가 틀려요' : '연결할 수 없어요 (그 PC가 켜져 있고 공유가 켜져 있는지 확인)' };
  }
}
async function remoteChat({ system, messages, maxTokens }) {
  let res;
  try {
    res = await fetch(remoteUrl() + '/v1/chat/completions', { method: 'POST', headers: remoteHeaders(), body: JSON.stringify({ messages: [{ role: 'system', content: system }, ...messages], max_tokens: maxTokens, chat_template_kwargs: { enable_thinking: false } }) });
  } catch {
    throw new Error(`다른 PC의 사내 AI(${remoteUrl()})에 연결할 수 없어요. 그 PC가 켜져 있고 공유가 켜져 있는지 확인하세요.`);
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw new Error('다른 PC의 공유 키가 틀려요. ⚙️ 설정 → 🏠 사내 AI에서 다시 넣어 주세요.');
  if (!res.ok) throw new Error('사내 AI 오류: ' + (data.error?.message || res.status));
  const text = String(data.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  return { text, usage: { input: data.usage?.prompt_tokens || 0, output: data.usage?.completion_tokens || 0 }, model: 'local:원격 PC' };
}

// ── 공통 창구 ───────────────────────────────────────────────────
async function status() {
  const s = { engine: engine(), gpu: await gpu() };
  let chatModels = [];
  if (s.engine === 'builtin') {
    s.builtin = llama.status();
    chatModels = s.builtin.models.filter((m) => !m.embed).map((m) => m.id);
    s.hasEmbed = s.builtin.models.some((m) => m.embed);
    s.share = { on: !!getSettings().localShare, key: getSettings().localShareKey || '', addresses: lanAddresses(11435) };
  } else if (s.engine === 'ollama') {
    s.ollama = await ollamaStatus();
    chatModels = s.ollama.models.filter((m) => !m.embed).map((m) => m.id);
    s.hasEmbed = s.ollama.hasEmbed;
  } else {
    s.remote = await remoteStatus();
    s.remote.url = remoteUrl();
  }
  let def = String(getSettings().localModel || '');
  if (s.engine !== 'remote' && !chatModels.includes(def)) {
    def = chatModels[0] || '';
    if (def) saveSettings({ localModel: def }); // 기본 모델이 없거나 지워졌으면 받아 둔 첫 모델로
  }
  s.defaultModel = s.engine === 'remote' ? 'remote' : def;
  s.ready = s.engine === 'remote' ? !!s.remote.running : !!def;
  lastStatus = s;
  process.env.MYCO_LOCAL_MODEL = s.engine === 'remote' ? (s.remote.configured ? 'remote' : '') : def;
  const names = s.engine === 'remote' ? [] : chatModels;
  if (JSON.stringify(names) !== lastModelsKey) {
    lastModelsKey = JSON.stringify(names);
    setLocalModels(names);
    emit('models-changed');
  }
  return s;
}

async function chat({ tag, system, messages, maxTokens }) {
  const t = !tag || tag === 'auto' ? defaultModel() : tag;
  if (engine() === 'remote') return remoteChat({ system, messages, maxTokens });
  if (!t) throw new Error('사내 AI 기본 모델이 없어요. ⚙️ 설정 → 🏠 사내 AI에서 모델을 받아 주세요.');
  if (engine() === 'ollama') return ollamaChat({ tag: t, system, messages, maxTokens });
  return llama.chat({ modelId: t, system, messages, maxTokens });
}

async function embed(texts) {
  if (engine() === 'builtin') return llama.embed(texts);
  if (engine() === 'ollama') return ollamaEmbed(texts);
  return null; // 원격은 글자 검색만
}

async function pull(model) {
  if (engine() === 'ollama') return ollamaPull(model);
  if (engine() === 'builtin') return llama.pullModel(model);
  throw new Error('다른 PC 모드에서는 모델을 받지 않아요. 그 PC에서 받아 주세요.');
}
function cancelPull(model) {
  pulls.get(model)?.abort();
  llama.cancel(model);
  return true;
}
async function remove(model) {
  if (engine() === 'ollama') await getJson(ollamaUrl() + '/api/delete', { method: 'DELETE', body: JSON.stringify({ model }) });
  else await llama.removeModel(model);
  return status();
}

// Ollama만: 설치는 됐는데 꺼져 있으면 켠다
async function start() {
  const exe = isWin ? (await run('where', ['ollama']))?.split('\n')[0]?.trim() || process.env.LOCALAPPDATA + '\\Programs\\Ollama\\ollama.exe' : 'ollama';
  spawn(exe, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      await getJson(ollamaUrl() + '/api/version', {}, 1000);
      return status();
    } catch {}
  }
  throw new Error('Ollama를 켜지 못했어요. 시작 메뉴에서 Ollama를 직접 실행해 보세요.');
}

function lanAddresses(port) {
  return Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => `http://${i.address}:${port}`);
}

// 공유: 노트북이 이 PC의 사내 AI를 쓰게 한다 (내장 엔진은 공유 키 필수)
async function share(on) {
  const s = getSettings();
  if (engine() !== 'builtin') {
    // Ollama는 OLLAMA_HOST 환경변수로 공유 (비밀번호 없음)
    if (!isWin) throw new Error('Windows에서만 지원해요');
    if (on) await run('setx', ['OLLAMA_HOST', '0.0.0.0:11434']);
    else await run('reg', ['delete', 'HKCU\\Environment', '/v', 'OLLAMA_HOST', '/f']);
    return { on, addresses: lanAddresses(11434), key: null, restartOllama: true };
  }
  const key = s.localShareKey || crypto.randomBytes(12).toString('base64url');
  saveSettings({ localShare: !!on, localShareKey: key });
  await llama.stop('chat');
  if (on && defaultModel()) await llama.ensure('chat', defaultModel()); // 바로 켜서 노트북이 접속할 수 있게
  return { on: !!on, addresses: lanAddresses(11435), key };
}

// 프로그램 시작 시: 공유가 켜져 있으면 대화 서버를 미리 켠다
async function boot() {
  const st = await status().catch(() => null);
  if (st && engine() === 'builtin' && getSettings().localShare && st.defaultModel) llama.ensure('chat', st.defaultModel).catch(() => {});
}

function current() {
  return lastStatus;
}

module.exports = { init, boot, publish, status, chat, embed, pull, cancelPull, remove, start, share, gpu, current, recommend, installEngine: () => llama.installEngine(), stopAll: () => llama.stopAll(), engineLogs: () => llama.lastLogs('chat') };
