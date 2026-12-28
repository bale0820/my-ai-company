// My AI Company 고객 포털 서버
// - 고객: 초대 코드로 가입 → 요청 보내기, 질문에 답하기, 파일 올리기, 문서(요구사항 정의서·견적서) 확인·승인, 진행 상황 보기
// - 내 프로그램(🤝 고객팀): 관리자 토큰으로 새 소식 가져오기, 답장·상태 변경, 문서 PDF 올리기, 초대 코드 만들기
// 저전력 홈서버(미니 PC)에서 Docker로 24시간 돌리는 것을 기준으로 만들었다.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { open, id, now } = require('./db');

const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const ADMIN_TOKEN = String(process.env.ADMIN_TOKEN || '');
const PORTAL_NAME = String(process.env.PORTAL_NAME || 'My AI Company 고객 포털').slice(0, 60);
const COOKIE_SECURE = process.env.COOKIE_SECURE !== 'false'; // https(Cloudflare Tunnel) 뒤라면 true
const OPEN_SIGNUP = process.env.OPEN_SIGNUP === 'true'; // 기본: 초대 코드가 있어야 가입
const MAX_FILE_MB = Math.min(Number(process.env.MAX_FILE_MB || 20), 100);
const SESSION_DAYS = 14;

if (ADMIN_TOKEN.length < 32) {
  console.error('ADMIN_TOKEN 환경변수가 없거나 너무 짧아요 (32자 이상). .env 파일을 확인하세요.');
  process.exit(1);
}

let db;
try {
  db = open(DATA_DIR);
} catch (err) {
  if (err.code === 'EACCES' || /permission|readonly/i.test(err.message)) {
    console.error(`데이터 폴더(${DATA_DIR})에 쓸 수 없어요. 서버에서 이 명령을 실행한 뒤 다시 시작하세요:\n  sudo chown -R 1000:1000 ./data`);
  } else console.error('데이터베이스를 열지 못했어요:', err.message);
  process.exit(1);
}
const FILES_DIR = path.join(DATA_DIR, 'files');

// ── 상태 ──────────────────────────────────────────────────────────
const STATUSES = {
  received: '접수',
  reviewing: '검토 중',
  waiting_customer: '답변 기다림',
  spec_review: '문서 확인 요청',
  approved: '승인됨',
  in_progress: '개발 중',
  demo: '시연·검수',
  delivered: '납품 완료',
  on_hold: '보류',
  cancelled: '취소',
};
const DOC_KINDS = { spec: '요구사항 정의서', quote: '견적서', demo: '시연 안내', delivery: '납품 문서', other: '문서' };
const ALLOWED_EXT = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'txt', 'md', 'csv', 'zip', 'docx', 'xlsx', 'pptx', 'hwp', 'hwpx', 'json']);
const MIME = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', csv: 'text/plain; charset=utf-8', json: 'text/plain; charset=utf-8' };
const INLINE = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'txt', 'md', 'csv']);

// ── 도구 ──────────────────────────────────────────────────────────
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const emailOk = (e) => /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/.test(e);

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}
function checkPassword(pw, stored) {
  const [alg, s, k] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const key = crypto.scryptSync(pw, Buffer.from(s, 'base64'), 64, { N: 16384, r: 8, p: 1 });
  const want = Buffer.from(k, 'base64');
  return want.length === key.length && crypto.timingSafeEqual(want, key);
}
// 없는 계정으로 로그인해도 같은 시간이 걸리게 (계정 존재 여부를 알 수 없게)
const DUMMY_HASH = hashPassword(crypto.randomBytes(12).toString('hex'));

function event(type, { requestId = null, customerId = null, data = {} } = {}) {
  db.prepare('INSERT INTO events (type, request_id, customer_id, at, data) VALUES (?, ?, ?, ?, ?)').run(type, requestId, customerId, now(), JSON.stringify(data));
}
function touch(requestId) {
  db.prepare('UPDATE requests SET updated_at = ? WHERE id = ?').run(now(), requestId);
}

// 간단한 시도 횟수 제한 (메모리, 서버 재시작 시 초기화)
const buckets = new Map();
function limited(key, max, windowMs) {
  const t = now();
  const b = buckets.get(key) || { n: 0, reset: t + windowMs };
  if (t > b.reset) { b.n = 0; b.reset = t + windowMs; }
  b.n++;
  buckets.set(key, b);
  return b.n > max;
}
setInterval(() => { const t = now(); for (const [k, b] of buckets) if (t > b.reset) buckets.delete(k); }, 10 * 60 * 1000).unref();

// ── 앱 ────────────────────────────────────────────────────────────
const app = express();
app.disable('x-powered-by');
// Cloudflare Tunnel 뒤의 실제 IP. loopback = 같은 컴퓨터의 cloudflared만 믿음 (프로그램 내장 실행 시)
const TP = process.env.TRUST_PROXY;
app.set('trust proxy', TP === 'false' ? false : TP === 'loopback' ? 'loopback' : 1);

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; style-src-attr 'unsafe-inline'; script-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'",
  });
  if (COOKIE_SECURE) res.set('Strict-Transport-Security', 'max-age=15552000');
  next();
});

const ip = (req) => req.ip || req.socket.remoteAddress || '?';

// 상태를 바꾸는 요청은 우리 화면에서 보낸 것만 (CSRF 방지: SameSite=Strict 쿠키 + 전용 헤더)
function sameApp(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  if (req.get('X-Requested-With') !== 'myco-portal') return res.status(403).json({ error: '허용되지 않은 요청이에요' });
  next();
}

// ── 고객 로그인 ───────────────────────────────────────────────────
function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return '';
}
function setSession(res, customerId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const exp = now() + SESSION_DAYS * 86400000;
  db.prepare('INSERT INTO sessions (token_hash, customer_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(token), customerId, now(), exp);
  res.set('Set-Cookie', `myco_s=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${COOKIE_SECURE ? '; Secure' : ''}`);
}
function customerAuth(req, res, next) {
  const token = readCookie(req, 'myco_s');
  if (!token) return res.status(401).json({ error: '로그인이 필요해요' });
  const row = db.prepare(`SELECT c.* FROM sessions s JOIN customers c ON c.id = s.customer_id WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha256(token), now());
  if (!row || row.disabled) return res.status(401).json({ error: '로그인이 필요해요' });
  req.customer = row;
  req.sessionHash = sha256(token);
  next();
}
const publicCustomer = (c) => ({ id: c.id, email: c.email, name: c.name, company: c.company });

// ── 관리자(내 프로그램) 인증 ───────────────────────────────────────
function adminAuth(req, res, next) {
  const key = `admin:${ip(req)}`;
  const m = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
  const given = Buffer.from(m ? m[1] : '');
  const want = Buffer.from(ADMIN_TOKEN);
  const ok = given.length === want.length && crypto.timingSafeEqual(given, want);
  if (!ok) {
    if (limited(key, 20, 15 * 60 * 1000)) return res.status(429).json({ error: '시도가 너무 많아요. 잠시 뒤에 다시 하세요' });
    return res.status(401).json({ error: '관리자 토큰이 맞지 않아요' });
  }
  next();
}

const json = express.json({ limit: '200kb' });

// ── 파일 저장 ─────────────────────────────────────────────────────
function cleanName(name) {
  let n = path.basename(String(name || 'file')).replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').trim().slice(0, 120);
  if (!n || n.startsWith('.')) n = 'file' + n;
  return n;
}
function saveFile({ requestId, owner, kind, name, buf }) {
  const fname = cleanName(name);
  const ext = (fname.split('.').pop() || '').toLowerCase();
  if (!ALLOWED_EXT.has(ext)) throw Object.assign(new Error(`이 형식은 올릴 수 없어요 (.${ext}). 가능한 형식: ${[...ALLOWED_EXT].join(', ')}`), { status: 400 });
  if (ext === 'pdf' && buf.subarray(0, 5).toString() !== '%PDF-') throw Object.assign(new Error('PDF 파일이 아니에요'), { status: 400 });
  const fid = id('f');
  const stored = `${fid}.bin`;
  fs.writeFileSync(path.join(FILES_DIR, stored), buf, { flag: 'wx' });
  db.prepare('INSERT INTO files (id, request_id, owner, kind, name, mime, size, stored, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(fid, requestId, owner, kind, fname, MIME[ext] || 'application/octet-stream', buf.length, stored, sha256(buf), now());
  return fid;
}
function sendFile(res, file, download) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const inline = !download && INLINE.has(ext);
  res.set({
    'Content-Type': inline ? file.mime : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    'Cache-Control': 'private, no-store',
  });
  fs.createReadStream(path.join(FILES_DIR, file.stored)).on('error', () => res.status(404).end()).pipe(res);
}
const rawUpload = express.raw({ type: () => true, limit: `${MAX_FILE_MB}mb` });

function requestDetail(r, { forAdmin = false } = {}) {
  const messages = db.prepare('SELECT id, author, kind, body, created_at FROM messages WHERE request_id = ? ORDER BY created_at').all(r.id);
  const files = db.prepare('SELECT id, owner, kind, name, mime, size, created_at' + (forAdmin ? ', sha256' : '') + ' FROM files WHERE request_id = ? ORDER BY created_at').all(r.id);
  const documents = db.prepare('SELECT id, file_id, kind, title, status, decided_at, decided_name, comment, created_at FROM documents WHERE request_id = ? ORDER BY created_at').all(r.id);
  const out = { ...r, statusLabel: STATUSES[r.status] || r.status, messages, files, documents };
  if (forAdmin) out.customer = publicCustomer(db.prepare('SELECT * FROM customers WHERE id = ?').get(r.customer_id));
  return out;
}

// ═══════════════ 고객 API ═══════════════
const api = express.Router();
api.use(sameApp);

api.get('/info', (req, res) => res.json({ name: PORTAL_NAME, openSignup: OPEN_SIGNUP, maxFileMb: MAX_FILE_MB, statuses: STATUSES, docKinds: DOC_KINDS }));

api.post('/signup', json, (req, res) => {
  if (limited(`signup:${ip(req)}`, 10, 60 * 60 * 1000)) return res.status(429).json({ error: '시도가 너무 많아요. 잠시 뒤에 다시 하세요' });
  const email = str(req.body.email, 254).toLowerCase();
  const name = str(req.body.name, 40);
  const company = str(req.body.company, 60);
  const password = String(req.body.password || '');
  const code = str(req.body.invite, 40);
  if (!emailOk(email)) return res.status(400).json({ error: '이메일 형식을 확인해 주세요' });
  if (!name) return res.status(400).json({ error: '이름을 입력해 주세요' });
  if (password.length < 10 || password.length > 200) return res.status(400).json({ error: '비밀번호는 10자 이상으로 정해 주세요' });
  let invite = null;
  if (!OPEN_SIGNUP || code) {
    invite = db.prepare('SELECT * FROM invites WHERE code = ?').get(code);
    if (!invite || invite.used_by || invite.expires_at < now()) return res.status(400).json({ error: '초대 코드가 맞지 않거나 이미 사용됐어요' });
  }
  if (db.prepare('SELECT 1 FROM customers WHERE email = ?').get(email)) return res.status(400).json({ error: '이미 가입된 이메일이에요. 로그인해 주세요' });
  const cid = id('c');
  db.prepare('INSERT INTO customers (id, email, name, company, pw_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(cid, email, name, company, hashPassword(password), now());
  if (invite) db.prepare('UPDATE invites SET used_by = ?, used_at = ? WHERE code = ?').run(cid, now(), invite.code);
  event('customer.signup', { customerId: cid, data: { name, company } });
  setSession(res, cid);
  res.json({ ok: true });
});

api.post('/login', json, (req, res) => {
  const email = str(req.body.email, 254).toLowerCase();
  if (limited(`login:${ip(req)}`, 30, 15 * 60 * 1000) || limited(`login:${email}`, 10, 15 * 60 * 1000)) {
    return res.status(429).json({ error: '시도가 너무 많아요. 15분 뒤에 다시 하세요' });
  }
  const c = db.prepare('SELECT * FROM customers WHERE email = ?').get(email);
  const ok = checkPassword(String(req.body.password || ''), c ? c.pw_hash : DUMMY_HASH);
  if (!c || !ok || c.disabled) return res.status(401).json({ error: '이메일 또는 비밀번호가 맞지 않아요' });
  setSession(res, c.id);
  res.json({ ok: true });
});

api.post('/logout', customerAuth, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.sessionHash);
  res.set('Set-Cookie', `myco_s=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${COOKIE_SECURE ? '; Secure' : ''}`);
  res.json({ ok: true });
});

api.get('/me', customerAuth, (req, res) => res.json(publicCustomer(req.customer)));

api.get('/requests', customerAuth, (req, res) => {
  const rows = db.prepare(`SELECT r.id, r.title, r.status, r.created_at, r.updated_at,
      (SELECT COUNT(*) FROM documents d WHERE d.request_id = r.id AND d.status = 'pending') AS pending_docs
    FROM requests r WHERE r.customer_id = ? ORDER BY r.updated_at DESC`).all(req.customer.id);
  res.json(rows.map((r) => ({ ...r, statusLabel: STATUSES[r.status] || r.status })));
});

api.post('/requests', customerAuth, json, (req, res) => {
  if (limited(`newreq:${req.customer.id}`, 20, 24 * 60 * 60 * 1000)) return res.status(429).json({ error: '오늘은 요청을 더 보낼 수 없어요' });
  const title = str(req.body.title, 120);
  const body = str(req.body.body, 20000);
  if (!title || body.length < 10) return res.status(400).json({ error: '제목과 내용(10자 이상)을 입력해 주세요' });
  const rid = id('r');
  const t = now();
  db.prepare('INSERT INTO requests (id, customer_id, title, body, budget, deadline, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(rid, req.customer.id, title, body, str(req.body.budget, 60), str(req.body.deadline, 60), 'received', t, t);
  db.prepare('INSERT INTO messages (id, request_id, author, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id('m'), rid, 'team', 'system', '요청이 접수됐어요. 담당 팀이 내용을 검토한 뒤 연락드릴게요.', t);
  event('request.created', { requestId: rid, customerId: req.customer.id, data: { title } });
  res.json({ id: rid });
});

function ownRequest(req, res) {
  const r = db.prepare('SELECT * FROM requests WHERE id = ? AND customer_id = ?').get(str(req.params.id, 40), req.customer.id);
  if (!r) { res.status(404).json({ error: '요청을 찾을 수 없어요' }); return null; }
  return r;
}

api.get('/requests/:id', customerAuth, (req, res) => {
  const r = ownRequest(req, res);
  if (r) res.json(requestDetail(r));
});

api.post('/requests/:id/messages', customerAuth, json, (req, res) => {
  const r = ownRequest(req, res);
  if (!r) return;
  if (limited(`msg:${req.customer.id}`, 120, 60 * 60 * 1000)) return res.status(429).json({ error: '메시지를 너무 많이 보냈어요. 잠시 뒤에 다시 하세요' });
  const body = str(req.body.body, 10000);
  if (!body) return res.status(400).json({ error: '내용을 입력해 주세요' });
  const mid = id('m');
  db.prepare('INSERT INTO messages (id, request_id, author, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(mid, r.id, 'customer', 'msg', body, now());
  touch(r.id);
  event('message.customer', { requestId: r.id, customerId: req.customer.id, data: { messageId: mid, preview: body.slice(0, 80) } });
  res.json({ id: mid });
});

api.post('/requests/:id/files', customerAuth, rawUpload, (req, res) => {
  const r = ownRequest(req, res);
  if (!r) return;
  if (limited(`file:${req.customer.id}`, 50, 24 * 60 * 60 * 1000)) return res.status(429).json({ error: '오늘은 파일을 더 올릴 수 없어요' });
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: '빈 파일이에요' });
  try {
    const name = decodeURIComponent(req.get('X-File-Name') || 'file');
    const fid = saveFile({ requestId: r.id, owner: 'customer', kind: 'attachment', name, buf: req.body });
    touch(r.id);
    event('file.customer', { requestId: r.id, customerId: req.customer.id, data: { fileId: fid, name: cleanName(name) } });
    res.json({ id: fid });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.status ? err.message : '파일을 저장하지 못했어요' });
  }
});

api.get('/files/:id', customerAuth, (req, res) => {
  const f = db.prepare('SELECT f.* FROM files f JOIN requests r ON r.id = f.request_id WHERE f.id = ? AND r.customer_id = ?').get(str(req.params.id, 40), req.customer.id);
  if (!f) return res.status(404).json({ error: '파일을 찾을 수 없어요' });
  sendFile(res, f, req.query.download === '1');
});

api.post('/documents/:id/decision', customerAuth, json, (req, res) => {
  const d = db.prepare('SELECT d.* FROM documents d JOIN requests r ON r.id = d.request_id WHERE d.id = ? AND r.customer_id = ?').get(str(req.params.id, 40), req.customer.id);
  if (!d) return res.status(404).json({ error: '문서를 찾을 수 없어요' });
  if (d.status !== 'pending') return res.status(400).json({ error: '이미 결정한 문서예요' });
  const decision = req.body.decision === 'approved' ? 'approved' : req.body.decision === 'changes' ? 'changes' : null;
  const name = str(req.body.name, 40);
  const comment = str(req.body.comment, 5000);
  if (!decision) return res.status(400).json({ error: '승인 또는 수정 요청을 골라 주세요' });
  if (decision === 'approved' && !name) return res.status(400).json({ error: '승인하려면 이름을 입력해 주세요 (서명 대신)' });
  if (decision === 'changes' && !comment) return res.status(400).json({ error: '어떤 점을 고치면 좋을지 적어 주세요' });
  db.prepare('UPDATE documents SET status = ?, decided_at = ?, decided_name = ?, comment = ? WHERE id = ?').run(decision, now(), name || req.customer.name, comment, d.id);
  const label = DOC_KINDS[d.kind] || '문서';
  db.prepare('INSERT INTO messages (id, request_id, author, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id('m'), d.request_id, 'customer', 'system', decision === 'approved' ? `✅ 「${d.title}」(${label})을 승인했어요 — ${name}` : `✏️ 「${d.title}」(${label}) 수정 요청: ${comment}`, now());
  touch(d.request_id);
  event('document.decided', { requestId: d.request_id, customerId: req.customer.id, data: { documentId: d.id, kind: d.kind, decision, comment: comment.slice(0, 500) } });
  res.json({ ok: true });
});

// (고객 API는 관리자 API 뒤에 연결 — 아래 참고)

// ═══════════════ 관리자 API (내 프로그램의 🤝 고객팀) ═══════════════
const admin = express.Router();
admin.use(adminAuth);

admin.get('/events', (req, res) => {
  const after = Math.max(0, Number(req.query.after) || 0);
  res.json(db.prepare('SELECT * FROM events WHERE id > ? ORDER BY id LIMIT 500').all(after).map((e) => ({ ...e, data: JSON.parse(e.data || '{}') })));
});

admin.get('/requests', (req, res) => {
  const rows = db.prepare(`SELECT r.*, c.name AS customer_name, c.company AS customer_company, c.email AS customer_email,
      (SELECT COUNT(*) FROM messages m WHERE m.request_id = r.id) AS message_count
    FROM requests r JOIN customers c ON c.id = r.customer_id ORDER BY r.updated_at DESC LIMIT 500`).all();
  res.json(rows.map((r) => ({ ...r, statusLabel: STATUSES[r.status] || r.status })));
});

function adminRequest(req, res) {
  const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(str(req.params.id, 40));
  if (!r) { res.status(404).json({ error: '요청을 찾을 수 없어요' }); return null; }
  return r;
}

admin.get('/requests/:id', (req, res) => {
  const r = adminRequest(req, res);
  if (r) res.json(requestDetail(r, { forAdmin: true }));
});

admin.post('/requests/:id/messages', json, (req, res) => {
  const r = adminRequest(req, res);
  if (!r) return;
  const body = str(req.body.body, 20000);
  const kind = ['msg', 'question', 'system'].includes(req.body.kind) ? req.body.kind : 'msg';
  if (!body) return res.status(400).json({ error: '내용이 비었어요' });
  const mid = id('m');
  db.prepare('INSERT INTO messages (id, request_id, author, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(mid, r.id, 'team', kind, body, now());
  touch(r.id);
  res.json({ id: mid });
});

admin.post('/requests/:id/status', json, (req, res) => {
  const r = adminRequest(req, res);
  if (!r) return;
  const status = String(req.body.status || '');
  if (!STATUSES[status]) return res.status(400).json({ error: '모르는 상태예요' });
  db.prepare('UPDATE requests SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), r.id);
  const note = str(req.body.note, 2000);
  db.prepare('INSERT INTO messages (id, request_id, author, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id('m'), r.id, 'team', 'system', `진행 상황: ${STATUSES[status]}${note ? ` — ${note}` : ''}`, now());
  res.json({ ok: true });
});

admin.post('/requests/:id/documents', rawUpload, (req, res) => {
  const r = adminRequest(req, res);
  if (!r) return;
  const kind = DOC_KINDS[req.get('X-Doc-Kind')] ? req.get('X-Doc-Kind') : 'other';
  const title = str(decodeURIComponent(req.get('X-Doc-Title') || DOC_KINDS[kind]), 120);
  const needsDecision = req.get('X-Doc-Decision') !== 'none';
  try {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: '빈 파일이에요' });
    const fid = saveFile({ requestId: r.id, owner: 'team', kind, name: decodeURIComponent(req.get('X-File-Name') || `${title}.pdf`), buf: req.body });
    const did = id('d');
    db.prepare('INSERT INTO documents (id, request_id, file_id, kind, title, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(did, r.id, fid, kind, title, needsDecision ? 'pending' : 'info', now());
    db.prepare('INSERT INTO messages (id, request_id, author, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id('m'), r.id, 'team', 'system', needsDecision ? `📄 「${title}」(${DOC_KINDS[kind]})을 올렸어요. 확인하고 승인하거나 수정을 요청해 주세요.` : `📎 「${title}」을 올렸어요.`, now());
    touch(r.id);
    res.json({ id: did, fileId: fid });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.status ? err.message : '파일을 저장하지 못했어요' });
  }
});

admin.get('/files/:id', (req, res) => {
  const f = db.prepare('SELECT * FROM files WHERE id = ?').get(str(req.params.id, 40));
  if (!f) return res.status(404).json({ error: '파일을 찾을 수 없어요' });
  sendFile(res, f, true);
});

admin.post('/invites', json, (req, res) => {
  const code = crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x').toUpperCase().slice(0, 8);
  const days = Math.min(Math.max(Number(req.body.days) || 14, 1), 90);
  db.prepare('INSERT INTO invites (code, note, created_at, expires_at) VALUES (?, ?, ?, ?)').run(code, str(req.body.note, 80), now(), now() + days * 86400000);
  res.json({ code, expiresAt: now() + days * 86400000 });
});
admin.get('/invites', (req, res) => {
  res.json(db.prepare(`SELECT i.*, c.name AS used_name FROM invites i LEFT JOIN customers c ON c.id = i.used_by ORDER BY i.created_at DESC LIMIT 200`).all());
});
admin.get('/customers', (req, res) => {
  res.json(db.prepare(`SELECT c.id, c.email, c.name, c.company, c.created_at, c.disabled,
    (SELECT COUNT(*) FROM requests r WHERE r.customer_id = c.id) AS request_count FROM customers c ORDER BY c.created_at DESC`).all());
});
admin.post('/customers/:id/disable', json, (req, res) => {
  const disabled = req.body.disabled === false ? 0 : 1;
  db.prepare('UPDATE customers SET disabled = ? WHERE id = ?').run(disabled, str(req.params.id, 40));
  if (disabled) db.prepare('DELETE FROM sessions WHERE customer_id = ?').run(str(req.params.id, 40));
  res.json({ ok: true });
});
admin.get('/stats', (req, res) => {
  res.json({
    customers: db.prepare('SELECT COUNT(*) AS n FROM customers').get().n,
    requests: db.prepare('SELECT COUNT(*) AS n FROM requests').get().n,
    lastEvent: db.prepare('SELECT MAX(id) AS id FROM events').get().id || 0,
    diskMb: Math.round(fs.readdirSync(FILES_DIR).reduce((s, f) => s + fs.statSync(path.join(FILES_DIR, f)).size, 0) / 1048576),
  });
});

app.use('/api/admin', admin);
app.get('/api/health', (req, res) => res.json({ ok: true, name: PORTAL_NAME }));
app.use('/api', api);

// 화면
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', maxAge: '5m' }));

// 오류 (내부 정보는 고객에게 보이지 않게)
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') return res.status(413).json({ error: `파일은 ${MAX_FILE_MB}MB까지 올릴 수 있어요` });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: '요청 형식이 잘못됐어요' });
  console.error(err);
  res.status(500).json({ error: '서버 오류가 났어요' });
});

// ── 정리·백업 (매일) ──────────────────────────────────────────────
function daily() {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
  const dir = path.join(DATA_DIR, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `portal-${new Date().toISOString().slice(0, 10)}.db`);
  if (!fs.existsSync(file)) {
    try { db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`); } catch (e) { console.error('백업 실패', e.message); }
  }
  const keep = Number(process.env.BACKUP_KEEP_DAYS || 14);
  fs.readdirSync(dir).filter((f) => f.endsWith('.db')).sort().slice(0, -keep).forEach((f) => fs.unlinkSync(path.join(dir, f)));
}
daily();
setInterval(daily, 6 * 60 * 60 * 1000).unref();

const server = app.listen(PORT, () => console.log(`${PORTAL_NAME} — http://0.0.0.0:${PORT} (데이터: ${DATA_DIR})`));
server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `EADDRINUSE: 포트 ${PORT}을(를) 다른 프로그램이 쓰고 있어요` : `서버를 켜지 못했어요: ${err.message}`);
  process.exit(1);
});
const stop = () => { server.close(() => { db.close(); process.exit(0); }); setTimeout(() => process.exit(0), 5000).unref(); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

module.exports = { app, STATUSES };
