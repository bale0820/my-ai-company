const assert = require('assert');
const B = process.env.PORTAL_URL || 'http://127.0.0.1:8099', T = process.env.ADMIN_TOKEN || 'x'.repeat(40);
let cookie = '';
async function c(path, { method = 'GET', body, raw, headers = {}, admin, noHdr } = {}) {
  const h = { ...headers };
  if (!noHdr) h['X-Requested-With'] = 'myco-portal';
  if (admin) h.Authorization = 'Bearer ' + (admin === true ? T : admin);
  if (cookie && !admin) h.Cookie = cookie;
  let b;
  if (raw) b = raw; else if (body) { b = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
  const r = await fetch(B + path, { method, headers: h, body: b });
  const sc = r.headers.get('set-cookie'); if (sc && !admin) cookie = sc.split(';')[0];
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, data: ct.includes('json') ? await r.json() : await r.arrayBuffer(), headers: r.headers };
}
(async () => {
  let r = await c('/api/admin/invites', { method: 'POST', body: { note: 'A사' }, admin: 'wrong' + 'y'.repeat(35) });
  assert.equal(r.status, 401);
  r = await c('/api/admin/invites', { method: 'POST', body: { note: 'A사', days: 7 }, admin: true }); assert.equal(r.status, 200); const code = r.data.code; console.log('invite', code);
  r = await c('/api/signup', { method: 'POST', body: { invite: 'BAD', email: 'a@b.com', name: '김고객', password: '1234567890' } }); assert.equal(r.status, 400);
  r = await c('/api/signup', { method: 'POST', body: { invite: code, email: 'a@b.com', name: '김고객', company: 'A사', password: 'short' } }); assert.equal(r.status, 400);
  r = await c('/api/signup', { method: 'POST', body: { invite: code, email: 'A@b.com', name: '김고객', company: 'A사', password: 'goodpassword1' } }); assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await c('/api/signup', { method: 'POST', body: { invite: code, email: 'z@b.com', name: 'x', password: 'goodpassword1' } }); assert.equal(r.status, 400); // reused invite
  r = await c('/api/me'); assert.equal(r.data.email, 'a@b.com');
  r = await c('/api/requests', { method: 'POST', body: { title: 't', body: 'x' }, noHdr: true }); assert.equal(r.status, 403); // CSRF header
  r = await c('/api/requests', { method: 'POST', body: { title: '예약 웹사이트', body: '미용실 예약을 받는 웹사이트가 필요해요. 직원 3명.', budget: '100만원' } }); const rid = r.data.id; assert(rid);
  r = await c(`/api/requests/${rid}/files`, { method: 'POST', raw: Buffer.from('hello'), headers: { 'X-File-Name': encodeURIComponent('메모.txt') } }); assert.equal(r.status, 200);
  r = await c(`/api/requests/${rid}/files`, { method: 'POST', raw: Buffer.from('MZ'), headers: { 'X-File-Name': 'evil.exe' } }); assert.equal(r.status, 400);
  r = await c(`/api/requests/${rid}/files`, { method: 'POST', raw: Buffer.from('<html>'), headers: { 'X-File-Name': 'x.pdf' } }); assert.equal(r.status, 400);
  r = await c(`/api/requests/${rid}/messages`, { method: 'POST', body: { body: '안녕하세요' } }); assert.equal(r.status, 200);
  // admin side
  r = await c('/api/admin/events?after=0', { admin: true }); console.log('events', r.data.map(e => e.type).join(','));
  const last = r.data.at(-1).id;
  r = await c(`/api/admin/requests/${rid}`, { admin: true }); assert.equal(r.data.customer.name, '김고객'); assert.equal(r.data.files.length, 1);
  r = await c(`/api/admin/requests/${rid}/messages`, { method: 'POST', body: { body: '예약은 몇 분 단위인가요?', kind: 'question' }, admin: true }); assert.equal(r.status, 200);
  r = await c(`/api/admin/requests/${rid}/status`, { method: 'POST', body: { status: 'waiting_customer' }, admin: true }); assert.equal(r.status, 200);
  r = await c(`/api/admin/requests/${rid}/documents`, { method: 'POST', raw: Buffer.from('%PDF-1.4 fake'), headers: { 'X-Doc-Kind': 'spec', 'X-Doc-Title': encodeURIComponent('요구사항 정의서 v0.1'), 'X-File-Name': encodeURIComponent('spec.pdf') }, admin: true }); assert.equal(r.status, 200); const did = r.data.id; const fid = r.data.fileId;
  // other customer can't see
  const saved = cookie; cookie = '';
  r = await c('/api/admin/invites', { method: 'POST', body: {}, admin: true }); const code2 = r.data.code;
  r = await c('/api/signup', { method: 'POST', body: { invite: code2, email: 'other@b.com', name: '박고객', password: 'goodpassword2' } });
  r = await c(`/api/requests/${rid}`); assert.equal(r.status, 404);
  r = await c(`/api/files/${fid}`); assert.equal(r.status, 404);
  r = await c(`/api/documents/${did}/decision`, { method: 'POST', body: { decision: 'approved', name: 'x' } }); assert.equal(r.status, 404);
  cookie = saved;
  r = await c(`/api/requests/${rid}`); assert.equal(r.data.documents[0].status, 'pending'); assert.equal(r.data.status, 'waiting_customer');
  r = await c(`/api/files/${fid}`); assert.equal(r.status, 200); console.log('file headers', r.headers.get('content-type'), r.headers.get('content-disposition'));
  r = await c(`/api/documents/${did}/decision`, { method: 'POST', body: { decision: 'approved' } }); assert.equal(r.status, 400); // name required
  r = await c(`/api/documents/${did}/decision`, { method: 'POST', body: { decision: 'approved', name: '김고객' } }); assert.equal(r.status, 200);
  r = await c(`/api/documents/${did}/decision`, { method: 'POST', body: { decision: 'changes', comment: 'x' } }); assert.equal(r.status, 400);
  r = await c(`/api/admin/events?after=${last}`, { admin: true }); console.log('new events', r.data.map(e => `${e.type}${e.data.decision ? ':' + e.data.decision : ''}`).join(','));
  r = await c('/api/admin/stats', { admin: true }); console.log('stats', r.data);
  // login limiter & wrong pw
  cookie = '';
  r = await c('/api/login', { method: 'POST', body: { email: 'a@b.com', password: 'nope' } }); assert.equal(r.status, 401);
  r = await c('/api/login', { method: 'POST', body: { email: 'a@b.com', password: 'goodpassword1' } }); assert.equal(r.status, 200);
  r = await c('/api/requests'); assert.equal(r.data.length, 1); console.log('list', r.data[0].statusLabel);
  r = await c('/'); console.log('index', r.status, r.headers.get('content-security-policy').slice(0, 40));
  console.log('ALL OK');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
