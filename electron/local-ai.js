// 🏠 사내 AI: 엔진 두 가지를 같은 방식으로 쓰게 해 주는 창구
//   builtin : 🧩 내장 엔진 (llama.cpp, 프로그램이 직접 받아서 실행) — 기본값, 따로 설치할 것 없음
//   remote  : 💻 같은 공유기에 있는 다른 PC의 My AI Company (그 PC에서 "공유"를 켠 경우)
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { setLocalModels } = require('../src/pricing');
const llama = require('./llama-engine');

const isWin = process.platform === 'win32';
let getSettings = () => ({});
let saveSettings = () => {};
let emit = () => {};
let lastStatus = null;
let lastModelsKey = '';

function init({ settings, setSettings, bus, userDataDir }) {
  getSettings = settings;
  if (setSettings) saveSettings = setSettings;
  emit = (event, data) => bus.emit(event, data);
  llama.init({ userDataDir, bus, options: () => ({ share: !!getSettings().localShare, shareKey: getSettings().localShareKey || '' }) });
  publish();
}

const engine = () => (getSettings().localEngine === 'remote' ? 'remote' : 'builtin');
const remoteUrl = () => String(getSettings().remoteUrl || '').replace(/\/+$/, '');

function defaultModel() {
  return String(getSettings().localModel || lastStatus?.defaultModel || '');
}
// 다른 모듈이 "사내 AI를 쓸 수 있는지" 알도록 환경변수로 알려 준다 (자동 분배가 이걸 본다)
function publish() {
  process.env.MYCO_LOCAL_MODEL = engine() === 'remote' ? (remoteUrl() ? 'remote' : '') : defaultModel();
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
  return llama.chat({ modelId: t, system, messages, maxTokens });
}

// 💻 코딩 사내 AI 직원: 도구 호출 대화
async function chatTools({ tag, messages, tools, maxTokens, signal }) {
  const t = !tag || tag === 'auto' ? defaultModel() : tag;
  if (engine() === 'remote') {
    let res;
    try { res = await fetch(remoteUrl() + '/v1/chat/completions', { method: 'POST', headers: remoteHeaders(), signal, body: JSON.stringify({ messages, tools, tool_choice: 'auto', max_tokens: maxTokens || 2048, temperature: 0.3, chat_template_kwargs: { enable_thinking: false } }) }); } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new Error(`다른 PC의 사내 AI(${remoteUrl()})에 연결할 수 없어요`);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error('사내 AI 오류: ' + (data.error?.message || res.status));
    return { message: data.choices?.[0]?.message || {}, usage: { input: data.usage?.prompt_tokens || 0, output: data.usage?.completion_tokens || 0 } };
  }
  if (!t) throw new Error('사내 AI 기본 모델이 없어요. ⚙️ 설정 → 🏠 사내 AI에서 모델을 받아 주세요.');
  return llama.chatTools({ modelId: t, messages, tools, maxTokens, signal });
}

async function embed(texts) {
  if (engine() === 'builtin') return llama.embed(texts);
  return null; // 원격은 글자 검색만
}

async function pull(model) {
  if (engine() === 'builtin') return llama.pullModel(model);
  throw new Error('다른 PC 모드에서는 모델을 받지 않아요. 그 PC에서 받아 주세요.');
}
function cancelPull(model) {
  llama.cancel(model);
  return true;
}
async function remove(model) {
  await llama.removeModel(model);
  return status();
}

function lanAddresses(port) {
  return Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => `http://${i.address}:${port}`);
}

// 공유: 노트북이 이 PC의 사내 AI를 쓰게 한다 (내장 엔진은 공유 키 필수)
async function share(on) {
  const s = getSettings();
  if (engine() !== 'builtin') throw new Error('공유는 내장 엔진에서만 할 수 있어요');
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

async function importModel(file, label) {
  if (engine() !== 'builtin') throw new Error('다른 PC 모드에서는 모델을 불러올 수 없어요');
  return llama.importModel(file, label);
}
const installedModels = () => llama.status().models.filter((m) => !m.embed);

module.exports = { init, boot, publish, status, chat, chatTools, embed, pull, importModel, installedModels, defaultModel, cancelPull, remove, share, gpu, current, recommend, stopAll: () => llama.stopAll(), engineLogs: () => llama.lastLogs('chat') };
