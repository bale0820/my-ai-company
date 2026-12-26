// 🎙️ 음성 비서 (받아쓰기): whisper.cpp를 프로그램이 직접 받아서, 녹음한 말을 내 PC에서 글자로 바꾼다.
// - 엔진: GitHub ggml-org/whisper.cpp 릴리스 (Windows CPU판 whisper-bin-x64.zip)
// - 모델: Hugging Face ggerganov/whisper.cpp 의 ggml 모델 (SHA-256 검사)
// - 녹음 파일은 받아쓰기가 끝나면 바로 지운다. 인터넷으로 음성을 보내지 않는다.
// - 말하기(TTS)는 Windows에 들어 있는 음성을 화면 쪽에서 쓴다 (설치 없음).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const llama = require('./llama-engine'); // 파일 받기(이어받기·SHA-256) 재사용

const isWin = process.platform === 'win32';
const PINNED = 'b5454';
const ASSET_RE = isWin ? /^whisper-bin-x64\.zip$/ : /^whisper-bin-ubuntu-x64\.tar\.gz$/;
const pinnedName = () => (isWin ? 'whisper-bin-x64.zip' : 'whisper-bin-ubuntu-x64.tar.gz');
const HF_REPO = 'ggerganov/whisper.cpp';
const MODELS = [
  { id: 'base', file: 'ggml-base.bin', size: '148MB', note: '빠름 · 노트북용 · 정확도 보통' },
  { id: 'small', file: 'ggml-small.bin', size: '488MB', note: '추천 · 한국어 정확도 좋음' },
  { id: 'turbo', file: 'ggml-large-v3-turbo-q5_0.bin', size: '574MB', note: '가장 정확 · 조금 느림' },
];

let ROOT = null;
let MODEL_DIR = null;
let HF = 'https://huggingface.co';
let GH_API = 'https://api.github.com';
let emit = () => {};
const jobs = new Map();

function init({ userDataDir, bus, hfBase, ghApi }) {
  ROOT = path.join(userDataDir, 'engines', 'whisper');
  MODEL_DIR = path.join(userDataDir, 'models', 'whisper');
  fs.mkdirSync(ROOT, { recursive: true });
  fs.mkdirSync(MODEL_DIR, { recursive: true });
  if (bus) emit = (e, d) => bus.emit(e, d);
  if (hfBase) HF = hfBase;
  if (ghApi) GH_API = ghApi;
}
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const engineInfo = () => readJson(path.join(ROOT, 'current.json'), null);
const progress = (id, d) => emit('voice-pull', { model: id, ...d });

function findFile(dir, names) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isFile() && names.includes(ent.name)) return p;
    if (ent.isDirectory()) { const f = findFile(p, names); if (f) return f; }
  }
  return null;
}

async function latestRelease() {
  try {
    const res = await fetch(`${GH_API}/repos/ggml-org/whisper.cpp/releases?per_page=15`, { headers: { 'User-Agent': 'my-ai-company', Accept: 'application/vnd.github+json' } });
    if (res.ok) {
      for (const rel of await res.json()) {
        const a = (rel.assets || []).find((x) => ASSET_RE.test(x.name));
        if (a) return { tag: rel.tag_name, url: a.browser_download_url, size: a.size, sha256: String(a.digest || '').replace(/^sha256:/, '') || null };
      }
    }
  } catch {}
  return { tag: PINNED, url: `https://github.com/ggml-org/whisper.cpp/releases/download/${PINNED}/${pinnedName()}`, size: null, sha256: null };
}

async function installEngine() {
  if (jobs.has('engine')) throw new Error('받아쓰기 엔진을 받는 중이에요');
  const ctrl = new AbortController();
  jobs.set('engine', ctrl);
  try {
    progress('engine', { status: '엔진 찾는 중', percent: 0 });
    const rel = await latestRelease();
    const dir = path.join(ROOT, rel.tag);
    const names = isWin ? ['whisper-cli.exe', 'main.exe'] : ['whisper-cli'];
    let exe = fs.existsSync(dir) ? findFile(dir, names) : null;
    if (!exe) {
      const archive = path.join(ROOT, path.basename(new URL(rel.url).pathname));
      await llama._download(rel.url, archive, { id: 'engine', sha256: rel.sha256, size: rel.size, signal: ctrl.signal, onProgress: (d) => progress('engine', d) });
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      if (archive.endsWith('.zip')) {
        const AdmZip = require('adm-zip');
        const zip = new AdmZip(archive);
        for (const e of zip.getEntries()) if (!path.resolve(dir, e.entryName).startsWith(path.resolve(dir) + path.sep)) throw new Error('엔진 압축 파일이 이상해요');
        zip.extractAllTo(dir, true);
      } else {
        await require('tar').x({ file: archive, cwd: dir, filter: (p) => !p.split(/[\\/]/).includes('..') });
      }
      fs.rmSync(archive, { force: true });
      exe = findFile(dir, names);
      if (!exe) throw new Error('받아쓰기 엔진 파일(whisper-cli)을 찾지 못했어요');
      if (!isWin) fs.chmodSync(exe, 0o755);
    }
    for (const d of fs.readdirSync(ROOT)) if (d !== rel.tag && /^b\d+$|^v[\d.]+$/.test(d)) fs.rmSync(path.join(ROOT, d), { recursive: true, force: true });
    fs.writeFileSync(path.join(ROOT, 'current.json'), JSON.stringify({ tag: rel.tag, exe, verified: !!rel.sha256 }));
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

async function pullModel(id) {
  const spec = MODELS.find((m) => m.id === id);
  if (!spec) throw new Error('없는 받아쓰기 모델이에요');
  if (jobs.has(id)) throw new Error('이미 받는 중이에요');
  const ctrl = new AbortController();
  jobs.set(id, ctrl);
  try {
    if (!engineInfo()) await installEngine();
    progress(id, { status: '파일 정보 확인', percent: 0 });
    let meta = null;
    try {
      const r = await fetch(`${HF}/api/models/${HF_REPO}/tree/main`, { headers: { 'User-Agent': 'my-ai-company' }, signal: ctrl.signal });
      if (r.ok) meta = (await r.json()).find((f) => f.path === spec.file) || false;
    } catch {}
    if (meta === false) throw new Error(`Hugging Face에 ${spec.file} 파일이 없어요`);
    const dest = path.join(MODEL_DIR, spec.file);
    await llama._download(`${HF}/${HF_REPO}/resolve/main/${spec.file}`, dest, { id, sha256: meta?.lfs?.oid || null, size: meta?.lfs?.size || null, signal: ctrl.signal, onProgress: (d) => progress(id, d) });
    progress(id, { status: 'success', percent: 100, done: true });
    emit('voice-default', id);
    return status();
  } catch (err) {
    const msg = ctrl.signal.aborted ? '취소했어요' : err.message;
    progress(id, { status: 'error', error: msg, done: true });
    throw new Error(msg);
  } finally {
    jobs.delete(id);
  }
}
function cancel(id) { jobs.get(id)?.abort(); return true; }

function installedModels() {
  return MODELS.filter((m) => fs.existsSync(path.join(MODEL_DIR, m.file))).map((m) => m.id);
}
function removeModel(id) {
  const m = MODELS.find((x) => x.id === id);
  if (m) fs.rmSync(path.join(MODEL_DIR, m.file), { force: true });
  return status();
}

function status() {
  const eng = engineInfo();
  return { engine: eng ? { tag: eng.tag, verified: eng.verified } : null, models: MODELS, installed: installedModels(), jobs: [...jobs.keys()] };
}

/**
 * 녹음(16kHz 모노 WAV)을 글자로 바꾼다.
 * @param {Uint8Array} wav
 * @param {string} modelId  base | small | turbo (없으면 받아 둔 것 중 가장 좋은 것)
 */
async function transcribe(wav, modelId) {
  const eng = engineInfo();
  if (!eng || !fs.existsSync(eng.exe)) throw new Error('받아쓰기 엔진이 없어요. ⚙️ 설정 → 🎙️ 음성 비서에서 모델을 받아 주세요.');
  const have = installedModels();
  const id = have.includes(modelId) ? modelId : ['small', 'turbo', 'base'].find((x) => have.includes(x));
  if (!id) throw new Error('받아쓰기 모델이 없어요. ⚙️ 설정 → 🎙️ 음성 비서에서 받아 주세요.');
  const buf = Buffer.from(wav);
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('녹음 형식이 올바르지 않아요');
  if (buf.length > 25 * 1024 * 1024) throw new Error('녹음이 너무 길어요 (약 10분 이내)');
  const tmp = path.join(os.tmpdir(), `myco-voice-${crypto.randomBytes(6).toString('hex')}.wav`);
  fs.writeFileSync(tmp, buf);
  const model = path.join(MODEL_DIR, MODELS.find((m) => m.id === id).file);
  const threads = String(Math.max(2, Math.min(8, os.cpus().length - 1)));
  const env = { ...process.env };
  if (!isWin) env.LD_LIBRARY_PATH = path.dirname(eng.exe) + (env.LD_LIBRARY_PATH ? ':' + env.LD_LIBRARY_PATH : '');
  const t0 = Date.now();
  try {
    const out = await new Promise((resolve, reject) => {
      execFile(eng.exe, ['-m', model, '-f', tmp, '-l', 'ko', '-nt', '-np', '-t', threads], { cwd: path.dirname(eng.exe), env, timeout: 180000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          if (err.code === 3221225781 || err.code === -1073741515) return reject(new Error('받아쓰기 엔진에 필요한 Microsoft Visual C++ 런타임이 없어요. ⚙️ 설정 → 🏠 사내 AI의 런타임 설치를 눌러 주세요.'));
          return reject(new Error('받아쓰기 실패: ' + String(stderr || err.message).trim().split('\n').slice(-2).join(' ')));
        }
        resolve(String(stdout));
      });
    });
    // [BLANK_AUDIO], (음악) 같은 표시는 빼고 글자만
    const text = out.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
    return { text, model: id, ms: Date.now() - t0 };
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

module.exports = { init, status, installEngine, pullModel, cancel, removeModel, transcribe, MODELS };
