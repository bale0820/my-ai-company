// 📱 폰 리모컨 서버: 같은 Wi-Fi의 폰 브라우저에서 결재·지시·작업 보드를 다룬다.
// 보안: 비밀 토큰이 있어야만 접근 가능. 집 Wi-Fi처럼 믿을 수 있는 네트워크에서만 켠다.
const express = require('express');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const QRCode = require('qrcode');

let server = null;
let current = { port: null, token: null };
let lastError = null;
let qrCache = { url: null, dataUrl: null };
const clients = new Set(); // SSE로 연결된 폰들

// 토큰 비교 (타이밍 공격 방지용 상수 시간 비교)
function tokenOk(given) {
  if (!given || !current.token) return false;
  const a = Buffer.from(String(given));
  const b = Buffer.from(current.token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const n of list || []) if (n.family === 'IPv4' && !n.internal) out.push(n.address);
  }
  // 집 공유기 주소(192.168.x.x)를 맨 앞에
  return out.sort((a, b) => (b.startsWith('192.168.') ? 1 : 0) - (a.startsWith('192.168.') ? 1 : 0));
}

function buildApp(company) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.disable('x-powered-by');

  // 폰 화면 (토큰은 주소의 # 뒤에 있어서 서버 로그에 남지 않는다)
  const page = fs.readFileSync(path.join(__dirname, 'remote-page.html'), 'utf8');
  app.get(['/', '/m'], (req, res) => res.type('html').send(page));

  // 여기부터는 토큰 필요
  app.use('/api', (req, res, next) => {
    if (tokenOk(req.get('x-token') || req.query.t)) return next();
    res.status(401).json({ error: '토큰이 올바르지 않아요. PC 설정에서 QR을 다시 찍어 주세요.' });
  });

  const wrap = (fn) => async (req, res) => {
    try {
      res.json((await fn(req)) ?? { ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  };
  // 오래 걸리는 작업은 바로 "접수" 응답하고, 결과는 실시간 이벤트로 보낸다
  const fireAndForget = (fn) => wrap(async (req) => {
    Promise.resolve().then(() => fn(req)).catch(() => {});
    return { accepted: true };
  });

  app.get('/api/state', wrap(() => {
    const u = company.usageSummary();
    return {
      agents: company.listAgents(),
      departments: company.listDepartments().map(({ id, name, icon }) => ({ id, name, icon })),
      projects: company.listProjects().map((p) => p.name),
      approvals: company.listApprovals(),
      busy: company.busyKeys(),
      usage: { apiCostUsd: u.apiCostUsd, savedUsd: u.savedUsd, budgetUsd: u.budgetUsd },
    };
  }));
  app.get('/api/history', wrap((req) => company.getHistory(req.query.agentId, req.query.project || '').slice(-80)));
  app.post('/api/chat', fireAndForget((req) => company.chat(req.body.agentId, String(req.body.message || '').slice(0, 4000))));
  app.post('/api/work', fireAndForget((req) => company.work(req.body.agentId, req.body.project, String(req.body.message || '').slice(0, 4000))));
  app.post('/api/stop', wrap((req) => company.stop(req.body.agentId, req.body.project)));
  app.post('/api/approvals/:id', wrap((req) => company.respondApproval(req.params.id, req.body.approved, req.body.reason, 'phone')));
  app.get('/api/tasks', wrap((req) => company.listTasks(req.query.project)));
  app.post('/api/tasks', wrap((req) => company.createTask(req.body)));
  app.post('/api/tasks/:id', wrap((req) => company.updateTask(req.params.id, req.body)));
  app.post('/api/tasks/:id/run', fireAndForget((req) => company.runTask(req.params.id)));

  // 실시간 이벤트 (Server-Sent Events)
  app.get('/api/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000); // 연결 유지
    req.on('close', () => {
      clearInterval(ping);
      clients.delete(res);
    });
  });

  return app;
}

function send(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data ?? {})}\n\n`;
  for (const res of clients) res.write(msg);
}

let subscribed = false;
function subscribe(company) {
  if (subscribed) return;
  subscribed = true;
  const forward = ['agent-event', 'approval-request', 'approval-resolved', 'busy-changed', 'tasks-changed', 'agents-changed'];
  for (const ev of forward) company.bus.on(ev, (data) => clients.size && send(ev, data));
}

async function start({ company, port, token }) {
  if (server && current.port === port && current.token === token) return status();
  await stop();
  subscribe(company);
  current = { port, token };
  lastError = null;
  await new Promise((resolve, reject) => {
    const s = buildApp(company).listen(port, '0.0.0.0', () => resolve());
    s.on('error', (err) => {
      server = null;
      reject(new Error(err.code === 'EADDRINUSE' ? `포트 ${port}를 다른 프로그램이 쓰고 있어요. 다른 포트로 바꿔 주세요.` : err.message));
    });
    server = s;
  });
  return status();
}

async function stop() {
  for (const res of clients) res.end();
  clients.clear();
  if (!server) return;
  await new Promise((r) => server.close(() => r()));
  server = null;
}

function setError(msg) {
  lastError = msg;
}

async function status() {
  const urls = server ? lanAddresses().map((ip) => `http://${ip}:${current.port}/m#t=${current.token}`) : [];
  if (urls[0] && qrCache.url !== urls[0]) qrCache = { url: urls[0], dataUrl: await QRCode.toDataURL(urls[0], { margin: 1, width: 220 }) };
  return { running: !!server, port: current.port, urls, qr: urls[0] ? qrCache.dataUrl : null, error: lastError, clients: clients.size };
}

module.exports = { start, stop, status, setError, _buildApp: buildApp };
