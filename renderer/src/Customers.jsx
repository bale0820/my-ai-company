import React, { useEffect, useRef, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const STATUS = {
  received: '접수', reviewing: '검토 중', waiting_customer: '답변 기다림', spec_review: '문서 확인 요청', approved: '승인됨',
  in_progress: '개발 중', demo: '시연·검수', delivered: '납품 완료', on_hold: '보류', cancelled: '취소',
};
const DOC = { spec: '📄 요구사항 정의서', quote: '💰 견적서', delivery: '📦 납품 확인서' };
const DOC_STATUS = { draft: '보내기 전', pending: '고객 확인 중', approved: '✅ 고객 승인', changes: '✏️ 수정 요청', info: '참고' };
const fmt = (ms) => (ms ? new Date(ms).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const won = (n) => `${Math.round(n || 0).toLocaleString('ko-KR')}원`;

// 상태별 "다음 할 일" 안내 (실무 흐름)
function nextStep(r, local) {
  const docs = local.docs || [];
  const spec = [...docs].reverse().find((d) => d.kind === 'spec');
  if (local.needsCeo) return { text: '고객이 요구사항 정의서를 승인했어요. CEO 승인 → 프로젝트를 만들고 개발팀에 배정하세요.', act: 'approve' };
  if (['received', 'reviewing'].includes(r.status) && !spec) return { text: local.draft ? '고객팀이 확인 질문 초안을 만들었어요. 읽고 고친 뒤 보내세요.' : '확인 질문을 보내 요구사항을 함께 정리하세요.', act: 'draft' };
  if (r.status === 'waiting_customer') return { text: '고객의 답을 기다리는 중이에요. 답이 오면 정의서를 만드세요.', act: 'spec' };
  if (spec && spec.status === 'draft') return { text: `정의서 ${spec.version}을 열어 확인하고 고객에게 보내세요.`, act: 'docs' };
  if (spec && spec.status === 'changes') return { text: '고객이 정의서 수정을 요청했어요. 의견을 반영해 새 버전을 만드세요.', act: 'spec' };
  if (r.status === 'spec_review') return { text: '고객이 문서를 확인하는 중이에요.', act: null };
  if (r.status === 'in_progress') return { text: `「${local.projectName}」 프로젝트로 개발 중이에요. 결과가 나오면 시연을 요청하세요.`, act: 'demo' };
  if (r.status === 'demo') return { text: '시연·검수 단계예요. 결과물을 납품하고 검수 승인을 받으세요.', act: 'deliver' };
  if (r.status === 'delivered') return { text: '납품이 끝났어요. 🎉', act: null };
  return { text: '', act: null };
}

export default function Customers({ agents = [], onClose, onOpenProject, flash }) {
  const [tab, setTab] = useState('requests');
  const [sum, setSum] = useState(null);
  const [rows, setRows] = useState([]);
  const [sel, setSel] = useState(null);
  const [detail, setDetail] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');

  async function refreshSummary() {
    const s = await api.cust.summary();
    setSum(s);
    return s;
  }
  async function refreshList() {
    try {
      setRows(await api.cust.list());
      setErr('');
    } catch (e) {
      setErr(cleanError(e));
    }
  }
  async function openReq(id) {
    setSel(id);
    setDetail(null);
    try {
      setDetail(await api.cust.get(id));
    } catch (e) {
      setErr(cleanError(e));
    }
  }
  useEffect(() => {
    refreshSummary().then((s) => {
      if (!s.configured) setTab('server');
      else refreshList();
    });
    const off = api.on('customers-changed', () => {
      refreshSummary();
      refreshList();
    });
    return off;
  }, []);
  useEffect(() => {
    if (!sel) return;
    const off = api.on('customers-changed', () => api.cust.get(sel).then(setDetail).catch(() => {}));
    return off;
  }, [sel]);

  async function run(label, fn) {
    setBusy(label);
    setErr('');
    try {
      return await fn();
    } catch (e) {
      setErr(cleanError(e));
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal wide cust" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>🤝 고객팀 {sum?.configured && <span className="muted small">{sum.error ? '⚠️ 서버 연결 안 됨' : `동기화 ${fmt(sum.lastSync)}`}</span>}</h2>
          <div className="row" style={{ gap: 6 }}>
            {sum?.configured && <button className="ghost small" disabled={!!busy} onClick={() => run('sync', async () => { await api.cust.sync(); await refreshList(); if (sel) setDetail(await api.cust.get(sel)); })}>🔄 새로고침</button>}
            <button className="ghost" onClick={onClose}>✕</button>
          </div>
        </div>
        <div className="tabs">
          <button className={tab === 'requests' ? 'on' : ''} onClick={() => { setTab('requests'); refreshList(); }}>📥 요청{sum?.unread ? ` (${sum.unread})` : ''}</button>
          <button className={tab === 'people' ? 'on' : ''} onClick={() => setTab('people')}>👥 고객·초대</button>
          <button className={tab === 'server' ? 'on' : ''} onClick={() => setTab('server')}>⚙️ 서버 연결</button>
        </div>
        {sum?.error && tab !== 'server' && <div className="hint warn-text">⚠️ {sum.error}</div>}
        {err && <div className="hint warn-text">⚠️ {err}</div>}

        {tab === 'requests' && (
          <div className="cust-split">
            <div className="cust-list">
              {!rows.length && <p className="muted small">아직 요청이 없어요. 👥 고객·초대 탭에서 초대 코드를 만들어 고객에게 보내세요.</p>}
              {rows.map((r) => (
                <button key={r.id} className={`cust-row${sel === r.id ? ' on' : ''}`} onClick={() => openReq(r.id)}>
                  <div className="cust-row-top">
                    <b>{r.title}</b>
                    {r.unread > 0 && <span className="badge-dot">{r.unread}</span>}
                  </div>
                  <div className="small muted">{r.customer_company || r.customer_name} · {fmt(r.updated_at)}</div>
                  <div className="row" style={{ gap: 4, marginTop: 4 }}>
                    <span className={`st st-${r.status}`}>{STATUS[r.status] || r.status}</span>
                    {r.needsCeo && <span className="st st-ceo">CEO 승인 대기</span>}
                    {r.hasDraft && <span className="st">초안 있음</span>}
                  </div>
                </button>
              ))}
            </div>
            <div className="cust-detail">
              {!sel && <p className="muted">왼쪽에서 요청을 고르세요.</p>}
              {sel && !detail && <p className="muted">불러오는 중...</p>}
              {detail && (
                <Detail
                  key={detail.id}
                  r={detail}
                  agents={agents}
                  busy={busy}
                  run={run}
                  reload={async () => setDetail(await api.cust.get(sel))}
                  onOpenProject={onOpenProject}
                  flash={flash}
                />
              )}
            </div>
          </div>
        )}
        {tab === 'people' && <People sum={sum} run={run} busy={busy} />}
        {tab === 'server' && <Server sum={sum} run={run} busy={busy} onSaved={async () => { const s = await api.cust.configChanged(); setSum(s); if (s.configured) refreshList(); }} />}
      </div>
    </div>
  );
}

function Detail({ r, agents, busy, run, reload, onOpenProject, flash }) {
  const local = r.local || {};
  const [draft, setDraft] = useState(local.draft?.body || '');
  const [kind, setKind] = useState(local.draft?.kind || 'msg');
  const [hint, setHint] = useState('');
  const [note, setNote] = useState('');
  const [agentId, setAgentId] = useState(() => (agents.find((a) => a.id === 'dev') || agents.find((a) => a.departmentId === 'dev') || agents[0])?.id || '');
  const [start, setStart] = useState(true);
  const threadRef = useRef(null);
  useEffect(() => {
    setDraft(local.draft?.body || '');
    setKind(local.draft?.kind || 'msg');
  }, [local.draft?.at]);
  useEffect(() => {
    if (threadRef.current) threadRef.current.scrollTop = threadRef.current.scrollHeight;
  }, [r.messages?.length]);

  const step = nextStep(r, local);
  const docs = local.docs || [];
  const specApproved = (r.documents || []).some((d) => d.kind === 'spec' && d.status === 'approved');
  const workers = agents.filter((a) => !['office', 'customer', 'lab'].includes(a.departmentId));
  const customerFiles = (r.files || []).filter((f) => f.owner === 'customer');

  return (
    <div>
      <div className="spread">
        <div>
          <h3 className="cust-title">{r.title}</h3>
          <div className="small muted">{r.customer?.name}{r.customer?.company ? ` · ${r.customer.company}` : ''} · {r.customer?.email} · 예산 {r.budget || '미정'} · 일정 {r.deadline || '미정'}</div>
        </div>
        <select value={r.status} disabled={!!busy} onChange={(e) => run('status', async () => { await api.cust.setStatus(r.id, e.target.value); await reload(); })}>
          {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>

      {step.text && <div className="next-step">👉 <b>다음 할 일</b> · {step.text}</div>}

      {local.triage && (
        <div className="card triage">
          <div className="spread"><b>🧠 고객팀 정리</b><span className="small muted">{local.triage.by} · 규모 {local.triage.size}</span></div>
          <div>{local.triage.summary}</div>
          <div className="two-col small">
            <div><b>원하는 것</b><ul>{(local.triage.wants || []).map((w, i) => <li key={i}>{w}</li>)}</ul></div>
            <div><b>아직 모르는 점</b><ul>{(local.triage.unclear || []).map((w, i) => <li key={i}>{w}</li>)}</ul></div>
          </div>
          {local.triage.risk && <div className="small warn-text">⚠️ {local.triage.risk}</div>}
        </div>
      )}
      {local.aiError && <div className="hint warn-text">⚠️ 자동 정리 실패: {local.aiError}</div>}

      <details className="card" open={!local.triage}>
        <summary><b>요청 원문</b></summary>
        <div className="pre">{r.body}</div>
        {customerFiles.length > 0 && (
          <div className="small" style={{ marginTop: 6 }}>
            첨부: {customerFiles.map((f) => <button key={f.id} className="link" onClick={() => run('file', async () => { await api.cust.openFile(r.id, f.id, f.name); flash?.('📁 받은 파일을 폴더에서 보여 줘요 (실행 전에 내용을 확인하세요)'); })}>{f.name}</button>)}
          </div>
        )}
      </details>

      <h3>💬 대화</h3>
      <div className="cust-thread" ref={threadRef}>
        {(r.messages || []).map((m) => (
          <div key={m.id} className={`cm ${m.author} ${m.kind}`}>
            {m.kind === 'question' && <b>❓ 확인 질문 </b>}
            {m.body}
            {m.kind !== 'system' && <div className="cm-meta">{m.author === 'customer' ? '고객' : '우리'} · {fmt(m.created_at)}</div>}
          </div>
        ))}
      </div>

      <div className="card">
        <div className="spread">
          <b>✍️ 보낼 글 {local.draft?.by && <span className="small muted">초안: {local.draft.by}</span>}</b>
          <div className="seg-mini">
            <button className={kind === 'msg' ? 'on' : ''} onClick={() => setKind('msg')}>일반</button>
            <button className={kind === 'question' ? 'on' : ''} onClick={() => setKind('question')}>❓ 질문</button>
          </div>
        </div>
        <textarea rows={6} value={draft} placeholder="고객에게 보낼 글. AI 초안을 받거나 직접 쓰세요." onChange={(e) => setDraft(e.target.value)} onBlur={() => api.cust.saveDraft(r.id, draft ? { body: draft, kind } : null)} />
        <div className="row" style={{ gap: 6, marginTop: 6 }}>
          <input style={{ flex: 1 }} value={hint} placeholder="AI에게 지시 (선택) — 예: 일정은 2주라고 안내" onChange={(e) => setHint(e.target.value)} />
          <button className="ghost" disabled={!!busy} onClick={() => run('draft', async () => { const d = await api.cust.draftReply(r.id, hint); setDraft(d.body); setKind(d.kind); })}>{busy === 'draft' ? '⏳ 쓰는 중...' : '🤖 AI 초안'}</button>
          {!local.triage && <button className="ghost" disabled={!!busy} onClick={() => run('triage', async () => { await api.cust.triage(r.id); await reload(); })}>{busy === 'triage' ? '⏳ 정리 중...' : '🧠 정리 + 질문 만들기'}</button>}
          <button disabled={!!busy || !draft.trim()} onClick={() => run('send', async () => {
            if (!window.confirm('이 글을 고객에게 보낼까요? 보낸 글은 고객 포털에 바로 보여요.')) return;
            await api.cust.send(r.id, draft, kind);
            setDraft('');
            await reload();
            flash?.('📤 고객에게 보냈어요');
          })}>📤 보내기</button>
        </div>
      </div>

      <h3>📑 문서</h3>
      <div className="card">
        {!docs.length && <p className="small muted">아직 만든 문서가 없어요. 고객의 답을 받은 뒤 요구사항 정의서를 만드세요.</p>}
        {docs.slice().reverse().map((d) => (
          <div key={d.id} className={`doc-row ds-${d.status}`}>
            <div>
              <b>{DOC[d.kind] || d.kind} {d.version}</b> <span className="small muted">{fmt(d.at)}{d.total ? ` · 합계 ${won(d.total)}` : ''}</span>
              <div className="small">{DOC_STATUS[d.status] || d.status}{d.comment ? ` — ${d.comment}` : ''}</div>
            </div>
            <div className="row" style={{ gap: 4 }}>
              <button className="ghost small" onClick={() => run('open', () => api.cust.openDoc(d.file))}>열어 보기</button>
              {d.status === 'draft' && (
                <button className="small" disabled={!!busy} onClick={() => run('senddoc', async () => {
                  if (!window.confirm(`「${d.title}」을 고객에게 보낼까요?\n먼저 「열어 보기」로 내용을 꼭 확인하세요.${d.kind === 'quote' ? '\n견적 금액도 확인하세요.' : ''}`)) return;
                  await api.cust.sendDoc(r.id, d.id, '');
                  await reload();
                  flash?.('📤 문서를 보냈어요');
                })}>📤 고객에게 보내기</button>
              )}
            </div>
          </div>
        ))}
        <div className="row" style={{ gap: 6, marginTop: 8 }}>
          <input style={{ flex: 1 }} value={note} placeholder="문서에 반영할 지시 (선택) — 예: 관리자 화면은 제외" onChange={(e) => setNote(e.target.value)} />
          <button className="ghost" disabled={!!busy} onClick={() => run('spec', async () => { await api.cust.makeSpec(r.id, note); setNote(''); await reload(); flash?.('📄 정의서를 만들었어요. 열어서 확인하세요'); })}>{busy === 'spec' ? '⏳ 작성 중...' : docs.some((d) => d.kind === 'spec') ? '📄 정의서 새 버전' : '📄 정의서 만들기'}</button>
          <button className="ghost" disabled={!!busy || !docs.some((d) => d.kind === 'spec')} onClick={() => run('quote', async () => { await api.cust.makeQuote(r.id, note); setNote(''); await reload(); })}>{busy === 'quote' ? '⏳ 계산 중...' : '💰 견적서'}</button>
        </div>
      </div>

      <h3>✅ CEO 승인 · 진행</h3>
      <div className="card">
        {local.projectName ? (
          <div className="row" style={{ gap: 8 }}>
            <span>📁 프로젝트 <b>{local.projectName}</b>로 진행 중</span>
            <button className="ghost small" onClick={() => onOpenProject?.(local.projectName, local.assignedTo)}>열기</button>
          </div>
        ) : (
          <>
            <div className="small" style={{ marginBottom: 6 }}>{specApproved ? '✅ 고객이 요구사항 정의서를 승인했어요.' : '⏳ 고객이 요구사항 정의서를 승인하면 진행할 수 있어요.'}</div>
            <div className="row" style={{ gap: 6 }}>
              <select value={agentId} onChange={(e) => setAgentId(e.target.value)}>
                {workers.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.title})</option>)}
              </select>
              <label className="switch"><input type="checkbox" checked={start} onChange={(e) => setStart(e.target.checked)} /><span>바로 개발 시작</span></label>
              <button disabled={!!busy || !specApproved} onClick={() => run('approve', async () => {
                if (!window.confirm('CEO 승인: 프로젝트 폴더를 만들고(요구사항 정의서 포함) 담당자에게 배정할까요?\n고객에게는 "개발을 시작했어요"라고 알려요.')) return;
                const res = await api.cust.approve(r.id, { agentId, start });
                await reload();
                flash?.(`📁 「${res.projectName}」 프로젝트를 만들고 배정했어요`);
              })}>✅ CEO 승인 → 배정</button>
              {!specApproved && docs.some((d) => d.kind === 'spec' && d.sentDocId) && (
                <button className="link" onClick={() => run('approve', async () => {
                  if (!window.confirm('고객 승인 없이 진행할까요? (예: 고객이 전화·메일로 승인한 경우)')) return;
                  const res = await api.cust.approve(r.id, { agentId, start, force: true });
                  await reload();
                  flash?.(`📁 「${res.projectName}」 프로젝트를 만들고 배정했어요`);
                })}>고객 승인 없이 진행</button>
              )}
            </div>
          </>
        )}
        {local.projectName && (
          <div className="row" style={{ gap: 6, marginTop: 8 }}>
            <button className="ghost" disabled={!!busy} onClick={() => run('demo', async () => {
              const msg = window.prompt('고객에게 보낼 시연 안내 (자료는 다음 창에서 고를 수 있어요)', '시연 준비가 끝났어요. 첨부한 화면과 설명을 확인해 주세요.');
              if (msg == null) return;
              await api.cust.demo(r.id, msg, window.confirm('시연 자료(사진·영상·문서) 파일도 올릴까요?'));
              await reload();
            })}>🎬 시연 요청</button>
            <button className="ghost" disabled={!!busy} onClick={() => run('deliver', async () => {
              if (!window.confirm('결과물 파일을 고르면 업로드하고, 수용 기준이 담긴 납품 확인서(검수 승인용)를 함께 보내요. 진행할까요?')) return;
              await api.cust.deliver(r.id, []);
              await reload();
              flash?.('📦 납품 자료를 보냈어요. 고객이 승인하면 납품 완료로 바뀌어요');
            })}>📦 납품 · 검수 요청</button>
          </div>
        )}
      </div>
    </div>
  );
}

function People({ sum, run, busy }) {
  const [inv, setInv] = useState([]);
  const [cs, setCs] = useState([]);
  const [note, setNote] = useState('');
  const [days, setDays] = useState(14);
  const [made, setMade] = useState(null);
  async function load() {
    await run('load', async () => {
      setInv(await api.cust.invites());
      setCs(await api.cust.customers());
    });
  }
  useEffect(() => { if (sum?.configured) load(); }, [sum?.configured]);
  if (!sum?.configured) return <p className="muted">먼저 ⚙️ 서버 연결에서 포털을 켜거나 연결하세요.</p>;
  const base = sum.publicUrl || sum.url;
  const link = made ? `${base}/#/signup?code=${made.code}` : '';
  return (
    <div>
      <section>
        <h3>🎟️ 초대 코드 만들기</h3>
        <div className="card">
          <div className="row" style={{ gap: 6 }}>
            <input style={{ flex: 1 }} value={note} placeholder="누구에게 줄지 메모 (예: OO카페 사장님)" onChange={(e) => setNote(e.target.value)} />
            <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {[3, 7, 14, 30, 90].map((d) => <option key={d} value={d}>{d}일 유효</option>)}
            </select>
            <button disabled={!!busy} onClick={() => run('inv', async () => { setMade(await api.cust.createInvite(note, days)); setNote(''); await load(); })}>만들기</button>
          </div>
          {made && (
            <div className="invite-box">
              <div>코드 <b className="code">{made.code}</b></div>
              <div className="small">가입 링크: <span className="code">{link}</span></div>
              <button className="ghost small" onClick={() => { navigator.clipboard.writeText(`${base}에서 가입해 주세요.\n가입 링크: ${link}\n초대 코드: ${made.code}`); }}>📋 안내 문구 복사</button>
            </div>
          )}
          <p className="hint">초대 코드는 한 번만 쓸 수 있어요. 고객은 코드로 가입한 뒤 요청을 보내요.{sum.mode === 'local' && /127\.0\.0\.1|localhost/.test(base) ? ' ⚠️ 지금 주소는 이 PC에서만 열려요. 고객에게 보내려면 ⚙️ 서버 연결에서 🌐 인터넷 공개를 켜세요.' : ''}</p>
        </div>
      </section>
      <section>
        <h3>👥 고객 ({cs.length})</h3>
        <div className="card">
          {!cs.length && <p className="small muted">아직 가입한 고객이 없어요.</p>}
          {cs.map((c) => (
            <div key={c.id} className="doc-row">
              <div><b>{c.name}</b> <span className="small muted">{c.company} · {c.email} · 요청 {c.request_count}건 · {fmt(c.created_at)}</span>{c.disabled ? <span className="st">정지됨</span> : null}</div>
              <button className="link danger" onClick={() => run('dis', async () => { if (!window.confirm(c.disabled ? '다시 쓸 수 있게 할까요?' : `${c.name}님의 로그인을 막을까요?`)) return; await api.cust.disable(c.id, !c.disabled); await load(); })}>{c.disabled ? '다시 허용' : '로그인 막기'}</button>
            </div>
          ))}
        </div>
      </section>
      <section>
        <h3>🎟️ 만든 초대 코드</h3>
        <div className="card small">
          {inv.map((i) => (
            <div key={i.code} className="doc-row">
              <span><b className="code">{i.code}</b> {i.note}</span>
              <span className="muted">{i.used_by ? `✅ ${i.used_name} 가입` : i.expires_at < Date.now() ? '만료' : `~${new Date(i.expires_at).toLocaleDateString('ko-KR')}`}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function Server({ sum, run, busy, onSaved }) {
  const [mode, setMode] = useState(sum?.mode || 'local');
  useEffect(() => { if (sum?.mode) setMode(sum.mode); }, [sum?.mode]);
  const [home, setHome] = useState(false);
  async function switchMode(m) {
    setHome(false);
    setMode(m);
    await api.settings.set({ portalMode: m });
    await onSaved();
  }
  return (
    <div>
      <div className="seg-mini" style={{ margin: '4px 0 10px' }}>
        <button className={mode === 'local' ? 'on' : ''} onClick={() => switchMode('local')}>▶ 이 PC에서 실행 (바로 시작)</button>
        <button className={mode === 'remote' && !home ? 'on' : ''} onClick={() => { setHome(false); switchMode('remote'); }}>🖥️ 다른 서버에 연결</button>
        {api.home?.platform === 'win32' && <button className={home ? 'on' : ''} onClick={() => setHome(true)}>🏠 이 PC를 서버로 (버튼 설치)</button>}
      </div>
      {home ? <HomeServer onSaved={onSaved} /> : mode === 'local' ? <LocalHost run={run} busy={busy} onSaved={onSaved} /> : <RemoteServer sum={sum} run={run} busy={busy} onSaved={onSaved} />}
    </div>
  );
}

function LocalHost({ run, busy, onSaved }) {
  const [h, setH] = useState(null);
  const [cfg, setCfg] = useState(null);
  const [tunnelToken, setTunnelToken] = useState('');
  const [hasTunnelToken, setHasTunnelToken] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  async function load() {
    setH(await api.portal.status());
    const s = await api.settings.get();
    setCfg(s.settings);
    setHasTunnelToken((s.fields.find((f) => f.name === 'MYCO_TUNNEL_TOKEN')?.source || 'none') !== 'none');
  }
  useEffect(() => {
    load();
    const off = api.on('portal-host', (x) => setH(x));
    return off;
  }, []);
  if (!h || !cfg) return <p className="muted">불러오는 중...</p>;
  const save = async (patch, restart) => {
    await api.settings.set(patch);
    setCfg({ ...cfg, ...patch });
    if (restart && h.running) await api.portal.restart();
    await onSaved();
  };
  const copy = (t) => navigator.clipboard.writeText(t);
  return (
    <div>
      <section>
        <h3>▶ 이 PC에서 고객 포털 실행</h3>
        <div className="card">
          <div className="spread">
            <div>
              <b>{h.running ? '🟢 켜져 있어요' : '⚪ 꺼져 있어요'}</b>
              {h.running && <span className="small muted"> · Node.js {h.node} · {new Date(h.startedAt).toLocaleTimeString('ko-KR')}부터</span>}
            </div>
            {h.running ? (
              <div className="row" style={{ gap: 6 }}>
                <button className="ghost" disabled={!!busy || !!h.busy} onClick={() => run('ph', async () => { await api.portal.restart(); await onSaved(); })}>🔄 다시 켜기</button>
                <button className="ghost" disabled={!!busy || !!h.busy} onClick={() => run('ph', async () => { await api.portal.stop(); await onSaved(); })}>⏹ 끄기</button>
              </div>
            ) : (
              <button disabled={!!busy || !!h.busy} onClick={() => run('ph', async () => { await api.portal.start(); await onSaved(); })}>{h.busy ? '⏳ ' + h.busy : '▶ 켜기'}</button>
            )}
          </div>
          {h.busy && h.running && <div className="hint">⏳ {h.busy}</div>}
          {h.error && <div className="hint warn-text">⚠️ {h.error}</div>}
          {!h.running && <p className="hint">Docker나 서버 설치 없이 프로그램이 직접 켜요. 처음 한 번은 Node.js(약 30MB)를 자동으로 받아요.</p>}
          {h.running && (
            <div className="url-list small">
              <div><span className="muted">이 PC</span> <span className="code">{h.localUrl}</span> <button className="link" onClick={() => api.portal.open()}>브라우저로 열기</button></div>
              {h.lanUrls.map((u) => <div key={u}><span className="muted">같은 와이파이</span> <span className="code">{u}</span> <button className="link" onClick={() => copy(u)}>복사</button></div>)}
              {h.publicUrl && <div><span className="muted">🌐 인터넷</span> <b className="code">{h.publicUrl}</b> <button className="link" onClick={() => copy(h.publicUrl)}>복사</button></div>}
            </div>
          )}
          {h.running && <ShareCode />}
          <div className="row" style={{ gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
            <label className="switch"><input type="checkbox" checked={cfg.portalAutoStart !== false} onChange={(e) => save({ portalAutoStart: e.target.checked })} /><span>프로그램을 켜면 자동으로 켜기</span></label>
            <label className="small">포트 <input style={{ width: 80 }} type="number" defaultValue={cfg.portalPort || 8080} onBlur={(e) => Number(e.target.value) !== cfg.portalPort && save({ portalPort: Number(e.target.value) }, true)} /></label>
            <label className="small" style={{ flex: 1 }}>포털 이름 <input defaultValue={cfg.portalName || ''} placeholder="예: 효진 소프트 고객 포털" onBlur={(e) => e.target.value !== (cfg.portalName || '') && save({ portalName: e.target.value }, true)} /></label>
          </div>
        </div>
      </section>

      <section>
        <h3>🌐 인터넷에 공개 (어디서든 접속)</h3>
        <div className="card">
          <div className="seg-mini">
            {[['off', '끄기 (이 PC·같은 와이파이만)'], ['quick', '⚡ 임시 주소 (계정 없이)'], ['token', '🔒 내 도메인 (고정 주소)']].map(([k, label]) => (
              <button key={k} className={cfg.portalTunnel === k ? 'on' : ''} onClick={() => run('tunnel', () => save({ portalTunnel: k }, true))}>{label}</button>
            ))}
          </div>
          {cfg.portalTunnel === 'quick' && <p className="hint">Cloudflare가 <code>https://○○○.trycloudflare.com</code> 임시 주소를 만들어 줘요. 공유기 포트를 열지 않아도 되고 집 IP도 숨겨져요. <b>켤 때마다 주소가 바뀌니</b> 시연·테스트용으로 쓰고, 실제 고객용은 내 도메인을 추천해요.</p>}
          {cfg.portalTunnel === 'token' && (
            <div style={{ marginTop: 8 }}>
              <label className="small">고정 주소</label>
              <input defaultValue={cfg.portalPublicUrl || ''} placeholder="https://portal.내도메인.com" onBlur={(e) => e.target.value !== (cfg.portalPublicUrl || '') && save({ portalPublicUrl: e.target.value })} />
              <label className="small" style={{ marginTop: 6, display: 'block' }}>터널 토큰 {hasTunnelToken && <span className="muted">(저장됨)</span>}</label>
              <div className="row" style={{ gap: 6 }}>
                <input type="password" style={{ flex: 1 }} value={tunnelToken} placeholder={hasTunnelToken ? '••••••••' : 'Cloudflare Zero Trust → Networks → Tunnels → 토큰'} onChange={(e) => setTunnelToken(e.target.value)} />
                <button className="ghost" disabled={!tunnelToken.trim()} onClick={() => run('tt', async () => { await api.settings.saveValue('MYCO_TUNNEL_TOKEN', tunnelToken.trim()); setTunnelToken(''); setHasTunnelToken(true); if (h.running) await api.portal.restart(); })}>저장</button>
              </div>
              <p className="hint">Cloudflare에서 터널을 만들 때 Public Hostname의 서비스를 <code>http://localhost:{cfg.portalPort || 8080}</code>로 지정하세요. 토큰은 암호화해서 저장해요.</p>
            </div>
          )}
          {h.tunnelRunning && <div className="small" style={{ marginTop: 6 }}>🟢 공개 중 {h.publicUrl && <b className="code">{h.publicUrl}</b>}</div>}
          {cfg.portalTunnel !== 'off' && <p className="hint warn-text">⚠️ 공개하면 누구나 주소로 들어올 수 있어요. 가입은 초대 코드로만 되고, 로그인 시도 횟수 제한·파일 검사가 켜져 있어요. 이 PC가 꺼지면 포털도 꺼져요.</p>}
        </div>
      </section>

      <section>
        <h3>📦 나중에 서버로 옮기기</h3>
        <div className="card small">
          <p style={{ marginTop: 0 }}>고객·요청·파일은 모두 이 폴더에 있어요. 미니 PC나 클라우드로 옮길 때 이 폴더를 서버의 <code>data</code> 폴더로 복사하면 그대로 이어져요.</p>
          <div className="code">{h.dataDir}</div>
          <p className="muted">서버 설치 파일은 위의 「🖥️ 다른 서버에 연결」에서 만들 수 있어요. 같은 관리자 토큰이 들어가요.</p>
          <button className="link" onClick={() => setShowLogs(!showLogs)}>{showLogs ? '기록 숨기기' : '실행 기록 보기'}</button>
          {showLogs && <pre className="logbox">{[...h.logs, ...h.tunnelLogs.map((l) => '[tunnel] ' + l)].join('\n') || '(기록 없음)'}</pre>}
        </div>
      </section>
    </div>
  );
}

function RemoteServer({ sum, run, busy, onSaved }) {
  const [url, setUrl] = useState(sum?.url || '');
  const [token, setToken] = useState('');
  const [hasToken, setHasToken] = useState(false);
  const [name, setName] = useState('');
  const [test, setTest] = useState(null);
  useEffect(() => {
    api.settings.get().then((s) => {
      setUrl(s.settings.portalUrl || '');
      setHasToken((s.fields.find((f) => f.name === 'MYCO_PORTAL_TOKEN')?.source || 'none') !== 'none');
    });
  }, []);
  return (
    <div>
      <ConnectCodeBox run={run} busy={busy} onSaved={async () => { await onSaved(); const s = await api.settings.get(); setUrl(s.settings.portalUrl || ''); setHasToken(true); }} />
      <section>
        <h3>🖥️ 고객 포털 서버 <span className="small muted">(직접 입력)</span></h3>
        <div className="card">
          <p className="small">고객은 이 서버의 웹 주소로 요청을 보내요. 서버는 24시간 켜 두는 <b>저전력 미니 PC</b>(Intel N100급, 약 6~10W)에 두는 걸 추천해요. 내 PC가 꺼져 있어도 요청이 쌓이고, 켜면 고객팀이 1분마다 가져와요.</p>
          <label className="small">서버 주소</label>
          <input value={url} placeholder="https://portal.내도메인.com 또는 http://192.168.0.50:8080" onChange={(e) => setUrl(e.target.value)} />
          <label className="small" style={{ marginTop: 8, display: 'block' }}>관리자 토큰 {hasToken && <span className="muted">(저장됨 · 바꿀 때만 입력)</span>}</label>
          <input type="password" value={token} placeholder={hasToken ? '••••••••' : '서버 .env의 ADMIN_TOKEN (설치 파일을 여기서 만들면 자동 저장)'} onChange={(e) => setToken(e.target.value)} />
          <div className="row" style={{ gap: 6, marginTop: 8 }}>
            <button disabled={!!busy} onClick={() => run('save', async () => {
              await api.settings.set({ portalUrl: url });
              if (token.trim()) { await api.settings.saveValue('MYCO_PORTAL_TOKEN', token.trim()); setToken(''); setHasToken(true); }
              await onSaved();
              setTest(await api.cust.test());
            })}>💾 저장 + 연결 테스트</button>
            {test && <span className="small">✅ 연결됨 · 고객 {test.customers}명 · 요청 {test.requests}건 · 파일 {test.diskMb}MB</span>}
          </div>
          <p className="hint">토큰은 Windows 보안 저장소에 암호화해서 저장해요. 채팅이나 메신저에 붙여 넣지 마세요.</p>
        </div>
      </section>
      <section>
        <h3>📦 서버 설치 파일 만들기</h3>
        <div className="card">
          <p className="small">서버(미니 PC)에 복사할 zip을 만들어요. 새 관리자 토큰이 담긴 <code>.env</code>가 들어 있고, 같은 토큰이 이 프로그램에도 저장돼요. 설치 방법은 zip 안의 <b>README.md</b>에 단계별로 있어요 (Ubuntu → Docker → <code>docker compose up -d</code> → Cloudflare Tunnel).</p>
          <div className="row" style={{ gap: 6 }}>
            <input style={{ flex: 1 }} value={name} placeholder="고객에게 보일 포털 이름 (예: 효진 소프트 고객 포털)" onChange={(e) => setName(e.target.value)} />
            <button disabled={!!busy} onClick={() => run('export', async () => {
              const again = hasToken && window.confirm('이미 토큰이 있어요. 새 토큰을 만들까요?\n[확인] 새 토큰 (서버 .env도 새로 바꿔야 해요)\n[취소] 지금 토큰 그대로');
              const r = await api.cust.exportServer(name, again);
              if (r) { setHasToken(true); await onSaved(); }
            })}>📦 만들기</button>
          </div>
          <p className="small" style={{ marginTop: 10 }}><b>또는 GitHub에서 바로 설치</b> (서버에서 명령 3줄):</p>
          <pre className="logbox">{'git clone https://github.com/bale0820/myco-portal.git\ncd myco-portal\n./portal.sh install'}</pre>
          <p className="hint">설치가 끝나면 <b>🔗 연결 코드</b>가 나와요. 맨 위 「연결 코드 붙여넣기」에 통째로 넣으면 끝이에요 (나중에 다시 보기: <code>./portal.sh connect</code>). 밖에서도 노트북으로 쓰려면 <code>./portal.sh tunnel</code> (계정 없이 바로). 비공개 저장소라 clone할 때 GitHub 토큰(읽기 전용)이 필요해요. 내 PC의 portal-data는 <code>./portal.sh restore 폴더</code>로 옮겨요.</p>
          <div className="server-steps small">
            <div><b>1</b> 미니 PC에 Ubuntu Server 설치 · 고정 IP</div>
            <div><b>2</b> Docker 설치</div>
            <div><b>3</b> zip 복사 → <code>docker compose up -d --build</code></div>
            <div><b>4</b> 집 안 테스트: <code>http://서버IP:8080</code></div>
            <div><b>5</b> 인터넷 공개: Cloudflare Tunnel (공유기 포트 안 열어도 됨)</div>
          </div>
        </div>
      </section>
    </div>
  );
}

// 🔗 노트북 작업 프로그램에서: 서버의 연결 코드 붙여넣기 → 주소·토큰 저장 + 연결 확인
function ConnectCodeBox({ run, busy, onSaved }) {
  const [code, setCode] = useState('');
  const [res, setRes] = useState(null);
  return (
    <section>
      <h3>🔗 연결 코드 붙여넣기 <span className="small muted">(가장 쉬운 방법)</span></h3>
      <div className="card">
        <p className="small" style={{ marginTop: 0 }}>서버에서 설치가 끝나면(또는 <code>./portal.sh connect</code>) 나오는 <b>MYCO1-</b>로 시작하는 한 줄을 붙여 넣으세요. 서버 주소와 관리자 토큰이 한 번에 저장되고 바로 연결을 확인해요.</p>
        <div className="row" style={{ gap: 6 }}>
          <input type="password" style={{ flex: 1 }} value={code} placeholder="MYCO1-eyJ2Ijox…" onChange={(e) => { setCode(e.target.value); setRes(null); }} />
          <button disabled={!!busy || !/MYCO1-/.test(code)} onClick={() => run('code', async () => {
            const r = await api.cust.applyCode(code.trim());
            setRes(r);
            if (r.ok) setCode('');
            await onSaved();
          })}>{busy === 'code' ? '⏳ 연결 중...' : '🔗 연결'}</button>
        </div>
        {res && (res.ok
          ? <div className="sync-ok small">✅ 「{res.name}」에 연결됐어요 · {res.url} · 고객 {res.test.customers}명 · 요청 {res.test.requests}건{res.insecure ? ' · ⚠️ 암호화 안 된 http 주소예요. 밖에서 쓸 땐 서버에서 ./portal.sh tunnel 로 https 주소를 쓰세요' : ''}</div>
          : <div className="sync-error small">⚠️ 설정은 저장했지만 서버에 연결하지 못했어요: {res.error || '응답 없음'}<br />확인할 것: 서버가 켜져 있나요? · 집 밖이라면 http://192.168… 주소는 안 돼요 → 서버에서 <code>./portal.sh tunnel</code> 후 새 코드 · 임시 주소(trycloudflare)는 서버를 다시 켜면 바뀌어요 → <code>./portal.sh connect</code>로 새 코드</div>)}
        <p className="hint">코드에는 관리자 토큰이 들어 있어요. 채팅·메신저·메일로 보내지 말고 직접 옮기세요 (USB, 직접 입력 등). 저장된 토큰은 Windows 보안 저장소에 암호화돼요.</p>
      </div>
    </section>
  );
}

// ▶ 이 PC에서 포털을 켰을 때: 노트북에 붙여 넣을 연결 코드
function ShareCode() {
  const [c, setC] = useState(null);
  const [show, setShow] = useState(false);
  const [err, setErr] = useState('');
  return (
    <div className="card small" style={{ marginTop: 10 }}>
      <div className="spread">
        <b>🔗 노트북에서 연결하기</b>
        <button className="ghost small" onClick={async () => { try { setC(await api.portal.connectCode()); setErr(''); } catch (e) { setErr(cleanError(e)); } }}>{c ? '🔄 새로 만들기' : '연결 코드 만들기'}</button>
      </div>
      {err && <div className="hint warn-text">⚠️ {err}</div>}
      {c && (
        <>
          <div className="row" style={{ gap: 6, marginTop: 6 }}>
            <input readOnly type={show ? 'text' : 'password'} style={{ flex: 1 }} value={c.code} onFocus={(e) => e.target.select()} />
            <button className="link small" onClick={() => setShow(!show)}>{show ? '숨기기' : '보기'}</button>
            <button className="small" onClick={() => { navigator.clipboard.writeText(c.code); }}>📋 복사</button>
          </div>
          <div className="hint">노트북의 My AI Company → 🤝 고객 → 서버 → 🖥️ 다른 서버에 연결 → 「🔗 연결 코드 붙여넣기」에 넣으세요.
            {c.scope === 'lan' && ' ℹ️ 같은 와이파이에서만 되는 주소예요. 밖에서도 쓰려면 아래 🌐 인터넷 공개를 켠 뒤 새로 만드세요.'}
            {c.scope === 'this-pc' && ' ⚠️ 이 PC에서만 되는 주소예요. 와이파이에 연결돼 있는지 확인하세요.'}
            {' '}⚠️ 관리자 토큰이 들어 있어요. 메신저로 보내지 마세요.</div>
        </>
      )}
    </div>
  );
}

// 🏠 이 PC(Windows)를 24시간 서버로: WSL2 + Docker 위에 고객 포털을 버튼으로 설치·관리
function HomeServer({ onSaved }) {
  const [c, setC] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [log, setLog] = useState([]);
  const [code, setCode] = useState('');
  const [show, setShow] = useState(false);
  const [name, setName] = useState('');
  const logRef = useRef(null);
  async function load() { try { setC(await api.home.check()); } catch (e) { setErr(cleanError(e)); } }
  useEffect(() => {
    load();
    api.home.logs().then(setLog).catch(() => {});
    const off1 = api.on('homeserver-log', ({ line }) => setLog((l) => [...l, ...String(line).split('\n').filter((x) => x.trim())].slice(-200)));
    const off2 = api.on('homeserver-changed', () => load());
    return () => { off1?.(); off2?.(); };
  }, []);
  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [log]);
  async function act(label, fn, after) {
    setBusy(label); setErr(''); setMsg('');
    try {
      const r = await fn();
      if (r?.code) setCode(r.code);
      if (r?.message) setMsg(r.message);
      if (after) after(r);
      await load();
      await onSaved?.();
    } catch (e) { setErr(cleanError(e)); } finally { setBusy(''); }
  }
  if (!c) return <div className="card small">⏳ 이 PC를 확인하는 중...</div>;
  const step = (ok, text, btn) => (
    <div className="spread" style={{ padding: '6px 0', borderBottom: '1px solid rgba(127,127,127,.18)' }}>
      <span>{ok === true ? '✅' : ok === false ? '⬜' : 'ℹ️'} {text}</span>{btn}
    </div>
  );
  const dis = !!busy || !!c.busy;
  return (
    <div>
      <div className="card small">
        <p style={{ marginTop: 0 }}>이 PC를 고객 포털 <b>서버</b>로 써요. 버튼만 누르면 WSL(Ubuntu) 안에 Docker로 설치하고, 이 프로그램은 자동으로 연결돼요. 노트북엔 아래 <b>🔗 연결 코드</b>만 넣으면 돼요.</p>
        {step(c.wsl && c.distros.length > 0, <>WSL (Ubuntu) {c.distro ? <span className="muted">· {c.distro}</span> : ''}</>,
          !(c.wsl && c.distros.length) && <button className="small" disabled={dis} onClick={() => act('wsl', api.home.installWsl)}>WSL 설치</button>)}
        {step(c.docker === 'ok' ? true : c.distro ? null : false,
          c.docker === 'ok' ? 'Docker 준비됨' : c.dockerDesktop ? 'Docker Desktop이 꺼져 있어요 → 켜거나, 그냥 설치를 누르면 WSL 안에 Docker를 따로 설치해요' : 'Docker 없음 → 설치를 누르면 자동으로 설치해요')}
        {step(c.installed, c.installed ? (c.running ? '서버 설치됨 · 🟢 켜져 있어요' : '서버 설치됨 · 🔴 꺼져 있어요') : '서버 설치',
          c.installed
            ? <span className="row" style={{ gap: 4 }}>
                {!c.running && <button className="small" disabled={dis} onClick={() => act('restart', api.home.restart)}>▶ 켜기</button>}
                <button className="ghost small" disabled={dis} onClick={() => act('update', api.home.update)}>⬆️ 업데이트</button>
              </span>
            : null)}
        {!c.installed && c.distro && (
          <div className="row" style={{ gap: 6, marginTop: 8 }}>
            <input style={{ flex: 1 }} value={name} placeholder="고객에게 보일 이름 (예: 효진 소프트 고객 포털)" onChange={(e) => setName(e.target.value)} />
            <button disabled={dis} onClick={() => act('install', () => api.home.install({ name: name.trim() }))}>{busy === 'install' ? '⏳ 설치 중... (3~10분)' : '🚀 서버 설치'}</button>
          </div>
        )}
        {msg && <div className="sync-ok small" style={{ marginTop: 8 }}>{msg}</div>}
        {err && <div className="sync-error small" style={{ marginTop: 8 }}>⚠️ {err}</div>}
      </div>

      {c.installed && (
        <div className="card small" style={{ marginTop: 10 }}>
          <div className="spread">
            <b>🔗 노트북 연결 코드</b>
            <span className="row" style={{ gap: 4 }}>
              <button className="ghost small" disabled={dis} onClick={() => act('code', api.home.code)}>{busy === 'code' ? '⏳' : code ? '🔄 다시 보기' : '코드 보기'}</button>
              <button className="small" disabled={dis} onClick={() => act('tunnel', api.home.tunnel)}>{busy === 'tunnel' ? '⏳ 여는 중...' : '🌐 밖에서도 쓰기 (인터넷 공개)'}</button>
            </span>
          </div>
          {code && (
            <>
              <div className="row" style={{ gap: 6, marginTop: 6 }}>
                <input readOnly type={show ? 'text' : 'password'} style={{ flex: 1 }} value={code} onFocus={(e) => e.target.select()} />
                <button className="link small" onClick={() => setShow(!show)}>{show ? '숨기기' : '보기'}</button>
                <button className="small" onClick={() => navigator.clipboard.writeText(code)}>📋 복사</button>
              </div>
              <div className="hint">노트북: 🤝 고객 → 서버 연결 → 🖥️ 다른 서버에 연결 → 「🔗 연결 코드 붙여넣기」. 주소가 http://192.168…이면 집 와이파이에서만 돼요 → 🌐 밖에서도 쓰기를 누르고 새 코드를 쓰세요. ⚠️ 관리자 토큰이 들어 있어요. 메신저로 보내지 마세요.</div>
            </>
          )}
        </div>
      )}

      <div className="card small" style={{ marginTop: 10 }}>
        <b>⚙️ 24시간 켜 두기</b>
        {step(c.sleepOff, '전원 연결 시 절전 안 함',
          <button className="ghost small" disabled={dis} onClick={() => act('sleep', () => api.home.sleepOff(!c.sleepOff))}>{c.sleepOff ? '되돌리기' : '절전 끄기'}</button>)}
        {step(c.autoStart, 'Windows에 로그인하면 이 프로그램 자동 실행',
          <button className="ghost small" disabled={dis} onClick={() => act('auto', () => api.home.autoStart(!c.autoStart))}>{c.autoStart ? '끄기' : '켜기'}</button>)}
        {step(c.keepAlive, 'WSL 깨워 두기 (프로그램이 켜져 있는 동안 서버가 잠들지 않게)',
          <button className="ghost small" disabled={dis || !c.distro} onClick={() => act('keep', () => api.home.keepAlive(!c.keepAlive))}>{c.keepAlive ? '끄기' : '켜기'}</button>)}
        <p className="hint">PC가 켜져 있고 로그인돼 있으면 서버가 돌아요. 설치 후 PC를 다시 켜도 Docker가 서버를 자동으로 다시 켜요.</p>
      </div>

      {log.length > 0 && (
        <div className="card small" style={{ marginTop: 10 }}>
          <div className="spread"><b>📜 진행 기록</b><button className="link small" onClick={() => navigator.clipboard.writeText(log.join('\n'))}>📋 복사</button></div>
          <pre ref={logRef} style={{ maxHeight: 220, overflow: 'auto', background: '#111', color: '#ddd', padding: 8, borderRadius: 6, whiteSpace: 'pre-wrap', fontSize: 11 }}>{log.join('\n')}</pre>
        </div>
      )}
    </div>
  );
}
