// 고객 포털 화면 (프레임워크 없이 — 가볍고, 사용자 글은 항상 textContent로만 넣는다)
'use strict';

const $app = document.getElementById('app');
const $nav = document.getElementById('nav');
let info = { name: '고객 포털', statuses: {}, docKinds: {}, maxFileMb: 20, openSignup: false };
let me = null;
let pollTimer = null;

// ── 도구 ──
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
async function api(path, { method = 'GET', body, raw, headers = {} } = {}) {
  const opts = { method, headers: { 'X-Requested-With': 'myco-portal', ...headers }, credentials: 'same-origin' };
  if (raw) opts.body = raw;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
  const res = await fetch('/api' + path, opts);
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const err = new Error((data && data.error) || `오류가 났어요 (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}
function toast(text) {
  const t = document.getElementById('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2600);
}
const fmt = (ms) => new Date(ms).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);
function render(...nodes) {
  $app.replaceChildren(...nodes.flat().filter(Boolean));
  window.scrollTo(0, 0);
}
function badge(status) {
  return h('span', { class: `badge s-${status}` }, info.statuses[status] || status);
}
function errorBox() { return h('div', { class: 'err', role: 'alert' }); }
async function guard(btn, errEl, fn) {
  btn.disabled = true;
  if (errEl) errEl.textContent = '';
  try { await fn(); } catch (e) { if (errEl) errEl.textContent = e.message; else toast(e.message); } finally { btn.disabled = false; }
}

// ── 화면: 로그인 / 가입 ──
function loginView() {
  const email = h('input', { type: 'email', autocomplete: 'email', required: true });
  const pw = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const err = errorBox();
  const btn = h('button', { class: 'full', type: 'submit' }, '로그인');
  const form = h('form', { class: 'card auth', onsubmit: (e) => {
    e.preventDefault();
    guard(btn, err, async () => { await api('/login', { method: 'POST', body: { email: email.value, password: pw.value } }); await loadMe(); location.hash = '#/'; });
  } },
    h('h1', {}, '로그인'),
    h('label', {}, '이메일'), email,
    h('label', {}, '비밀번호'), pw,
    btn, err,
    h('p', { class: 'hint' }, '처음이신가요? ', h('a', { href: '#/signup' }, '초대 코드로 가입하기')));
  render(form);
  email.focus();
}

function signupView() {
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const invite = h('input', { value: q.get('code') || '', autocomplete: 'off', placeholder: '예: 7K2QX9MB', required: !info.openSignup });
  const name = h('input', { autocomplete: 'name', required: true });
  const company = h('input', { autocomplete: 'organization', placeholder: '선택' });
  const email = h('input', { type: 'email', autocomplete: 'email', required: true });
  const pw = h('input', { type: 'password', autocomplete: 'new-password', minlength: '10', required: true });
  const err = errorBox();
  const btn = h('button', { class: 'full', type: 'submit' }, '가입하기');
  render(h('form', { class: 'card auth', onsubmit: (e) => {
    e.preventDefault();
    guard(btn, err, async () => {
      await api('/signup', { method: 'POST', body: { invite: invite.value, name: name.value, company: company.value, email: email.value, password: pw.value } });
      await loadMe();
      location.hash = '#/new';
      toast('가입했어요. 첫 요청을 보내 보세요.');
    });
  } },
    h('h1', {}, '가입하기'),
    h('label', {}, info.openSignup ? '초대 코드 (있으면)' : '초대 코드'), invite,
    h('label', {}, '이름'), name,
    h('label', {}, '회사·팀 이름'), company,
    h('label', {}, '이메일'), email,
    h('label', {}, '비밀번호 (10자 이상)'), pw,
    btn, err,
    h('p', { class: 'hint' }, '이미 계정이 있나요? ', h('a', { href: '#/login' }, '로그인'))));
}

// ── 화면: 요청 목록 ──
async function listView() {
  const rows = await api('/requests');
  render(
    h('div', { class: 'spread' }, h('h1', {}, '내 요청'), h('a', { class: 'btn', href: '#/new' }, '+ 새 요청')),
    rows.length
      ? h('div', {}, rows.map((r) => h('a', { class: 'card list-item', href: `#/r/${encodeURIComponent(r.id)}` },
          h('div', { class: 'spread' },
            h('b', {}, r.title, r.pending_docs ? h('span', { class: 'pill' }, `확인할 문서 ${r.pending_docs}`) : null),
            badge(r.status)),
          h('div', { class: 'small muted' }, `요청 ${fmt(r.created_at)} · 최근 ${fmt(r.updated_at)}`))))
      : h('div', { class: 'card' }, h('p', {}, '아직 요청이 없어요.'), h('p', { class: 'muted small' }, '만들고 싶은 프로그램이나 고치고 싶은 점을 편하게 적어 보내 주세요. 담당 팀이 정리해서 확인 질문과 요구사항 정의서를 보내 드려요.')),
  );
}

// ── 화면: 새 요청 ──
function newView() {
  const title = h('input', { maxlength: '120', placeholder: '예: 매장 예약 관리 웹사이트', required: true });
  const body = h('textarea', { maxlength: '20000', required: true, placeholder: '무엇을 만들고 싶은지, 누가 쓰는지, 꼭 필요한 기능, 참고할 사이트 등을 적어 주세요.\n정리되지 않아도 괜찮아요. 담당 팀이 질문으로 함께 정리해 드려요.' });
  const budget = h('input', { maxlength: '60', placeholder: '선택 · 예: 100만 원 안팎' });
  const deadline = h('input', { maxlength: '60', placeholder: '선택 · 예: 3월 말까지' });
  const files = h('input', { type: 'file', multiple: true });
  const err = errorBox();
  const btn = h('button', { type: 'submit' }, '요청 보내기');
  render(h('form', { class: 'card', onsubmit: (e) => {
    e.preventDefault();
    guard(btn, err, async () => {
      const r = await api('/requests', { method: 'POST', body: { title: title.value, body: body.value, budget: budget.value, deadline: deadline.value } });
      for (const f of files.files) await upload(r.id, f);
      toast('요청을 보냈어요');
      location.hash = `#/r/${encodeURIComponent(r.id)}`;
    });
  } },
    h('h1', {}, '새 요청'),
    h('label', {}, '제목'), title,
    h('label', {}, '내용'), body,
    h('div', { class: 'row' },
      h('div', { style: 'flex:1;min-width:200px' }, h('label', {}, '예산'), budget),
      h('div', { style: 'flex:1;min-width:200px' }, h('label', {}, '희망 일정'), deadline)),
    h('label', {}, `참고 파일 (선택 · 파일당 ${info.maxFileMb}MB까지)`), files,
    h('div', { class: 'row', style: 'margin-top:16px' }, btn, h('a', { class: 'btn ghost', href: '#/' }, '취소')), err));
  title.focus();
}

async function upload(requestId, file) {
  if (file.size > info.maxFileMb * 1048576) throw new Error(`${file.name}: ${info.maxFileMb}MB보다 커요`);
  await api(`/requests/${encodeURIComponent(requestId)}/files`, { method: 'POST', raw: file, headers: { 'X-File-Name': encodeURIComponent(file.name), 'Content-Type': 'application/octet-stream' } });
}

// ── 화면: 요청 상세 ──
const FLOW = ['received', 'reviewing', 'spec_review', 'approved', 'in_progress', 'demo', 'delivered'];
function stepsBar(status) {
  const idx = FLOW.indexOf(status === 'waiting_customer' ? 'reviewing' : status);
  return h('div', { class: 'steps', 'aria-label': '진행 단계' }, FLOW.map((s, i) => h('span', { class: idx < 0 ? '' : i < idx ? 'done' : i === idx ? 'now' : '' }, info.statuses[s])));
}

function docCard(d, r, reload) {
  const label = info.docKinds[d.kind] || '문서';
  const isFile = d.status === 'info' && !/\.pdf$/i.test(d.title);
  const open = h('a', { class: 'btn ghost', href: `/api/files/${encodeURIComponent(d.file_id)}${isFile ? '?download=1' : ''}`, target: '_blank', rel: 'noopener' }, isFile ? '⬇️ 받기' : '📄 열어 보기');
  const head = h('div', { class: 'spread' }, h('div', {}, h('b', {}, d.title), h('div', { class: 'small muted' }, `${label} · ${fmt(d.created_at)}`)), open);
  if (d.status === 'approved') return h('div', { class: 'doc approved' }, head, h('div', { class: 'small' }, `✅ ${fmt(d.decided_at)} ${d.decided_name} 님이 승인`));
  if (d.status === 'changes') return h('div', { class: 'doc' }, head, h('div', { class: 'small' }, `✏️ 수정 요청함 (${fmt(d.decided_at)}): ${d.comment}`));
  if (d.status !== 'pending') return h('div', { class: 'doc' }, head);
  const name = h('input', { placeholder: '승인하는 분 이름 (서명 대신)', value: me ? me.name : '' });
  const comment = h('textarea', { placeholder: '고칠 점이나 의견 (수정 요청 시 필수)', style: 'min-height:70px' });
  const err = errorBox();
  const ok = h('button', { type: 'button', onclick: () => guard(ok, err, async () => {
    if (!confirm(`「${d.title}」을 승인할까요?\n승인한 내용을 기준으로 다음 단계가 진행되고, 이후 바뀌는 내용은 변경 요청으로 다시 협의해요.`)) return;
    await api(`/documents/${encodeURIComponent(d.id)}/decision`, { method: 'POST', body: { decision: 'approved', name: name.value, comment: comment.value } });
    toast('승인했어요'); reload();
  }) }, '✅ 승인');
  const ch = h('button', { type: 'button', class: 'ghost', onclick: () => guard(ch, err, async () => {
    await api(`/documents/${encodeURIComponent(d.id)}/decision`, { method: 'POST', body: { decision: 'changes', comment: comment.value } });
    toast('수정 요청을 보냈어요'); reload();
  }) }, '✏️ 수정 요청');
  return h('div', { class: 'doc pending' }, head,
    h('p', { class: 'small', style: 'margin:8px 0' }, '문서를 열어 확인한 뒤 승인하거나 고칠 점을 알려 주세요.'),
    name, comment, h('div', { class: 'row', style: 'margin-top:8px' }, ok, ch), err);
}

async function detailView(rid) {
  let lastJson = '';
  const box = h('div');
  render(box);
  async function load(force) {
    let r;
    try { r = await api(`/requests/${encodeURIComponent(rid)}`); } catch (e) { box.replaceChildren(h('div', { class: 'card' }, e.message, ' ', h('a', { href: '#/' }, '목록으로'))); return; }
    const sig = JSON.stringify([r.status, r.messages.length, r.files.length, r.documents.map((d) => d.status)]);
    if (!force && sig === lastJson) return;
    const typing = box.querySelector('textarea:focus, input:focus');
    if (!force && typing && typing.value) return; // 입력 중이면 화면을 바꾸지 않는다
    lastJson = sig;
    const reload = () => load(true);
    const text = h('textarea', { placeholder: '메시지·질문에 대한 답을 적어 주세요', style: 'min-height:80px' });
    const file = h('input', { type: 'file', multiple: true });
    const err = errorBox();
    const send = h('button', { type: 'submit' }, '보내기');
    const pendingDocs = r.documents.filter((d) => d.status === 'pending');
    box.replaceChildren(...[
      h('a', { href: '#/', class: 'small' }, '← 내 요청'),
      h('div', { class: 'spread', style: 'margin-top:6px' }, h('h1', { style: 'margin:0' }, r.title), badge(r.status)),
      stepsBar(r.status),
      r.status === 'waiting_customer' ? h('div', { class: 'card', style: 'border-color:#e8c66a;background:#fffaeb' }, '💬 담당 팀이 답변을 기다리고 있어요. 아래 대화에서 질문에 답해 주세요.') : null,
      r.documents.length ? h('h2', {}, `문서${pendingDocs.length ? ` · 확인할 문서 ${pendingDocs.length}개` : ''}`) : null,
      r.documents.slice().reverse().map((d) => docCard(d, r, reload)),
      h('h2', {}, '요청 내용'),
      h('div', { class: 'card' },
        h('div', { style: 'white-space:pre-wrap;word-break:break-word' }, r.body),
        (r.budget || r.deadline) ? h('div', { class: 'small muted', style: 'margin-top:8px' }, [r.budget && `예산: ${r.budget}`, r.deadline && `희망 일정: ${r.deadline}`].filter(Boolean).join(' · ')) : null,
        r.files.filter((f) => f.owner === 'customer').length ? h('div', { class: 'files small', style: 'margin-top:8px' }, '첨부: ', r.files.filter((f) => f.owner === 'customer').map((f) => h('a', { href: `/api/files/${encodeURIComponent(f.id)}`, target: '_blank', rel: 'noopener' }, `${f.name} (${kb(f.size)})`))) : null),
      h('h2', {}, '대화'),
      h('div', { class: 'thread' }, r.messages.map((m) => h('div', { class: `msg ${m.author}${m.kind === 'question' ? ' question' : ''}${m.kind === 'system' ? ' system' : ''}` },
        m.kind === 'question' ? h('b', {}, '❓ 확인 질문\n') : null,
        m.body,
        m.kind === 'system' ? null : h('div', { class: 'meta' }, `${m.author === 'customer' ? '나' : '담당 팀'} · ${fmt(m.created_at)}`)))),
      h('form', { class: 'card', style: 'margin-top:12px', onsubmit: (e) => {
        e.preventDefault();
        guard(send, err, async () => {
          if (!text.value.trim() && !file.files.length) throw new Error('내용이나 파일을 넣어 주세요');
          if (text.value.trim()) await api(`/requests/${encodeURIComponent(rid)}/messages`, { method: 'POST', body: { body: text.value } });
          for (const f of file.files) await upload(rid, f);
          text.value = '';
          file.value = '';
          await load(true);
          toast('보냈어요');
        });
      } }, text, h('div', { class: 'spread', style: 'margin-top:8px' }, file, send), err),
    ].flat().filter(Boolean));
  }
  await load(true);
  pollTimer = setInterval(() => { if (!document.hidden) load(false); }, 20000);
}

// ── 시작·이동 ──
async function loadMe() {
  try { me = await api('/me'); } catch { me = null; }
  $nav.replaceChildren(...(me
    ? [h('span', { class: 'muted who' }, `${me.name}${me.company ? ` · ${me.company}` : ''}`), h('button', { class: 'ghost', onclick: async () => { await api('/logout', { method: 'POST' }); me = null; location.hash = '#/login'; loadMe(); } }, '로그아웃')]
    : []));
}

async function route() {
  clearInterval(pollTimer);
  const hash = location.hash.replace(/^#/, '') || '/';
  const pathOnly = hash.split('?')[0];
  try {
    if (pathOnly === '/signup') return signupView();
    if (!me) return loginView();
    if (pathOnly === '/new') return newView();
    const m = /^\/r\/(.+)$/.exec(pathOnly);
    if (m) return await detailView(decodeURIComponent(m[1]));
    return await listView();
  } catch (e) {
    if (e.status === 401) { me = null; return loginView(); }
    render(h('div', { class: 'card' }, e.message));
  }
}

(async () => {
  try { info = await api('/info'); } catch {}
  document.title = info.name;
  document.getElementById('brand').textContent = info.name;
  await loadMe();
  window.addEventListener('hashchange', route);
  route();
})();
