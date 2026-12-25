// 📚 지식 창고: 직원에게 가르친 내용을 모아 두고, 질문과 관련 있는 메모를 찾아 답변에 함께 넣는다 (RAG)
// 모델 자체를 다시 훈련하는 게 아니라 "기억 노트"를 쌓는 방식이라 저장 즉시 반영된다.
// 검색: Ollama에 임베딩 모델(bge-m3)이 있으면 의미 검색 + 글자 검색, 없으면 글자 검색만.
const fs = require('fs');
const path = require('path');

let FILE = null;
let entries = [];
const EMBED_MODEL = 'bge-m3';
const MAX_ENTRIES = 5000;
const MAX_TEXT = 4000;

function init(dir) {
  FILE = path.join(dir, 'knowledge.json');
  try {
    entries = JSON.parse(fs.readFileSync(FILE, 'utf8')).entries || [];
  } catch {
    entries = [];
  }
}
function save() {
  if (!FILE) return;
  fs.writeFileSync(FILE + '.tmp', JSON.stringify({ entries }));
  fs.renameSync(FILE + '.tmp', FILE);
}

// ── 글자 검색 (한국어는 띄어쓰기가 달라도 찾도록 2글자 조각으로 비교) ──
function grams(text) {
  const s = String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
  const set = new Set();
  for (const w of s.split(' ').filter(Boolean)) {
    if (w.length === 1) set.add(w);
    for (let i = 0; i < w.length - 1; i++) set.add(w.slice(i, i + 2));
  }
  return set;
}
function keywordScore(q, text) {
  const a = grams(q);
  if (!a.size) return 0;
  const b = grams(text);
  let hit = 0;
  for (const g of a) if (b.has(g)) hit++;
  return hit / a.size;
}

// ── 의미 검색 (임베딩: 글을 숫자 벡터로 바꿔서 뜻이 비슷한지 비교) ──
async function embed(texts) {
  const base = (process.env.MYCO_OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 20000);
    const res = await fetch(base + '/api/embed', { method: 'POST', body: JSON.stringify({ model: EMBED_MODEL, input: texts }), signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return null;
    const data = await res.json();
    return data.embeddings || null;
  } catch {
    return null; // 엔진이 꺼져 있거나 임베딩 모델이 없으면 글자 검색만
  }
}
function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

async function add({ text, source = '직접 입력', agentName = '' }) {
  const t = String(text || '').trim().slice(0, MAX_TEXT);
  if (!t) throw new Error('저장할 내용이 없어요');
  if (entries.some((e) => e.text === t)) throw new Error('이미 지식 창고에 있는 내용이에요');
  const entry = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text: t, source: String(source).slice(0, 80), agentName, createdAt: Date.now() };
  const [vec] = (await embed([t])) || [];
  if (vec) { entry.emb = vec; entry.embModel = EMBED_MODEL; }
  entries.unshift(entry);
  if (entries.length > MAX_ENTRIES) entries.length = MAX_ENTRIES;
  save();
  return publicEntry(entry);
}

// 긴 문서는 문단 단위로 잘라서 여러 메모로 저장
async function addDocument({ name, text }) {
  const parts = [];
  let cur = '';
  for (const para of String(text || '').split(/\n\s*\n/)) {
    if ((cur + '\n\n' + para).length > 1200 && cur) { parts.push(cur); cur = para; }
    else cur = cur ? cur + '\n\n' + para : para;
  }
  if (cur.trim()) parts.push(cur);
  let added = 0;
  for (const [i, p] of parts.slice(0, 300).entries()) {
    try { await add({ text: p, source: `📄 ${name} (${i + 1}/${parts.length})` }); added++; } catch {}
  }
  return { added, total: parts.length };
}

function remove(id) {
  entries = entries.filter((e) => e.id !== id);
  save();
  return true;
}

function publicEntry({ emb, ...rest }) {
  return { ...rest, embedded: !!emb };
}
function list(query = '') {
  const q = String(query).trim();
  const out = q ? entries.filter((e) => keywordScore(q, e.text + ' ' + e.source) > 0.3) : entries;
  return { count: entries.length, embedded: entries.filter((e) => e.emb).length, items: out.slice(0, 300).map(publicEntry) };
}

// 질문과 관련 있는 메모 찾기
async function search(query, k = 4) {
  if (!entries.length || !String(query).trim()) return [];
  const [qv] = (await embed([String(query).slice(0, 2000)])) || [];
  const scored = entries.map((e) => {
    const kw = keywordScore(query, e.text);
    const sem = qv && e.emb && e.emb.length === qv.length ? cosine(qv, e.emb) : null;
    // 의미 점수가 있으면 섞고, 없으면 글자 점수만
    const score = sem == null ? kw : 0.7 * sem + 0.3 * kw;
    const pass = sem == null ? kw >= 0.34 : sem >= 0.55 || kw >= 0.5;
    return { e, score, pass };
  });
  return scored.filter((s) => s.pass).sort((a, b) => b.score - a.score).slice(0, k).map((s) => s.e);
}

// 아직 임베딩이 없는 메모를 채운다 (임베딩 모델을 나중에 받은 경우)
async function reindex() {
  const todo = entries.filter((e) => !e.emb);
  let done = 0;
  for (let i = 0; i < todo.length; i += 16) {
    const batch = todo.slice(i, i + 16);
    const vecs = await embed(batch.map((e) => e.text));
    if (!vecs) break;
    batch.forEach((e, j) => { e.emb = vecs[j]; e.embModel = EMBED_MODEL; });
    done += batch.length;
  }
  save();
  return { done, remaining: todo.length - done };
}

// 질문 앞에 붙일 [지식 창고] 블록
async function contextFor(query) {
  const hits = await search(query);
  if (!hits.length) return { block: '', count: 0 };
  const lines = hits.map((e) => `- ${e.text.replace(/\n+/g, ' ').slice(0, 800)}`);
  return {
    block: `[사내 지식 창고 — CEO가 가르쳐 준 내용. 관련 있으면 이 내용을 우선해서 답한다]\n${lines.join('\n')}\n\n`,
    count: hits.length,
  };
}

module.exports = { init, add, addDocument, remove, list, search, reindex, contextFor, _keywordScore: keywordScore };
