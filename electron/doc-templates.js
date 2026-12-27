// 📄 고객 문서 템플릿: 요구사항 정의서 · 견적서 · 납품 확인서
// AI는 내용(JSON)만 만들고, 모양은 항상 이 템플릿으로 → 문서 품질이 일정하고 HTML 주입 걱정이 없다 (모든 값 이스케이프).

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const arr = (v) => (Array.isArray(v) ? v : []);
const won = (n) => `${Math.round(Number(n) || 0).toLocaleString('ko-KR')}원`;
const today = () => new Date().toISOString().slice(0, 10);

const CSS = `
@page { size: A4; margin: 18mm 16mm; }
* { box-sizing: border-box; }
body { font-family: 'Malgun Gothic', 'Noto Sans CJK KR', 'Noto Sans KR', sans-serif; font-size: 10.5pt; line-height: 1.6; color: #1d2430; margin: 0; }
h1 { font-size: 22pt; margin: 0 0 3mm; }
h2 { font-size: 13pt; margin: 7mm 0 3mm; padding-bottom: 1.5mm; border-bottom: 2px solid #2f5bd3; color: #1b3a8f; break-after: avoid; }
h3 { font-size: 11pt; margin: 4mm 0 2mm; break-after: avoid; }
p { margin: 0 0 2.5mm; }
ul { margin: 0 0 3mm; padding-left: 5mm; } li { margin-bottom: 0.8mm; }
table { width: 100%; border-collapse: collapse; margin: 2mm 0 4mm; font-size: 9.5pt; }
tr { break-inside: avoid; }
th, td { border: 1px solid #c9d1df; padding: 1.8mm 2.2mm; vertical-align: top; text-align: left; }
th { background: #eef2fb; color: #1b3a8f; }
.cover { border: 1px solid #c9d1df; border-left: 6px solid #2f5bd3; padding: 6mm 7mm; border-radius: 2mm; margin-bottom: 5mm; }
.kind { font-size: 9.5pt; color: #2f5bd3; font-weight: 700; letter-spacing: 1px; }
.muted { color: #5b6473; } .small { font-size: 9pt; }
.status { display: inline-block; background: #fff1cc; color: #8a5a00; font-weight: 700; padding: 0.5mm 3mm; border-radius: 3mm; font-size: 9pt; }
.meta td:first-child { width: 28%; background: #f6f8fc; font-weight: 700; }
.tag { display: inline-block; padding: 0 2mm; border-radius: 2mm; font-size: 8.5pt; font-weight: 700; }
.must { background: #fde3e1; color: #a5281b; } .should { background: #fff1cc; color: #8a5a00; } .could { background: #e3f1e7; color: #1f6b3a; }
.id { white-space: nowrap; font-weight: 700; color: #1b3a8f; }
.note { background: #f6f8fc; border-left: 4px solid #2f5bd3; padding: 2.5mm 3.5mm; margin: 2mm 0 4mm; font-size: 9.5pt; break-inside: avoid; }
.q { border: 1px solid #c9d1df; border-radius: 2mm; padding: 2.5mm 3.5mm; margin-bottom: 2.5mm; break-inside: avoid; }
.q b { display: block; } .q .why { font-size: 8.5pt; color: #5b6473; }
.opt { display: inline-block; margin: 0.6mm 5mm 0.6mm 0; font-size: 9.5pt; }
.box { display: inline-block; width: 3.4mm; height: 3.4mm; border: 1.2px solid #1d2430; border-radius: 0.6mm; vertical-align: -0.5mm; margin-right: 1.2mm; }
.flow { display: flex; flex-wrap: wrap; gap: 1.5mm; align-items: center; font-size: 9pt; margin: 2mm 0 3mm; }
.flow span.s { border: 1px solid #9fb0d4; border-radius: 1.5mm; padding: 1.5mm 2.5mm; }
.flow span.a { color: #2f5bd3; font-weight: 700; }
.total td { font-weight: 700; background: #f6f8fc; }
.num { text-align: right; white-space: nowrap; }
.sign td { height: 15mm; }
.two { display: flex; gap: 4mm; } .two > div { flex: 1; }
`;

function page(title, body) {
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`;
}
const prio = (p) => {
  const k = String(p || '').toLowerCase();
  const cls = k.startsWith('must') ? 'must' : k.startsWith('could') ? 'could' : 'should';
  return `<span class="tag ${cls}">${cls[0].toUpperCase() + cls.slice(1)}</span>`;
};
const rows = (list, cols) => arr(list).map((r) => `<tr>${cols.map((c) => `<td${c.cls ? ` class="${c.cls}"` : ''}>${c.html ? c.html(r) : esc(r[c.key])}</td>`).join('')}</tr>`).join('');

function metaTable(m) {
  return `<table class="meta">
<tr><td>문서 번호</td><td>${esc(m.docNo)}</td></tr>
<tr><td>버전 / 작성일</td><td>${esc(m.version)} / ${esc(m.date || today())}</td></tr>
<tr><td>고객</td><td>${esc(m.customer)}</td></tr>
<tr><td>작성</td><td>${esc(m.company)} 고객팀</td></tr>
${m.extra || ''}</table>`;
}

/** 요구사항 정의서 */
function specHtml(spec, m) {
  const s = spec || {};
  const body = `
<div class="cover"><div class="kind">요구사항 정의서 · Software Requirements Specification</div>
<h1>${esc(s.title || m.requestTitle)}</h1><p class="muted">${esc(s.subtitle || '')}</p>
<span class="status">${esc(m.version)} · 고객 검토 요청</span></div>
${metaTable({ ...m, extra: `<tr><td>회신 요청</td><td>문서를 확인한 뒤 포털에서 <b>승인</b>하거나 <b>수정 요청</b>을 보내 주세요.${arr(s.questions).length ? ' 「확인 필요 사항」에 답해 주시면 반영해 다음 버전을 보내 드립니다.' : ''}</td></tr>` })}
<div class="note"><b>진행 방식:</b> 이 문서로 범위를 합의한 뒤 개발을 시작합니다. 승인 뒤에 새로 생긴 요구는 「변경 요청」으로 받아 범위와 일정에 미치는 영향을 알려 드리고 다시 합의합니다.</div>

<h2>1. 개요</h2>
${arr(s.background).length ? `<h3>배경</h3><ul>${arr(s.background).map((b) => `<li>${esc(b)}</li>`).join('')}</ul>` : ''}
${s.goal ? `<h3>목표</h3><p>${esc(s.goal)}</p>` : ''}
<h3>범위</h3><div class="two">
<div><table><tr><th>포함</th></tr><tr><td>${arr(s.inScope).map(esc).join('<br>') || '-'}</td></tr></table></div>
<div><table><tr><th>제외 (이번에 하지 않는 것)</th></tr><tr><td>${arr(s.outScope).map(esc).join('<br>') || '-'}</td></tr></table></div></div>
${arr(s.users).length ? `<h3>사용자</h3><table><tr><th style="width:26%">누구</th><th>하는 일</th></tr>${rows(s.users, [{ key: 'who' }, { key: 'does' }])}</table>` : ''}

<h2>2. 기능 요구사항</h2>
<p class="small muted">우선순위: ${prio('must')} 없으면 출시 불가 · ${prio('should')} 꼭 넣고 싶음 · ${prio('could')} 여유가 있으면</p>
<table><tr><th style="width:9%">ID</th><th style="width:22%">요구사항</th><th>설명</th><th style="width:11%">우선순위</th></tr>
${rows(s.functional, [{ key: 'id', cls: 'id' }, { key: 'name' }, { key: 'desc' }, { html: (r) => prio(r.priority) }])}</table>

${arr(s.nonFunctional).length ? `<h2>3. 비기능 요구사항</h2><table><tr><th style="width:9%">ID</th><th style="width:18%">항목</th><th>기준</th></tr>${rows(s.nonFunctional, [{ key: 'id', cls: 'id' }, { key: 'item' }, { key: 'criteria' }])}</table>` : ''}

${arr(s.flow).length ? `<h2>4. 화면 흐름 (초안)</h2><div class="flow">${arr(s.flow).map((f) => `<span class="s">${esc(f)}</span>`).join('<span class="a">→</span>')}</div>` : ''}

<h2>5. 수용 기준</h2><p class="small">시연·검수 때 아래 항목이 모두 통과하면 완료로 봅니다.</p>
<table><tr><th style="width:9%">ID</th><th>상황 (Given)</th><th>행동 (When)</th><th>결과 (Then)</th></tr>
${rows(s.acceptance, [{ key: 'id', cls: 'id' }, { key: 'given' }, { key: 'when' }, { key: 'then' }])}</table>

${arr(s.schedule).length ? `<h2>6. 일정 (안)</h2><table><tr><th style="width:14%">단계</th><th style="width:22%">시점</th><th>내용</th></tr>${rows(s.schedule, [{ key: 'step' }, { key: 'when' }, { key: 'content' }])}</table>` : ''}

${arr(s.questions).length ? `<h2>7. 확인 필요 사항</h2><p>아래 답에 따라 범위와 일정이 달라집니다. 포털 대화에 "Q1 ..., Q2 ..."처럼 답해 주세요.</p>
${arr(s.questions).map((q, i) => `<div class="q"><b>Q${i + 1}. ${esc(q.q)}</b>${q.why ? `<div class="why">${esc(q.why)}</div>` : ''}${arr(q.options).map((o) => `<span class="opt"><span class="box"></span>${esc(o)}</span>`).join('')}</div>`).join('')}` : ''}

${arr(s.risks).length ? `<h2>8. 리스크와 대응</h2><table><tr><th style="width:9%">ID</th><th style="width:34%">리스크</th><th>대응</th></tr>${rows(s.risks, [{ key: 'id', cls: 'id' }, { key: 'risk' }, { key: 'mitigation' }])}</table>` : ''}

<h2>승인</h2><p class="small">포털의 「승인」 버튼이 서명을 대신합니다 (승인자 이름과 시각이 기록됩니다).</p>
<table class="sign"><tr><th>구분</th><th>이름</th><th>승인 일시</th></tr><tr><td>고객</td><td>${esc(m.customer)}</td><td></td></tr><tr><td>${esc(m.company)}</td><td>CEO</td><td></td></tr></table>`;
  return page(`${s.title || m.requestTitle} 요구사항 정의서`, body);
}

/** 견적서: AI가 항목·작업일수를 제안하고, 금액은 CEO가 정한 1인일 단가로 계산 */
function quoteHtml(q, m) {
  const items = arr(q.items).map((it) => ({ ...it, days: Math.max(0, Number(it.days) || 0) }));
  const rate = Number(m.dayRate) || 0;
  const subtotal = items.reduce((s, it) => s + it.days * rate, 0);
  const vat = Math.round(subtotal * 0.1);
  const body = `
<div class="cover"><div class="kind">견적서 · Quotation</div><h1>${esc(q.title || m.requestTitle)}</h1>
<p class="muted">${esc(q.summary || '')}</p><span class="status">${esc(m.version)} · 고객 검토 요청</span></div>
${metaTable({ ...m, extra: `<tr><td>유효 기간</td><td>작성일로부터 ${esc(q.validDays || 30)}일</td></tr><tr><td>예상 기간</td><td>${esc(q.period || '-')}</td></tr>` })}
<h2>1. 견적 내역</h2>
<table><tr><th style="width:6%">No</th><th style="width:26%">항목</th><th>내용</th><th style="width:10%" class="num">작업일</th><th style="width:16%" class="num">금액</th></tr>
${items.map((it, i) => `<tr><td>${i + 1}</td><td>${esc(it.name)}</td><td>${esc(it.desc)}</td><td class="num">${it.days}</td><td class="num">${won(it.days * rate)}</td></tr>`).join('')}
<tr class="total"><td colspan="3">공급가액 (1인일 ${won(rate)} 기준)</td><td class="num">${items.reduce((s, it) => s + it.days, 0)}</td><td class="num">${won(subtotal)}</td></tr>
<tr class="total"><td colspan="4">부가세 (10%)</td><td class="num">${won(vat)}</td></tr>
<tr class="total"><td colspan="4">합계</td><td class="num">${won(subtotal + vat)}</td></tr></table>
${arr(q.notes).length ? `<h2>2. 조건</h2><ul>${arr(q.notes).map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
<div class="note">견적은 요구사항 정의서 ${esc(m.specVersion || '')} 기준입니다. 범위가 바뀌면 변경 요청으로 다시 견적합니다.</div>
<h2>승인</h2><table class="sign"><tr><th>구분</th><th>이름</th><th>승인 일시</th></tr><tr><td>고객</td><td>${esc(m.customer)}</td><td></td></tr><tr><td>${esc(m.company)}</td><td>CEO</td><td></td></tr></table>`;
  return { html: page(`${q.title || m.requestTitle} 견적서`, body), subtotal, vat, total: subtotal + vat };
}

/** 납품 확인서 (검수 승인용) */
function deliveryHtml(d, m) {
  const body = `
<div class="cover"><div class="kind">납품 확인서 · Delivery Acceptance</div><h1>${esc(m.requestTitle)}</h1>
<span class="status">검수 요청</span></div>
${metaTable(m)}
<h2>1. 납품물</h2><table><tr><th style="width:30%">항목</th><th>설명</th></tr>${rows(d.items, [{ key: 'name' }, { key: 'desc' }])}</table>
<h2>2. 수용 기준 확인</h2><table><tr><th style="width:12%">ID</th><th>기준</th><th style="width:16%">결과</th></tr>${rows(d.checks, [{ key: 'id', cls: 'id' }, { key: 'criteria' }, { key: 'result' }])}</table>
${arr(d.notes).length ? `<h2>3. 참고</h2><ul>${arr(d.notes).map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
<div class="note">확인 후 포털에서 「승인」을 누르면 검수가 완료되고 납품이 확정됩니다. 문제가 있으면 「수정 요청」으로 알려 주세요.</div>`;
  return page(`${m.requestTitle} 납품 확인서`, body);
}

/** 정의서 JSON → 프로젝트에 넣을 REQUIREMENTS.md */
function specMarkdown(spec, m) {
  const s = spec || {};
  const L = [`# ${s.title || m.requestTitle} — 요구사항 정의서 ${m.version}`, '', `고객: ${m.customer} · 승인: ${m.approvedBy || '-'}`, ''];
  if (s.goal) L.push('## 목표', s.goal, '');
  L.push('## 범위', ...arr(s.inScope).map((x) => `- 포함: ${x}`), ...arr(s.outScope).map((x) => `- 제외: ${x}`), '');
  L.push('## 기능 요구사항', ...arr(s.functional).map((f) => `- [${f.priority}] ${f.id} ${f.name}: ${f.desc}`), '');
  if (arr(s.nonFunctional).length) L.push('## 비기능 요구사항', ...arr(s.nonFunctional).map((n) => `- ${n.id} ${n.item}: ${n.criteria}`), '');
  if (arr(s.flow).length) L.push('## 화면 흐름', arr(s.flow).join(' → '), '');
  L.push('## 수용 기준 (모두 통과해야 완료)', ...arr(s.acceptance).map((a) => `- ${a.id}: Given ${a.given} / When ${a.when} / Then ${a.then}`), '');
  return L.join('\n');
}

module.exports = { specHtml, quoteHtml, deliveryHtml, specMarkdown, esc };
