// 🏠 사내 AI: 내 PC의 Ollama 엔진을 관리한다 (상태 확인, 모델 받기/지우기, 그래픽카드 확인, 켜기)
// Ollama는 설치하면 백그라운드에서 돌면서 http://127.0.0.1:11434 에 API를 연다.
const { execFile, spawn } = require('child_process');
const { setLocalModels } = require('../src/pricing');

const isWin = process.platform === 'win32';
let getSettings = () => ({});
let emit = () => {};
let lastStatus = null;
const pulls = new Map(); // model -> AbortController

function init({ settings, bus }) {
  getSettings = settings;
  emit = (event, data) => bus.emit(event, data);
  publish();
}

const baseUrl = () => String(getSettings().ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const defaultModel = () => String(getSettings().localModel || '');

// 다른 모듈(src/llm, knowledge)이 쓰도록 환경변수로 알려 준다
function publish() {
  process.env.MYCO_OLLAMA_URL = baseUrl();
  process.env.MYCO_LOCAL_MODEL = defaultModel() || lastStatus?.defaultModel || '';
}

async function api(pathname, opts = {}, timeoutMs = 4000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(baseUrl() + pathname, { ...opts, signal: opts.signal || ctrl.signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  } finally {
    clearTimeout(t);
  }
}

function run(cmd, args, timeout = 6000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout) => resolve(err ? null : String(stdout).trim()));
  });
}

// 그래픽카드 확인 → 추천 모델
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
    const out = await run('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance Win32_VideoController).Name -join "; "']);
    name = out || null;
  }
  gpuCache = { name, vramGb, nvidia: !!nv, ...recommend(vramGb, !!nv) };
  return gpuCache;
}

// 그래픽카드 메모리(VRAM)에 맞는 모델. 모델 파일이 VRAM 안에 들어가야 빠르다.
function recommend(vramGb, nvidia) {
  if (nvidia && vramGb >= 20) return { recommended: 'qwen3:32b', why: 'VRAM 24GB급: 큰 모델도 GPU에서 빠르게' };
  if (nvidia && vramGb >= 14) return { recommended: 'qwen3:14b', why: 'VRAM 16GB급: 14B 모델이 GPU에 들어가요' };
  if (nvidia && vramGb >= 7) return { recommended: 'qwen3:8b', why: 'VRAM 8GB급: 8B 모델(약 5GB)이 GPU에 들어가서 빨라요' };
  if (nvidia && vramGb >= 4) return { recommended: 'qwen3:4b', why: 'VRAM이 작아서 4B 모델이 알맞아요' };
  return { recommended: 'qwen3:4b', why: '내장 그래픽/CPU로 돌아서 작은 4B 모델이 알맞아요 (느릴 수 있어요). 같은 공유기의 PC에 Ollama가 있으면 그 PC를 쓰는 게 더 빨라요' };
}

const SUGGESTED = [
  { name: 'qwen3:4b', size: '2.6GB', note: '가벼움 · 노트북/CPU' },
  { name: 'qwen3:8b', size: '5.2GB', note: 'VRAM 8GB 추천 (RTX 4060 등)' },
  { name: 'qwen3:14b', size: '9.3GB', note: 'VRAM 12~16GB' },
  { name: 'gemma3:4b', size: '3.3GB', note: '가벼움 · 다른 계열' },
];
const EMBED_MODEL = 'bge-m3'; // 지식 창고 검색용 (여러 언어, 한국어 지원)

async function installed() {
  if (!isWin) return !!(await run('ollama', ['--version']));
  return !!(await run('where', ['ollama'])) || !!(await run(process.env.LOCALAPPDATA + '\\Programs\\Ollama\\ollama.exe', ['--version']));
}

async function status() {
  publish();
  const s = { url: baseUrl(), remote: !/^(https?:\/\/)?(127\.0\.0\.1|localhost)(:|\/|$)/.test(baseUrl()), defaultModel: defaultModel(), embedModel: EMBED_MODEL, suggested: SUGGESTED, pulling: [...pulls.keys()] };
  try {
    const v = await api('/api/version');
    const tags = await api('/api/tags');
    s.running = true;
    s.version = v.version;
    s.models = (tags.models || []).map((m) => ({ name: m.name, sizeGb: +(m.size / 1e9).toFixed(1), embed: /embed|bge|minilm/i.test(m.name) }));
  } catch {
    s.running = false;
    s.models = [];
  }
  s.installed = s.running || (await installed());
  s.gpu = await gpu();
  s.hasEmbed = s.models.some((m) => m.name.startsWith(EMBED_MODEL));
  // 기본 모델이 없으면 받아 둔 첫 번째 대화 모델을 기본으로
  const chatModels = s.models.filter((m) => !m.embed).map((m) => m.name);
  if (!s.defaultModel && chatModels.length) {
    s.defaultModel = chatModels[0];
    emit('local-default', s.defaultModel); // 설정에 기본 모델로 저장
  }
  process.env.MYCO_LOCAL_MODEL = s.defaultModel || '';
  setLocalModels(chatModels);
  if (JSON.stringify(lastStatus?.models) !== JSON.stringify(s.models)) emit('models-changed');
  lastStatus = s;
  return s;
}

// 엔진이 설치는 됐는데 꺼져 있으면 켠다
async function start() {
  const exe = isWin ? (await run('where', ['ollama']))?.split('\n')[0]?.trim() || process.env.LOCALAPPDATA + '\\Programs\\Ollama\\ollama.exe' : 'ollama';
  spawn(exe, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      await api('/api/version', {}, 1000);
      return status();
    } catch {}
  }
  throw new Error('사내 AI 엔진을 켜지 못했어요. 시작 메뉴에서 Ollama를 직접 실행해 보세요.');
}

// 모델 받기: 진행 상황을 'local-pull' 이벤트로 화면에 보낸다
async function pull(model) {
  const name = String(model || '').trim();
  if (!/^[\w.\-/]+(:[\w.\-]+)?$/.test(name)) throw new Error('모델 이름이 올바르지 않아요 (예: qwen3:8b)');
  if (pulls.has(name)) throw new Error('이미 받는 중이에요');
  const ctrl = new AbortController();
  pulls.set(name, ctrl);
  emit('local-pull', { model: name, status: '시작', percent: 0 });
  try {
    const res = await fetch(baseUrl() + '/api/pull', { method: 'POST', body: JSON.stringify({ model: name, stream: true }), signal: ctrl.signal });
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
        const percent = ev.total ? Math.floor((ev.completed / ev.total) * 100) : null;
        if (Date.now() - lastSent > 400 || ev.status === 'success') {
          lastSent = Date.now();
          emit('local-pull', { model: name, status: ev.status, percent, totalGb: ev.total ? +(ev.total / 1e9).toFixed(1) : null });
        }
      }
    }
    emit('local-pull', { model: name, status: 'success', percent: 100, done: true });
    if (!getSettings().localModel && name !== EMBED_MODEL) emit('local-default', name);
    return status();
  } catch (err) {
    const msg = ctrl.signal.aborted ? '취소했어요' : /does not exist|not found|manifest/i.test(err.message) ? `"${name}" 모델을 찾을 수 없어요. 이름을 확인하세요 (ollama.com/library)` : err.message;
    emit('local-pull', { model: name, status: 'error', error: msg, done: true });
    throw new Error(msg);
  } finally {
    pulls.delete(name);
  }
}

function cancelPull(model) {
  pulls.get(model)?.abort();
  return true;
}

async function remove(model) {
  await api('/api/delete', { method: 'DELETE', body: JSON.stringify({ model }) });
  return status();
}

// 노트북에서 이 PC의 사내 AI를 쓰도록 공유 (같은 공유기 안에서만, 비밀번호 없음)
async function shareOnLan(on) {
  if (!isWin) throw new Error('Windows에서만 지원해요');
  if (on) await run('setx', ['OLLAMA_HOST', '0.0.0.0:11434']);
  else await run('reg', ['delete', 'HKCU\\Environment', '/v', 'OLLAMA_HOST', '/f']);
  const ips = Object.values(require('os').networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => `http://${i.address}:11434`);
  return { on, addresses: ips };
}

function current() {
  return lastStatus;
}

module.exports = { init, publish, status, start, pull, cancelPull, remove, gpu, shareOnLan, current, recommend, baseUrl, EMBED_MODEL };
