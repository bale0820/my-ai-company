// 🧑‍🏫 사내 AI 자동 학습 (전부 내 PC에서)
//   1) 정답 만들기: 표는 계산으로(100% 정확), 그 밖은 🧑‍🏫 선생님 모델(큰 사내 AI)이 질문+정답
//   2) 🔍 자동 검사: 정답의 숫자·낱말이 원래 자료에 있는지 → 통과 / 👀 내 확인 / 버림
//   3) 📝 시험 세트: 통과한 것 중 10%는 학습에 안 쓰고 시험용으로
//   4) 🎓 학습: WSL2에서 LoRA (Unsloth) → GGUF → 📥 불러오기
//   5) 📝 시험 점수 비교: 새 모델이 지금 모델보다 좋을 때만 교체
// 🔒 비밀 표시한 데이터는 절대 쓰지 않는다 (RAG로만). Claude·GPT도 쓰지 않는다.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { randomUUID, createHash } = require('crypto');

let deps = {}; // { companyDir, datastore, localAI: { chat, importModel, installedModels, defaultModel }, bus, getSettings, saveSettings }
let state = { items: [], evals: [], runs: [] };
let job = null; // { kind, cancel, done, total, ... }

const PASS = 0.75;
const REVIEW = 0.45;
const MAX_TEST = 100;

const file = () => path.join(deps.companyDir, 'datastore', 'qa.json');
const dir = () => { const d = path.join(deps.companyDir, 'datastore', 'training'); fs.mkdirSync(d, { recursive: true }); return d; };
function save() {
  fs.writeFileSync(file() + '.tmp', JSON.stringify(state));
  fs.renameSync(file() + '.tmp', file());
  deps.bus?.emit('trainer-changed');
}
function init(d) {
  deps = d;
  try { state = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { state = { items: [], evals: [], runs: [] }; }
  for (const k of ['items', 'evals', 'runs']) state[k] = state[k] || [];
  for (const r of state.runs) if (r.status === 'running') { r.status = 'failed'; r.error = '프로그램이 꺼져서 멈췄어요'; }
}
const progress = () => deps.bus?.emit('trainer-progress', job ? { kind: job.kind, done: job.done, total: job.total, note: job.note } : { finished: true });

// ── 🔍 자동 검사 ─────────────────────────────────────────────────
const JOSA = /(?:으로|에서|에게|까지|부터|이다|입니다|이에요|예요|이고|하고|이나|라고|은|는|이|가|을|를|의|에|와|과|도|로|만|요)$/;
const STOP = new Set(['그리고', '하지만', '있어요', '없어요', '입니다', '있습니다', '했어요', '합니다', '이에요', '예요', '해요', '정도', '경우', '관련', '내용', '자료', '대한', '위해', '때문']);
const normNum = (s) => String(s).replace(/,/g, '');
const words = (s) => (String(s).match(/[\p{L}\p{N}]{2,}/gu) || []).map((w) => w.replace(JOSA, '')).filter((w) => w.length >= 2 && !STOP.has(w));
const normQ = (q) => String(q).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
function check(q, a, source) {
  const reasons = [];
  const src = normNum(source || '');
  const srcNoSpace = src.replace(/\s+/g, '');
  if (!String(q).trim()) reasons.push('질문이 비었어요');
  if (String(a).trim().length < 1) return { score: 0, reasons: ['정답이 비었어요'] };
  if (String(a).length > 1500) reasons.push('정답이 너무 길어요');
  if (normQ(a) && normQ(a) === normQ(q)) reasons.push('질문을 그대로 반복했어요');
  const nums = (normNum(a).match(/\d+(?:\.\d+)?/g) || []).filter((n) => n.length >= 2 || Number(n) >= 10);
  const missing = nums.filter((n) => !src.includes(n));
  const ws = words(a);
  const hit = ws.filter((w) => srcNoSpace.includes(w)).length;
  let score = ws.length ? hit / ws.length : nums.length ? 1 : 0.5;
  if (missing.length) { reasons.push(`자료에 없는 숫자: ${missing.slice(0, 3).join(', ')}`); score = Math.min(score, 0.4); }
  if (ws.length && hit / ws.length < PASS) reasons.push(`자료에 없는 낱말이 많아요 (${Math.round((1 - hit / ws.length) * 100)}%)`);
  if (reasons.some((r) => /비었|반복/.test(r))) score = Math.min(score, 0.2);
  return { score: Math.round(score * 100) / 100, reasons };
}
const statusOf = (c) => (c.score >= PASS && !c.reasons.length ? 'approved' : c.score >= REVIEW ? 'pending' : 'rejected');
const splitOf = (id) => (parseInt(createHash('md5').update(id).digest('hex').slice(0, 6), 16) % 10 === 0 ? 'test' : 'train');

function addItem({ q, a, datasetId = null, source = 'me', chunk = '', status }) {
  const qn = normQ(q);
  if (!qn || state.items.some((x) => normQ(x.q) === qn && x.status !== 'rejected')) return null; // 중복
  const id = randomUUID().slice(0, 10);
  const c = source === 'calc' || source === 'me' ? { score: 1, reasons: [] } : check(q, a, chunk);
  const item = { id, q: String(q).slice(0, 500), a: String(a).slice(0, 1500), datasetId, source, check: c, status: status || (source === 'teacher' ? statusOf(c) : 'approved'), split: splitOf(id), chunk: source === 'teacher' ? String(chunk).slice(0, 2500) : undefined, createdAt: Date.now() };
  state.items.push(item);
  return item;
}

// ── 1) 정답 만들기 ───────────────────────────────────────────────
function usable(ids) {
  const all = deps.datastore.list();
  const sets = (ids?.length ? all.filter((d) => ids.includes(d.id)) : all).filter((d) => d.secret === false);
  return sets;
}
async function generate({ ids = null, perChunk = 2, maxChunks = 120, teacher = null } = {}) {
  if (job) throw new Error('다른 작업이 진행 중이에요');
  const sets = usable(ids);
  if (!sets.length) throw new Error('학습에 쓸 수 있는 데이터가 없어요. 🗄️ 데이터에서 🔒 비밀을 끈 데이터만 써요');
  const teacherModel = teacher || deps.getSettings().teacherModel || null;
  job = { kind: 'generate', cancel: false, done: 0, total: 0, added: { approved: 0, pending: 0, rejected: 0, calc: 0 } };
  try {
    for (const d of sets) for (const [q, a] of deps.datastore.deterministicPairs(d.id)) { if (addItem({ q, a, datasetId: d.id, source: 'calc' })) job.added.calc++; }
    const jobs = [];
    for (const d of sets) {
      const cs = deps.datastore.chunks(d.id);
      const step = Math.max(1, Math.ceil(cs.length / Math.max(1, Math.ceil(maxChunks / sets.length))));
      for (let i = d.kind === 'structured' ? 1 : 0; i < cs.length; i += step) jobs.push([d, cs[i].t]);
    }
    job.total = jobs.length;
    progress();
    for (const [d, chunk] of jobs) {
      if (job.cancel) break;
      job.note = d.name;
      try {
        const r = await deps.localAI.chat({
          tag: teacherModel || undefined,
          system: '너는 회사 교육 담당자야. 주어진 자료만 보고 신입 직원이 물어볼 만한 질문과 정확한 정답을 만든다. 자료에 없는 내용·숫자는 절대 쓰지 않는다. 정답은 자료의 표현을 그대로 살려 짧게 쓴다.',
          messages: [{ role: 'user', content: `아래 자료로 질문-정답 ${perChunk}개. JSON 배열만 출력: [{"q":"...","a":"..."}]\n\n${chunk.slice(0, 2500)}` }],
          maxTokens: 700,
        });
        const m = /\[[\s\S]*\]/.exec(r.text || '');
        for (const p of m ? JSON.parse(m[0]) : []) {
          if (!p?.q || !p?.a) continue;
          const it = addItem({ q: p.q, a: p.a, datasetId: d.id, source: 'teacher', chunk });
          if (it) job.added[it.status]++;
        }
      } catch {}
      job.done++;
      progress();
    }
    state.runs.unshift({ id: randomUUID().slice(0, 8), kind: 'generate', at: Date.now(), status: job.cancel ? 'cancelled' : 'done', teacher: teacherModel || '(기본 모델)', ...job.added });
    state.runs = state.runs.slice(0, 40);
    save();
    return { ...job.added, cancelled: job.cancel };
  } finally {
    job = null;
    progress();
  }
}
function cancel() { if (job) job.cancel = true; if (job?.proc) try { job.proc.kill(); } catch {} return true; }

// ── 👀 확인 대기열 ───────────────────────────────────────────────
function list({ status = null, limit = 200 } = {}) {
  const names = Object.fromEntries(deps.datastore.list().map((d) => [d.id, d.name]));
  return state.items.filter((x) => !status || x.status === status).slice(-limit).reverse().map(({ chunk, ...x }) => ({ ...x, dataset: names[x.datasetId] || (x.datasetId ? '(지운 데이터)' : '직접 입력'), chunk: status === 'pending' ? chunk : undefined }));
}
function counts() {
  const c = { approved: 0, pending: 0, rejected: 0, train: 0, test: 0 };
  for (const x of state.items) { c[x.status]++; if (x.status === 'approved') c[x.split]++; }
  return c;
}
function update(id, patch = {}) {
  const it = state.items.find((x) => x.id === id);
  if (!it) throw new Error('없는 항목이에요');
  if (patch.q !== undefined) it.q = String(patch.q).slice(0, 500);
  if (patch.a !== undefined) { it.a = String(patch.a).slice(0, 1500); it.edited = true; }
  if (patch.status && ['approved', 'pending', 'rejected'].includes(patch.status)) it.status = patch.status;
  save();
  return it;
}
function add({ q, a }) {
  const it = addItem({ q, a, source: 'me' });
  if (!it) throw new Error('비었거나 이미 있는 질문이에요');
  save();
  return it;
}
function remove(id) { state.items = state.items.filter((x) => x.id !== id); save(); return true; }
// 데이터를 지우거나 🔒 비밀로 바꾸면 그 데이터에서 나온 항목도 학습에서 뺀다
function purgeDataset(datasetId) {
  const before = state.items.length;
  state.items = state.items.filter((x) => x.datasetId !== datasetId);
  if (state.items.length !== before) save();
  return before - state.items.length;
}

// ── 내보내기 + 학습 스크립트 ─────────────────────────────────────
const SYS = '너는 우리 회사 일을 잘 아는 사내 AI 도우미야.';
function exportFiles() {
  const ok = state.items.filter((x) => x.status === 'approved');
  const line = (x) => JSON.stringify({ messages: [{ role: 'system', content: SYS }, { role: 'user', content: x.q }, { role: 'assistant', content: x.a }] });
  const train = ok.filter((x) => x.split === 'train');
  const test = ok.filter((x) => x.split === 'test');
  fs.writeFileSync(path.join(dir(), 'train.jsonl'), train.map(line).join('\n') + '\n');
  fs.writeFileSync(path.join(dir(), 'test.jsonl'), test.map(line).join('\n') + '\n');
  writeScripts();
  return { dir: dir(), train: train.length, test: test.length, command: trainCommand() };
}
const BASES = {
  '4b': 'unsloth/Qwen3-4B-unsloth-bnb-4bit',
  '8b': 'unsloth/Qwen3-8B-unsloth-bnb-4bit',
};
function writeScripts() {
  const py = `# 🎓 My AI Company — 사내 AI LoRA 학습 (Unsloth)
# train.jsonl → LoRA 학습 → out/gguf/*.gguf (q4_k_m)
# 베이스 모델: 환경변수 MYCO_BASE (기본 ${BASES['8b']})
import os, sys, glob
from unsloth import FastLanguageModel
from datasets import load_dataset
from trl import SFTTrainer, SFTConfig

BASE = os.environ.get("MYCO_BASE", "${BASES['8b']}")
EPOCHS = float(os.environ.get("MYCO_EPOCHS", "2"))
print(f"[myco] 베이스 모델: {BASE}", flush=True)
model, tok = FastLanguageModel.from_pretrained(BASE, max_seq_length=2048, load_in_4bit=True)
model = FastLanguageModel.get_peft_model(
    model, r=16, lora_alpha=16, lora_dropout=0,
    target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
    use_gradient_checkpointing="unsloth", random_state=42,
)
ds = load_dataset("json", data_files="train.jsonl", split="train")
ds = ds.map(lambda ex: {"text": tok.apply_chat_template(ex["messages"], tokenize=False)})
print(f"[myco] 학습 문제 {len(ds)}개 · {EPOCHS}회 반복", flush=True)
trainer = SFTTrainer(
    model=model, tokenizer=tok, train_dataset=ds,
    args=SFTConfig(dataset_text_field="text", per_device_train_batch_size=2, gradient_accumulation_steps=4,
                   num_train_epochs=EPOCHS, learning_rate=2e-4, logging_steps=5, optim="adamw_8bit",
                   output_dir="out/ckpt", seed=42, report_to="none"),
)
trainer.train()
print("[myco] GGUF로 변환 중 (q4_k_m)", flush=True)
model.save_pretrained_gguf("out/gguf", tok, quantization_method="q4_k_m")
files = sorted(glob.glob("out/gguf*/**/*.gguf", recursive=True) + glob.glob("out/gguf*.gguf"), key=os.path.getmtime)
print("[myco] DONE " + (files[-1] if files else ""), flush=True)
`;
  const sh = `#!/usr/bin/env bash
# 🎓 사내 AI LoRA 학습 — WSL2 Ubuntu + NVIDIA 그래픽카드
set -euo pipefail
cd "$(dirname "$0")"
command -v nvidia-smi >/dev/null || { echo "[myco] ❌ nvidia-smi가 없어요. WSL2에서 NVIDIA 그래픽카드를 못 찾았어요 (Windows NVIDIA 드라이버 최신으로)"; exit 2; }
nvidia-smi --query-gpu=name,memory.total --format=csv,noheader
VENV="$HOME/.myco-train"
if [ ! -x "$VENV/bin/python" ]; then
  echo "[myco] 처음 한 번: 학습 도구 설치 (10~20분)"
  python3 -m venv "$VENV" || { echo "[myco] ❌ python3-venv가 필요해요: sudo apt install -y python3-venv python3-pip"; exit 3; }
  "$VENV/bin/pip" install --upgrade pip
  "$VENV/bin/pip" install unsloth
fi
rm -rf out/gguf out/gguf_gguf
"$VENV/bin/python" train_lora.py
`;
  fs.writeFileSync(path.join(dir(), 'train_lora.py'), py);
  fs.writeFileSync(path.join(dir(), 'train-lora.sh'), sh.replace(/\r\n/g, '\n'), { mode: 0o755 });
}
function wslPath(p) {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(p);
  return m ? `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}` : p.replace(/\\/g, '/');
}
const trainCommand = () => `wsl bash "${wslPath(path.join(dir(), 'train-lora.sh'))}"`;

// ── 🎓 학습 실행 (WSL2) → 📥 불러오기 → 📝 시험 → 교체 ────────────
function train({ base = '8b', epochs = 2 } = {}) {
  if (job) throw new Error('다른 작업이 진행 중이에요');
  const ex = exportFiles();
  if (ex.train < 30) throw new Error(`학습 문제가 ${ex.train}개뿐이에요. 30개 이상 모이면 시작하세요 (100개 이상 추천)`);
  const run = { id: randomUUID().slice(0, 8), kind: 'train', at: Date.now(), status: 'running', base: BASES[base] ? base : '8b', train: ex.train, test: ex.test, log: '' };
  state.runs.unshift(run);
  save();
  const script = deps.scriptOverride || path.join(dir(), 'train-lora.sh'); // scriptOverride: 테스트용
  const isWin = process.platform === 'win32';
  const cmd = isWin ? 'wsl.exe' : 'bash';
  const args = isWin ? ['--', 'bash', wslPath(script)] : [script];
  job = { kind: 'train', cancel: false, done: 0, total: 0, note: '학습 준비' };
  progress();
  const env = { ...process.env, MYCO_BASE: BASES[run.base], MYCO_EPOCHS: String(Math.min(5, Math.max(1, Number(epochs) || 2))), WSLENV: 'MYCO_BASE/u:MYCO_EPOCHS/u' };
  return new Promise((resolve) => {
    let proc;
    try { proc = spawn(cmd, args, { cwd: dir(), env, windowsHide: true }); } catch (err) {
      run.status = 'failed'; run.error = 'WSL을 실행하지 못했어요: ' + err.message; job = null; save(); progress();
      return resolve(run);
    }
    job.proc = proc;
    const add = (b) => {
      const t = b.toString();
      run.log = (run.log + t).slice(-20000);
      const m = /(\d+)\/(\d+) \[/.exec(t);
      if (m) { job.done = Number(m[1]); job.total = Number(m[2]); job.note = '학습 중'; }
      const n = t.match(/\[myco\] ([^\n]+)/);
      if (n) job.note = n[1].slice(0, 80);
      progress();
    };
    proc.stdout.on('data', add);
    proc.stderr.on('data', add);
    proc.on('error', (err) => { run.log += '\n' + err.message; });
    proc.on('close', async (code) => {
      const cancelled = job?.cancel;
      job = null;
      const done = /\[myco\] DONE (\S+\.gguf)/.exec(run.log);
      if (code !== 0 || !done) {
        run.status = cancelled ? 'cancelled' : 'failed';
        run.error = cancelled ? '멈췄어요' : hint(run.log, code);
        save(); progress();
        return resolve(run);
      }
      run.status = 'trained';
      save();
      try {
        const gguf = path.isAbsolute(done[1]) ? done[1] : path.join(dir(), done[1]);
        const r = await adopt(gguf, `회사-${new Date().toISOString().slice(0, 10)}`);
        Object.assign(run, r, { status: 'done' });
      } catch (err) {
        run.status = 'failed';
        run.error = '학습은 됐지만 불러오기·시험에 실패했어요: ' + err.message;
      }
      save(); progress();
      resolve(run);
    });
  });
}
function hint(log, code) {
  if (/nvidia-smi가 없어요/.test(log)) return 'WSL2에서 NVIDIA 그래픽카드를 못 찾았어요. Windows용 NVIDIA 드라이버를 최신으로 설치하세요';
  if (/python3-venv/.test(log)) return 'WSL Ubuntu에 python3-venv가 없어요: sudo apt install -y python3-venv python3-pip';
  if (/out of memory|CUDA out of memory|OutOfMemory/i.test(log)) return '그래픽 메모리가 부족해요. 베이스 모델을 4B로 바꿔서 다시 하세요';
  if (/is not recognized|No such file|wsl.*not found|Windows Subsystem for Linux has no installed/i.test(log)) return 'WSL2 Ubuntu가 필요해요. PowerShell(관리자)에서: wsl --install -d Ubuntu';
  return `학습 도중 멈췄어요 (코드 ${code}). 아래 기록의 마지막 줄을 확인하세요`;
}

// 학습된 GGUF를 불러와서 시험 → 지금 모델보다 좋으면 교체
async function adopt(ggufPath, label) {
  const current = deps.localAI.defaultModel();
  const newId = await deps.localAI.importModel(ggufPath, label);
  const before = current ? latestEval(current) || await evaluate(current) : null;
  const after = await evaluate(newId);
  const better = !before || after.score > before.score;
  if (better) deps.saveSettings({ localModel: newId });
  return { model: newId, before: before && { model: before.model, score: before.score }, after: { model: newId, score: after.score }, adopted: better };
}
async function importAndCompare(filePath, label) {
  if (job) throw new Error('다른 작업이 진행 중이에요');
  return adopt(filePath, label || path.basename(filePath, '.gguf'));
}

// ── 📝 시험 ─────────────────────────────────────────────────────
function grade(ref, pred) {
  const R = normNum(ref), P = normNum(pred);
  const nums = (R.match(/\d+(?:\.\d+)?/g) || []).filter((n) => n.length >= 2 || Number(n) >= 10);
  if (nums.some((n) => !P.includes(n))) return false;
  const rw = words(ref);
  if (!rw.length) return true;
  const pw = new Set(words(pred));
  return rw.filter((w) => pw.has(w) || P.replace(/\s+/g, '').includes(w)).length / rw.length >= 0.5;
}
const latestEval = (model) => state.evals.find((e) => e.model === model) || null;
async function evaluate(model) {
  const tests = state.items.filter((x) => x.status === 'approved' && x.split === 'test').slice(0, MAX_TEST);
  if (tests.length < 5) throw new Error(`시험 문제가 ${tests.length}개뿐이에요 (5개 이상 필요 — 통과한 문제의 10%가 시험용으로 자동으로 빠져요)`);
  const outer = job;
  if (!outer) job = { kind: 'evaluate', cancel: false, done: 0, total: tests.length, note: model };
  let correct = 0;
  const wrong = [];
  try {
    for (const [i, t] of tests.entries()) {
      if (job?.cancel) break;
      let pred = '';
      try { pred = (await deps.localAI.chat({ tag: model, system: SYS, messages: [{ role: 'user', content: t.q }], maxTokens: 300 })).text; } catch (err) { pred = '⚠️ ' + err.message; }
      if (grade(t.a, pred)) correct++;
      else if (wrong.length < 10) wrong.push({ q: t.q, a: t.a, pred: pred.slice(0, 300) });
      if (!outer) { job.done = i + 1; progress(); }
    }
    const ev = { at: Date.now(), model, n: tests.length, correct, score: Math.round((correct / tests.length) * 1000) / 10, wrong };
    state.evals.unshift(ev);
    state.evals = state.evals.slice(0, 30);
    save();
    return ev;
  } finally {
    if (!outer) { job = null; progress(); }
  }
}

// ── 자동: 새 데이터 → 정답 만들기 · 매주 학습 ─────────────────────
async function onDataAdded(ids) {
  if (!deps.getSettings().trainAutoGenerate) return;
  const sets = usable(ids);
  if (!sets.length || job) return;
  await generate({ ids: sets.map((d) => d.id) }).catch(() => {});
}
async function weeklyTick() {
  const s = deps.getSettings();
  if (!s.trainWeekly || job) return;
  const now = new Date();
  if (now.getDay() !== 0 || now.getHours() < 1 || now.getHours() > 5) return; // 일요일 새벽 1~5시
  const last = state.runs.find((r) => r.kind === 'train');
  if (last && Date.now() - last.at < 6 * 86400000) return;
  const newSince = state.items.filter((x) => x.status === 'approved' && x.split === 'train' && (!last || x.createdAt > last.at)).length;
  if (newSince < 20) return;
  await train({ base: s.trainBase || '8b' }).catch(() => {});
}

function summary() {
  return { counts: counts(), evals: state.evals.slice(0, 10).map(({ wrong, ...e }) => ({ ...e, wrongCount: wrong?.length || 0 })), runs: state.runs.slice(0, 10).map(({ log, ...r }) => r), job: job ? { kind: job.kind, done: job.done, total: job.total, note: job.note } : null, command: trainCommand(), dir: dir() };
}
const runLog = (id) => state.runs.find((r) => r.id === id)?.log || '';
const evalDetail = (i = 0) => state.evals[i] || null;

module.exports = { init, generate, cancel, list, counts, update, add, remove, purgeDataset, exportFiles, train, importAndCompare, evaluate, summary, runLog, evalDetail, onDataAdded, weeklyTick, check, grade, wslPath, _state: () => state };
