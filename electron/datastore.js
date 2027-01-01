// 🗄️ 사내 데이터: 정형·반정형·비정형 데이터를 넣으면 🏠 사내 AI만 참고한다 (Claude·GPT로는 절대 안 보냄)
//   정형   : CSV, TSV, 엑셀(xlsx)          → 표로 읽고 열마다 종류·합계·평균·자주 나오는 값 요약
//   반정형 : JSON, JSONL, XML, 로그(.log)  → 객체 배열은 표로, 나머지는 "경로 = 값" 줄로
//   비정형 : TXT, MD, HTML, Word(docx), PDF → 문단 조각
// "학습": ① 선택한 데이터를 질문할 때마다 찾아서 근거로 넣기 (RAG, 바로 반영)
//         ② 🎓 학습 데이터 만들기: 사내 AI가 질문-답 쌍(JSONL)을 만들어 LoRA 파인튜닝에 쓸 수 있게
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const safezip = require('./safezip');
const { XMLParser } = require('fast-xml-parser');

let DIR = null;
let index = { datasets: [] };
const chunkCache = new Map();
let bus = null;
let localAI = null; // { chat, embed }
let building = null;

const MAX_FILE = 50 * 1024 * 1024;
const MAX_CHUNKS = 4000;
const ROWS_PER_CHUNK = 25;
const KIND = { csv: 'structured', tsv: 'structured', xlsx: 'structured', json: 'semi', jsonl: 'semi', ndjson: 'semi', xml: 'semi', log: 'semi', txt: 'unstructured', md: 'unstructured', html: 'unstructured', htm: 'unstructured', docx: 'unstructured', pdf: 'unstructured' };
const KIND_LABEL = { structured: '정형', semi: '반정형', unstructured: '비정형' };

// ── 저장 ─────────────────────────────────────────────────────────
function init({ companyDir, bus: b, localAI: l }) {
  DIR = path.join(companyDir, 'datastore');
  fs.mkdirSync(path.join(DIR, 'files'), { recursive: true });
  bus = b;
  localAI = l;
  try { index = JSON.parse(fs.readFileSync(path.join(DIR, 'index.json'), 'utf8')); } catch { index = { datasets: [] }; }
  index.datasets = index.datasets || [];
}
let guardCache = null;
function saveIndex() {
  guardCache = null;
  const f = path.join(DIR, 'index.json');
  fs.writeFileSync(f + '.tmp', JSON.stringify(index, null, 2));
  fs.renameSync(f + '.tmp', f);
  bus?.emit('datastore-changed');
}
const chunkFile = (id) => path.join(DIR, `chunks-${id}.json`);
function chunksOf(id) {
  if (!chunkCache.has(id)) {
    try { chunkCache.set(id, JSON.parse(fs.readFileSync(chunkFile(id), 'utf8'))); } catch { chunkCache.set(id, []); }
  }
  return chunkCache.get(id);
}
function saveChunks(id, chunks) {
  fs.writeFileSync(chunkFile(id), JSON.stringify(chunks));
  chunkCache.set(id, chunks);
}
const get = (id) => {
  const d = index.datasets.find((x) => x.id === id);
  if (!d) throw new Error('없는 데이터예요');
  return d;
};

// ── 파서 ─────────────────────────────────────────────────────────
function parseCsv(text, delim) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"' && cell === '') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
function tableFromRows(name, rows) {
  if (!rows.length) return null;
  const header = rows[0].map((h, i) => String(h || '').trim() || `열${i + 1}`);
  const seen = {};
  const columns = header.map((h) => { seen[h] = (seen[h] || 0) + 1; return seen[h] > 1 ? `${h}_${seen[h]}` : h; });
  return { name, columns, rows: rows.slice(1).map((r) => columns.map((_, i) => (r[i] === undefined || r[i] === null ? '' : String(r[i])))) };
}
const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', textNodeName: '#text', parseTagValue: false, isArray: () => false });
const arr = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
function colIndex(ref) {
  const m = /^([A-Z]+)/.exec(ref || '');
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
function parseXlsx(buf) {
  const zip = safezip.open(buf);
  const read = (p) => { const d = safezip.readEntry(zip, p); return d ? d.toString('utf8') : null; };
  const shared = [];
  const ss = read('xl/sharedStrings.xml');
  if (ss) for (const si of arr(xml.parse(ss).sst?.si)) {
    const t = si.t !== undefined ? si.t : arr(si.r).map((r) => r.t).join('');
    shared.push(typeof t === 'object' ? t['#text'] || '' : String(t ?? ''));
  }
  const wb = xml.parse(read('xl/workbook.xml') || '<workbook/>');
  const rels = xml.parse(read('xl/_rels/workbook.xml.rels') || '<Relationships/>');
  const relMap = {};
  for (const r of arr(rels.Relationships?.Relationship)) relMap[r['@Id']] = r['@Target'];
  const tables = [];
  for (const s of arr(wb.workbook?.sheets?.sheet)) {
    let target = relMap[s['@r:id']] || '';
    target = target.replace(/^\/?xl\//, '');
    const data = read('xl/' + target);
    if (!data) continue;
    const sheet = xml.parse(data);
    const rows = [];
    for (const r of arr(sheet.worksheet?.sheetData?.row)) {
      const row = [];
      for (const c of arr(r.c)) {
        const i = colIndex(c['@r']);
        let v = c.v;
        if (typeof v === 'object' && v) v = v['#text'];
        if (c['@t'] === 's') v = shared[Number(v)] ?? '';
        else if (c['@t'] === 'inlineStr') v = typeof c.is?.t === 'object' ? c.is.t['#text'] : c.is?.t;
        else if (c['@t'] === 'b') v = v === '1' ? 'TRUE' : 'FALSE';
        row[i >= 0 ? i : row.length] = v === undefined ? '' : String(v);
      }
      rows.push(Array.from(row, (x) => x ?? ''));
    }
    const t = tableFromRows(s['@name'] || 'Sheet', rows);
    if (t) tables.push(t);
  }
  return tables;
}
function parseDocx(buf) {
  const zip = safezip.open(buf);
  const d = safezip.readEntry(zip, 'word/document.xml');
  if (!d) throw new Error('Word 문서 내용을 찾지 못했어요');
  const x = d.toString('utf8');
  return x.split(/<\/w:p>/).map((p) => (p.match(/<w:t[^>]*>([^<]*)<\/w:t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join('')).map(decodeEntities).filter((s) => s.trim()).join('\n\n');
}
function decodeEntities(s) {
  return String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
}
function htmlToText(h) {
  return decodeEntities(String(h).replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<(br|\/p|\/div|\/h\d|\/li|\/tr)[^>]*>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/\n{3,}/g, '\n\n').trim();
}
async function parsePdf(buf) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: false });
  return arr(text).join('\n\n');
}
// 객체 → "경로 = 값" 줄
function flatten(v, prefix = '', out = [], depth = 0) {
  if (out.length > 200000 || depth > 12) return out;
  if (v && typeof v === 'object') {
    if (Array.isArray(v)) v.forEach((x, i) => flatten(x, `${prefix}[${i}]`, out, depth + 1));
    else for (const [k, x] of Object.entries(v)) flatten(x, prefix ? `${prefix}.${k}` : k, out, depth + 1);
  } else out.push([prefix || '(값)', v === null ? 'null' : String(v)]);
  return out;
}
// 객체 배열이면 표로
function objectsToTable(name, list) {
  if (!Array.isArray(list) || list.length < 2 || !list.every((x) => x && typeof x === 'object' && !Array.isArray(x))) return null;
  const cols = [];
  for (const o of list.slice(0, 5000)) for (const k of Object.keys(o)) if (!cols.includes(k) && cols.length < 200) cols.push(k);
  return { name, columns: cols, rows: list.map((o) => cols.map((c) => (o[c] === undefined || o[c] === null ? '' : typeof o[c] === 'object' ? JSON.stringify(o[c]) : String(o[c])))) };
}
// 가장 큰 객체 배열 찾기 (XML·JSON 안쪽에 있는 목록)
function findRecordList(v, depth = 0) {
  if (depth > 6 || !v || typeof v !== 'object') return null;
  if (Array.isArray(v) && v.length >= 2 && v.every((x) => x && typeof x === 'object' && !Array.isArray(x))) return v;
  let best = null;
  for (const x of Object.values(v)) {
    const f = findRecordList(x, depth + 1);
    if (f && (!best || f.length > best.length)) best = f;
  }
  return best;
}

async function parseFile(file, buf) {
  const ext = path.extname(file).slice(1).toLowerCase();
  const kind = KIND[ext];
  if (!kind) throw new Error(`지원하지 않는 형식이에요: .${ext}`);
  const base = path.basename(file);
  if (ext === 'csv' || ext === 'tsv') {
    const text = buf.toString('utf8').replace(/^\uFEFF/, '');
    const delim = ext === 'tsv' ? '\t' : (text.split('\n')[0].split(';').length > text.split('\n')[0].split(',').length ? ';' : ',');
    return { kind, format: ext, tables: [tableFromRows(base, parseCsv(text, delim))].filter(Boolean) };
  }
  if (ext === 'xlsx') return { kind, format: ext, tables: parseXlsx(buf) };
  if (ext === 'json' || ext === 'jsonl' || ext === 'ndjson') {
    const text = buf.toString('utf8').replace(/^\uFEFF/, '');
    let data;
    if (ext === 'json') { try { data = JSON.parse(text); } catch (e) { throw new Error('JSON 형식이 올바르지 않아요: ' + e.message); } }
    else data = text.split('\n').filter((l) => l.trim()).map((l, i) => { try { return JSON.parse(l); } catch { throw new Error(`${i + 1}번째 줄 JSON 오류`); } });
    const list = findRecordList(data);
    const table = list ? objectsToTable(base, list) : null;
    return { kind, format: ext, tables: table ? [table] : [], pairs: table ? [] : flatten(data) };
  }
  if (ext === 'xml') {
    const data = xml.parse(buf.toString('utf8'));
    const list = findRecordList(data);
    const table = list ? objectsToTable(base, list.map((o) => Object.fromEntries(flatten(o).map(([k, v]) => [k.replace(/\.#text$/, ''), v])))) : null;
    return { kind, format: ext, tables: table ? [table] : [], pairs: table ? [] : flatten(data) };
  }
  if (ext === 'log') return { kind, format: ext, lines: buf.toString('utf8').split(/\r?\n/).filter((l) => l.trim()) };
  if (ext === 'docx') return { kind, format: ext, text: parseDocx(buf) };
  if (ext === 'pdf') return { kind, format: ext, text: await parsePdf(buf) };
  if (ext === 'html' || ext === 'htm') return { kind, format: ext, text: htmlToText(buf.toString('utf8')) };
  return { kind, format: ext, text: buf.toString('utf8').replace(/^\uFEFF/, '') };
}

// ── 표 요약 (열 종류·통계) ──────────────────────────────────────
const NUM_RE = /^-?[\d,]+(\.\d+)?$/;
const DATE_RE = /^\d{4}[-./]\d{1,2}[-./]\d{1,2}/;
const toNum = (s) => Number(String(s).replace(/,/g, ''));
function profileTable(t) {
  const cols = t.columns.map((name, ci) => {
    const vals = t.rows.map((r) => r[ci]).filter((v) => v !== '');
    const nums = vals.filter((v) => NUM_RE.test(v.trim()));
    const dates = vals.filter((v) => DATE_RE.test(v.trim()));
    let type = 'text';
    if (vals.length && nums.length / vals.length >= 0.9) type = 'number';
    else if (vals.length && dates.length / vals.length >= 0.9) type = 'date';
    const col = { name, type, filled: vals.length, empty: t.rows.length - vals.length };
    if (type === 'number') {
      const ns = nums.map(toNum).filter(Number.isFinite);
      const sum = ns.reduce((a, b) => a + b, 0);
      Object.assign(col, { min: Math.min(...ns), max: Math.max(...ns), sum: Math.round(sum * 100) / 100, mean: ns.length ? Math.round((sum / ns.length) * 100) / 100 : 0 });
    } else if (type === 'date') {
      const sorted = dates.map((d) => d.trim().slice(0, 10)).sort();
      Object.assign(col, { from: sorted[0], to: sorted[sorted.length - 1] });
    } else {
      const counts = new Map();
      for (const v of vals.slice(0, 200000)) counts.set(v, (counts.get(v) || 0) + 1);
      col.distinct = counts.size;
      col.top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([v, n]) => [v.slice(0, 40), n]);
    }
    return col;
  });
  return { name: t.name, rowCount: t.rows.length, columns: cols };
}
function profileText(p) {
  return `[표 「${p.name}」 요약] ${p.rowCount}행 · 열 ${p.columns.length}개\n` + p.columns.map((c) => {
    if (c.type === 'number') return `- ${c.name} (숫자): 합계 ${c.sum}, 평균 ${c.mean}, 최소 ${c.min}, 최대 ${c.max}`;
    if (c.type === 'date') return `- ${c.name} (날짜): ${c.from} ~ ${c.to}`;
    return `- ${c.name} (글자): 서로 다른 값 ${c.distinct}개, 많이 나온 값 ${c.top.map(([v, n]) => `${v}(${n})`).join(', ')}`;
  }).join('\n');
}

// ── 조각(chunk) 만들기 ───────────────────────────────────────────
function makeChunks(parsed, name) {
  const out = [];
  const push = (t) => { if (out.length < MAX_CHUNKS && t.trim()) out.push({ t: t.slice(0, 3000) }); };
  const profiles = [];
  for (const t of parsed.tables || []) {
    const p = profileTable(t);
    profiles.push(p);
    push(profileText(p));
    for (let i = 0; i < t.rows.length; i += ROWS_PER_CHUNK) {
      push(`[${t.name} ${i + 1}~${Math.min(i + ROWS_PER_CHUNK, t.rows.length)}행]\n` + t.rows.slice(i, i + ROWS_PER_CHUNK).map((r) => t.columns.map((c, ci) => `${c}=${r[ci]}`).join('; ')).join('\n'));
    }
  }
  if (parsed.pairs?.length) {
    for (let i = 0; i < parsed.pairs.length; i += 40) push(`[${name}]\n` + parsed.pairs.slice(i, i + 40).map(([k, v]) => `${k} = ${String(v).slice(0, 200)}`).join('\n'));
  }
  if (parsed.lines?.length) {
    for (let i = 0; i < parsed.lines.length; i += 40) push(`[${name} 로그 ${i + 1}~]\n` + parsed.lines.slice(i, i + 40).join('\n'));
  }
  if (parsed.text) {
    let buf = '';
    for (const para of parsed.text.split(/\n\s*\n/)) {
      const p = para.trim();
      if (!p) continue;
      if (buf && buf.length + p.length > 900) { push(`[${name}]\n${buf}`); buf = ''; }
      buf += (buf ? '\n\n' : '') + p.slice(0, 2500);
    }
    if (buf) push(`[${name}]\n${buf}`);
  }
  return { chunks: out, profiles, truncated: out.length >= MAX_CHUNKS };
}
// 비밀 검사용: 실제 값 목록 (가짜 명세서에 진짜 값이 섞였는지 확인)
function realValuesOf(parsed) {
  const set = new Set();
  for (const t of parsed.tables || []) for (const r of t.rows.slice(0, 50000)) for (const v of r) {
    const s = String(v).trim();
    if (s.length >= 3 && !/^-?\d{1,3}(\.\d+)?$/.test(s) && set.size < 20000) set.add(s.slice(0, 80));
  }
  for (const [, v] of (parsed.pairs || []).slice(0, 50000)) { const s = String(v).trim(); if (s.length >= 3 && !/^-?\d{1,3}$/.test(s) && set.size < 20000) set.add(s.slice(0, 80)); }
  return [...set];
}

// ── 데이터 넣기 ──────────────────────────────────────────────────
async function addFiles(filePaths, { name } = {}) {
  const added = [];
  const errors = [];
  for (const fp of filePaths || []) {
    try {
      const st = fs.statSync(fp);
      if (st.size > MAX_FILE) throw new Error('50MB가 넘는 파일은 나눠서 넣어 주세요');
      const buf = fs.readFileSync(fp);
      const parsed = await parseFile(fp, buf);
      const id = randomUUID().slice(0, 8);
      const fname = path.basename(fp);
      fs.mkdirSync(path.join(DIR, 'files', id), { recursive: true });
      fs.copyFileSync(fp, path.join(DIR, 'files', id, fname));
      const { chunks, profiles, truncated } = makeChunks(parsed, fname);
      if (!chunks.length) throw new Error('읽을 내용이 없어요');
      saveChunks(id, chunks);
      fs.writeFileSync(path.join(DIR, `values-${id}.json`), JSON.stringify(realValuesOf(parsed)));
      const ds = {
        id, name: (name && filePaths.length === 1 ? name : fname).slice(0, 80), file: fname, kind: parsed.kind, format: parsed.format, size: st.size,
        profiles, chunks: chunks.length, truncated, enabled: true, embedded: false, createdAt: Date.now(),
        secret: true, // 🔒 기본은 비밀: 학습에 안 쓰고 RAG(참고)로만. 끄면 🧑‍🏫 자동 학습에 쓸 수 있음
        textChars: parsed.text ? parsed.text.length : undefined, lines: parsed.lines?.length, pairs: parsed.pairs?.length || undefined,
        keyPaths: parsed.pairs?.length ? [...new Set(parsed.pairs.map(([k]) => k.replace(/\[\d+\]/g, '[]')))].slice(0, 60) : undefined,
      };
      index.datasets.push(ds);
      added.push(ds);
    } catch (err) {
      errors.push({ file: path.basename(fp), error: err.message });
    }
  }
  saveIndex();
  for (const d of added) embedDataset(d.id).catch(() => {});
  if (added.length) bus?.emit('datastore-added', { ids: added.map((d) => d.id) });
  return { added, errors };
}
async function embedDataset(id) {
  if (!localAI?.embed) return false;
  const chunks = chunksOf(id);
  for (let i = 0; i < chunks.length; i += 32) {
    const batch = chunks.slice(i, i + 32);
    const vecs = await localAI.embed(batch.map((c) => c.t.slice(0, 1500))).catch(() => null);
    if (!vecs) return false;
    batch.forEach((c, j) => { c.e = vecs[j]; });
  }
  saveChunks(id, chunks);
  const d = index.datasets.find((x) => x.id === id);
  if (d) { d.embedded = true; saveIndex(); }
  return true;
}
function setSecret(id, secret) { get(id).secret = !!secret; saveIndex(); return get(id); }
function setEnabled(id, enabled) { get(id).enabled = !!enabled; saveIndex(); return get(id); }
function rename(id, name) { get(id).name = String(name || '').trim().slice(0, 80) || get(id).name; saveIndex(); return get(id); }
function remove(id) {
  get(id);
  index.datasets = index.datasets.filter((d) => d.id !== id);
  chunkCache.delete(id);
  for (const f of [chunkFile(id), path.join(DIR, `values-${id}.json`)]) fs.rmSync(f, { force: true });
  fs.rmSync(path.join(DIR, 'files', id), { recursive: true, force: true });
  saveIndex();
  return true;
}
function list() { return index.datasets.map((d) => ({ ...d, kindLabel: KIND_LABEL[d.kind] })); }
function preview(id, n = 8) {
  const d = get(id);
  return { ...d, kindLabel: KIND_LABEL[d.kind], samples: chunksOf(id).slice(0, n).map((c) => c.t) };
}
const filePathOf = (id) => path.join(DIR, 'files', id, get(id).file);
const realValues = (id) => { try { return JSON.parse(fs.readFileSync(path.join(DIR, `values-${id}.json`), 'utf8')); } catch { return []; } };

// ── 검색 · 질문 (🏠 사내 AI 전용) ────────────────────────────────
function grams(text) {
  const s = String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
  const set = new Set();
  for (const w of s.split(' ').filter(Boolean)) { if (w.length === 1) set.add(w); for (let i = 0; i < w.length - 1; i++) set.add(w.slice(i, i + 2)); }
  return set;
}
function kw(q, text) {
  const a = grams(q);
  if (!a.size) return 0;
  const b = grams(text);
  let hit = 0;
  for (const g of a) if (b.has(g)) hit++;
  return hit / a.size;
}
const cos = (a, b) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return x && y ? d / Math.sqrt(x * y) : 0; };

async function search(query, { ids = null, k = 6 } = {}) {
  const sets = index.datasets.filter((d) => (ids ? ids.includes(d.id) : d.enabled));
  if (!sets.length) return [];
  let qv = null;
  if (sets.some((d) => d.embedded) && localAI?.embed) qv = (await localAI.embed([query]).catch(() => null))?.[0] || null;
  const scored = [];
  for (const d of sets) {
    chunksOf(d.id).forEach((c, i) => {
      const s = kw(query, c.t) * (qv && c.e ? 0.4 : 1) + (qv && c.e ? cos(qv, c.e) * 0.6 : 0);
      scored.push({ ds: d, i, t: c.t, s });
    });
  }
  scored.sort((a, b) => b.s - a.s);
  const hits = scored.filter((x) => x.s > 0.12).slice(0, k);
  // 표 데이터가 걸리면 그 표의 요약(합계·평균)도 같이
  for (const h of [...hits]) {
    if (h.ds.kind === 'structured' && h.i !== 0 && !hits.some((x) => x.ds.id === h.ds.id && x.i === 0)) hits.push({ ds: h.ds, i: 0, t: chunksOf(h.ds.id)[0].t, s: h.s });
  }
  return hits;
}
async function contextFor(query, { ids = null, maxChars = 7000 } = {}) {
  const hits = await search(query, { ids });
  if (!hits.length) return { block: '', sources: [] };
  let block = '[🗄️ 사내 데이터 — 내 PC 안에서만 쓰는 자료. 아래 내용을 근거로 답하고, 없는 내용은 모른다고 해]\n';
  const sources = [];
  for (const h of hits) {
    if (block.length + h.t.length > maxChars) break;
    block += h.t + '\n---\n';
    if (!sources.includes(h.ds.name)) sources.push(h.ds.name);
  }
  return { block: block + '\n', sources };
}
async function ask(question, { ids = null } = {}) {
  if (!localAI?.chat) throw new Error('사내 AI가 준비되지 않았어요');
  const { block, sources } = await contextFor(question, { ids });
  if (!block) return { text: '선택한 데이터에서 관련 내용을 찾지 못했어요. 다른 말로 물어보거나, 데이터를 「사내 AI가 참고」로 켜 주세요.', sources: [] };
  const r = await localAI.chat({ system: '너는 회사 내부 데이터 분석 도우미야. 주어진 사내 데이터만 근거로 한국어로 짧고 정확하게 답해. 계산이 필요하면 요약의 합계·평균을 우선 쓰고, 자료에 없으면 모른다고 해.', messages: [{ role: 'user', content: block + '[질문]\n' + question }], maxTokens: 900 });
  return { text: r.text, sources };
}

// ── 🎓 학습 데이터 만들기 (사내 AI만 사용, 결과는 JSONL) ──────────
function trainingDir() { const d = path.join(DIR, 'training'); fs.mkdirSync(d, { recursive: true }); return d; }
function deterministicPairs(d) {
  const out = [];
  for (const p of d.profiles || []) {
    out.push([`「${p.name}」 표에는 몇 행이 있어?`, `${p.rowCount}행이에요.`]);
    out.push([`「${p.name}」 표의 열은 뭐가 있어?`, p.columns.map((c) => c.name).join(', ')]);
    for (const c of p.columns) {
      if (c.type === 'number') {
        out.push([`「${p.name}」의 ${c.name} 합계는?`, `${c.sum}이에요.`]);
        out.push([`「${p.name}」의 ${c.name} 평균은?`, `${c.mean}이에요 (최소 ${c.min}, 최대 ${c.max}).`]);
      } else if (c.type === 'date') out.push([`「${p.name}」의 ${c.name} 기간은?`, `${c.from}부터 ${c.to}까지예요.`]);
      else if (c.top?.length) out.push([`「${p.name}」의 ${c.name}에서 가장 많이 나온 값은?`, `${c.top[0][0]}이에요 (${c.top[0][1]}번).`]);
    }
  }
  return out;
}
async function buildTraining(ids, { perChunk = 2, maxChunks = 150 } = {}) {
  if (building) throw new Error('이미 만드는 중이에요');
  const sets = (ids || []).map(get);
  if (!sets.length) throw new Error('데이터를 하나 이상 고르세요');
  if (sets.some((d) => d.secret !== false)) throw new Error('🔒 비밀 데이터는 학습에 쓸 수 없어요');
  building = { cancel: false, done: 0, total: 0, pairs: 0 };
  const file = path.join(trainingDir(), `myco-train-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.jsonl`);
  const out = fs.createWriteStream(file);
  const SYS = '너는 우리 회사 내부 데이터를 잘 아는 도우미야.';
  const write = (q, a, src) => { out.write(JSON.stringify({ messages: [{ role: 'system', content: SYS }, { role: 'user', content: q }, { role: 'assistant', content: a }], source: src }) + '\n'); building.pairs++; };
  try {
    for (const d of sets) for (const [q, a] of deterministicPairs(d)) write(q, a, d.name);
    const jobs = [];
    for (const d of sets) {
      const cs = chunksOf(d.id);
      const step = Math.max(1, Math.ceil(cs.length / Math.ceil(maxChunks / sets.length)));
      for (let i = 0; i < cs.length; i += step) jobs.push([d, cs[i].t]);
    }
    building.total = jobs.length;
    bus?.emit('datastore-progress', { ...building });
    for (const [d, t] of jobs) {
      if (building.cancel) break;
      try {
        const r = await localAI.chat({ system: '너는 학습 데이터를 만드는 도우미야. 주어진 자료만 보고 답할 수 있는 질문과 정확한 답을 만든다. 자료에 없는 내용은 절대 지어내지 않는다.', messages: [{ role: 'user', content: `아래 자료로 질문-답 ${perChunk}개를 만들어. JSON 배열만 출력: [{"q":"...","a":"..."}]\n\n${t.slice(0, 2500)}` }], maxTokens: 700 });
        const m = /\[[\s\S]*\]/.exec(r.text || '');
        for (const p of m ? JSON.parse(m[0]) : []) if (p?.q && p?.a) write(String(p.q).slice(0, 500), String(p.a).slice(0, 1500), d.name);
      } catch {}
      building.done++;
      bus?.emit('datastore-progress', { ...building });
    }
  } finally {
    await new Promise((r) => out.end(r));
    const res = { file, pairs: building.pairs, cancelled: building.cancel };
    building = null;
    bus?.emit('datastore-progress', { finished: true, ...res });
  }
  return { file, pairs: fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length };
}
function cancelTraining() { if (building) building.cancel = true; return true; }
function trainingFiles() {
  try {
    return fs.readdirSync(trainingDir()).filter((f) => f.endsWith('.jsonl')).map((f) => {
      const p = path.join(trainingDir(), f);
      return { name: f, path: p, size: fs.statSync(p).size, pairs: fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).length };
    }).reverse();
  } catch { return []; }
}

// 🛡️ 프로젝트 파일에 사내 데이터가 섞였는지 (☁️ GitHub 올리기·🔀 PR 검사 전에)
//   ① 넣은 원본 파일과 똑같은 파일 ② 🔒 비밀 데이터의 실제 값(글자가 든 것) 3개 이상 ③ 🔒 비밀 문서의 문장
const sha = (buf) => require('crypto').createHash('sha256').update(buf).digest('hex');
const sentKey = (t) => String(t).replace(/\s+/g, ' ').trim().slice(0, 40);
function guardIndex() {
  if (guardCache) return guardCache;
  const hashes = new Map();
  const values = new Map();
  const sentences = new Map();
  for (const d of index.datasets) {
    try { hashes.set(sha(fs.readFileSync(path.join(DIR, 'files', d.id, d.file))), d.name); } catch {}
    if (d.secret === false) continue;
    let vals = [];
    try { vals = JSON.parse(fs.readFileSync(path.join(DIR, `values-${d.id}.json`), 'utf8')); } catch {}
    for (const v of vals) if (v.length >= 3 && /\p{L}/u.test(v) && !/^\d{4}[-./]\d{1,2}/.test(v) && values.size < 30000) values.set(v, d.name);
    if (d.kind !== 'structured') {
      for (const c of chunksOf(d.id)) for (const sent of c.t.replace(/^\[[^\]]*\]\n/, '').split(/[\n.!?。]+/)) {
        const k = sentKey(sent);
        if (k.length >= 25 && sentences.size < 30000) sentences.set(k, d.name);
      }
    }
  }
  guardCache = { hashes, values, sentences };
  return guardCache;
}
function guardFiles(dir, relFiles) {
  if (!index.datasets.length) return [];
  const g = guardIndex();
  const hits = [];
  for (const f of relFiles || []) {
    const full = path.join(dir, f);
    let buf;
    try { const st = fs.statSync(full); if (!st.isFile() || st.size > MAX_FILE) continue; buf = fs.readFileSync(full); } catch { continue; }
    const same = g.hashes.get(sha(buf));
    if (same) { hits.push({ file: f, why: `🗄️ 사내 데이터 「${same}」 원본과 같은 파일` }); continue; }
    if (buf.length > 5 * 1024 * 1024 || buf.subarray(0, 8000).includes(0)) continue;
    const text = buf.toString('utf8');
    const found = new Map();
    for (const tok of text.split(/[,\t\n\r;|="'<>{}\[\]()]+/)) {
      const t = tok.trim();
      if (t.length >= 3 && g.values.has(t) && !found.has(t)) found.set(t, g.values.get(t));
      if (found.size >= 3) break;
    }
    if (found.size >= 3) { hits.push({ file: f, why: `🔒 비밀 데이터 「${[...found.values()][0]}」의 실제 값이 들어 있어요 (예: ${[...found.keys()].slice(0, 3).join(', ')})` }); continue; }
    for (const sent of text.split(/[\n.!?。]+/)) {
      const k = sentKey(sent);
      if (k.length >= 25 && g.sentences.has(k)) { hits.push({ file: f, why: `🔒 비밀 문서 「${g.sentences.get(k)}」의 문장이 들어 있어요: "${k.slice(0, 30)}…"` }); break; }
    }
  }
  return hits;
}

module.exports = {
  guardFiles,
  init, addFiles, list, preview, setEnabled, setSecret, chunks: (id) => chunksOf(id), deterministicPairs: (id) => deterministicPairs(get(id)), rename, remove, search, contextFor, ask, embedDataset,
  buildTraining, cancelTraining, trainingFiles, trainingDir, filePathOf, realValues, get: (id) => ({ ...get(id) }),
  _parseFile: parseFile, _profileTable: profileTable, KIND_LABEL,
};
