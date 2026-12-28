import React, { useEffect, useMemo, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const ago = (ms) => {
  if (!ms) return '';
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  if (m < 1440) return `${Math.round(m / 60)}시간 전`;
  return new Date(ms).toLocaleDateString('ko-KR');
};
const STATUS = {
  working: ['⏳ 작업 중', 'st-working'],
  open: ['👀 검토 대기', 'st-open'],
  merged: ['✅ 합침', 'st-merged'],
  closed: ['🗑️ 닫음', 'st-closed'],
};
const CHECK = { none: ['🧪 검사 전', ''], running: ['🧪 검사 중...', 'run'], pass: ['🧪 통과', 'ok'], fail: ['🧪 실패', 'bad'] };
const REVIEW = { none: ['🔁 리뷰 전', ''], running: ['🔁 리뷰 중...', 'run'], pass: ['🔁 통과', 'ok'], changes: ['🔁 수정 필요', 'bad'], comment: ['🔁 의견 있음', 'meh'], error: ['🔁 리뷰 실패', 'meh'] };
const KIND = { A: ['추가', 'k-add'], M: ['수정', 'k-mod'], D: ['삭제', 'k-del'] };

// 🔀 PR 목록 + 상세 (프로젝트 탭)
export default function ProjectPRs({ project, agents, flash, onPreview }) {
  const [list, setList] = useState(null);
  const [sel, setSel] = useState(null);
  const [showDone, setShowDone] = useState(false);
  async function load() {
    try {
      const l = await api.pr.list(project.name);
      setList(l);
      setSel((cur) => (cur && l.some((p) => p.id === cur) ? cur : l.find((p) => p.status === 'open' || p.status === 'working')?.id || null));
    } catch (e) {
      flash?.('⚠️ ' + cleanError(e));
    }
  }
  useEffect(() => {
    setList(null);
    setSel(null);
    load();
    return api.on('pr-changed', (d) => { if (!d || d.project === project.name) load(); });
  }, [project.name]);

  if (!list) return <p className="muted">불러오는 중...</p>;
  const open = list.filter((p) => p.status === 'open' || p.status === 'working');
  const done = list.filter((p) => p.status === 'merged' || p.status === 'closed');
  const current = list.find((p) => p.id === sel);
  const nameOf = (id) => agents.find((a) => a.id === id)?.name || '직원';

  return (
    <div className="prs">
      <div className="pr-side">
        <div className="pr-flow small">직원 작업 → 🔀 PR → 🧪 검사 + 🔁 리뷰 → <b>✅ 합치기</b> → 본 프로젝트</div>
        {!open.length && (
          <div className="card small">
            <b>열린 PR이 없어요</b>
            <p className="muted" style={{ margin: '6px 0 0' }}>이 프로젝트에서 직원에게 일을 시키면 PR이 자동으로 생겨요. 직원은 따로 만든 작업 폴더에서 일하고, 합치기 전까지 본 프로젝트는 그대로예요.</p>
          </div>
        )}
        {open.map((p) => <PrRow key={p.id} p={p} on={p.id === sel} author={nameOf(p.agentId)} onClick={() => setSel(p.id)} />)}
        {done.length > 0 && (
          <>
            <button className="link small" onClick={() => setShowDone(!showDone)}>{showDone ? '▾' : '▸'} 끝난 PR {done.length}개</button>
            {showDone && done.slice(0, 30).map((p) => <PrRow key={p.id} p={p} on={p.id === sel} author={nameOf(p.agentId)} onClick={() => setSel(p.id)} />)}
          </>
        )}
      </div>
      <div className="pr-main">
        {current ? <PrDetail key={current.id} p={current} author={nameOf(current.agentId)} agents={agents} flash={flash} onPreview={onPreview} /> : <p className="muted">왼쪽에서 PR을 고르세요.</p>}
      </div>
    </div>
  );
}

function PrRow({ p, on, author, onClick }) {
  const [st, stc] = STATUS[p.status] || [p.status, ''];
  return (
    <div className={`pr-row${on ? ' on' : ''}`} onClick={onClick}>
      <div className="spread">
        <b>#{p.n} {p.title}</b>
        <span className={`pr-chip ${stc}`}>{st}</span>
      </div>
      <div className="small muted">
        {author} · {ago(p.mergedAt || p.closedAt || p.updatedAt)} · 파일 {p.files?.length || 0}개
        {(p.status === 'open' || p.status === 'working') && (
          <> · <span className={`mini ${CHECK[p.checks?.state || 'none'][1]}`}>{CHECK[p.checks?.state || 'none'][0]}</span> · <span className={`mini ${REVIEW[p.review?.state || 'none'][1]}`}>{REVIEW[p.review?.state || 'none'][0]}</span></>
        )}
      </div>
    </div>
  );
}

function PrDetail({ p, author, agents, flash, onPreview }) {
  const [tab, setTab] = useState('files');
  const [diff, setDiff] = useState(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null);
  const [fixText, setFixText] = useState('');
  const [reviewer, setReviewer] = useState('');
  const isOpen = p.status === 'open' || p.status === 'working';
  const files = p.files || [];

  useEffect(() => {
    let alive = true;
    api.pr.diff(p.id).then((d) => alive && setDiff(d)).catch(() => alive && setDiff({ files: [] }));
    return () => { alive = false; };
  }, [p.id, p.updatedAt]);

  async function act(label, fn, okText) {
    setBusy(label);
    setMsg(null);
    try {
      const r = await fn();
      if (r && r.ok === false) setMsg({ bad: true, text: r.error, code: r.code, conflicts: r.conflicts });
      else if (okText) setMsg({ text: typeof okText === 'function' ? okText(r) : okText });
      return r;
    } catch (e) {
      setMsg({ bad: true, text: cleanError(e) });
    } finally {
      setBusy('');
    }
  }

  const checksBad = p.checks?.state === 'fail';
  const reviewBad = p.review?.state === 'changes';
  const conflicts = p.conflicts || [];
  const blocked = !isOpen || p.status === 'working' || !files.length;
  const warn = checksBad || reviewBad;

  async function merge(force = false) {
    if (force && !confirm('검사 실패나 리뷰 지적을 무시하고 합칠까요?\n합치기 전 상태는 🕰️ 기록에 남아서 되돌릴 수 있어요.')) return;
    const r = await act('merge', () => api.pr.merge(p.id, force), (x) => `✅ 합쳤어요 · 파일 ${x.files}개가 본 프로젝트에 들어갔어요${x.depsChanged ? ' · 📦 패키지 설치 중' : ''}`);
    if (r?.ok) flash?.(`✅ PR #${p.n} 합침`);
  }
  function sendFix(text) {
    if (!text.trim()) return;
    act('fix', () => api.pr.fix(p.id, text), `🛠️ ${author}에게 맡겼어요. 같은 PR에서 이어서 고쳐요`).then(() => setFixText(''));
  }
  const failText = () => (p.checks?.items || []).filter((i) => i.ok === false).map((i) => `■ ${i.name}\n${i.output}`).join('\n\n');
  const presets = [
    checksBad && ['🧪 검사 실패 내용 보내기', `[PR #${p.n}] 🧪 자동 검사가 실패했어. 아래 결과를 보고 원인을 고친 뒤, 같은 검사를 직접 돌려서 통과하는지 확인해줘.\n\n${failText()}`],
    (reviewBad || p.review?.state === 'comment') && ['🔁 리뷰 지적 보내기', `[PR #${p.n}] 리뷰어 ${p.review.reviewer}의 리뷰야. ⚠️ 문제를 모두 고쳐줘. 동의하지 않는 지적은 이유를 짧게 설명해줘.\n\n${p.review.text || ''}`],
    conflicts.length && ['⚠️ 충돌 정리 맡기기', `[PR #${p.n}] 본 프로젝트의 최신 변경과 충돌이 난 파일이 있어: ${conflicts.join(', ')}\n파일 안의 <<<<<<< ======= >>>>>>> 표시를 찾아서, 이 PR의 작업과 본 프로젝트의 최신 변경이 둘 다 살아 있게 합쳐줘. 표시는 모두 지워.`],
  ].filter(Boolean);

  const [st, stc] = STATUS[p.status] || [p.status, ''];
  return (
    <div className="pr-detail">
      <div className="spread">
        <h3 style={{ margin: 0 }}>#{p.n} {p.title}</h3>
        <span className={`pr-chip ${stc}`}>{st}</span>
      </div>
      <div className="small muted">{author} · 시작 {ago(p.createdAt)}{p.mergedAt ? ` · 합침 ${ago(p.mergedAt)}` : ''}{p.forced ? ' · ⚠️ 경고 무시하고 합침' : ''}</div>

      {isOpen && (
        <div className="pr-gates">
          <Gate cls={CHECK[p.checks?.state || 'none'][1]} label={CHECK[p.checks?.state || 'none'][0]} btn={p.checks?.state === 'running' ? null : '다시 검사'} onClick={() => act('checks', () => api.pr.checks(p.id))} busy={busy === 'checks'} />
          <Gate cls={REVIEW[p.review?.state || 'none'][1]} label={`${REVIEW[p.review?.state || 'none'][0]}${p.review?.reviewer ? ` · ${p.review.reviewer}` : ''}`} btn={p.review?.state === 'running' ? null : '리뷰 요청'} onClick={() => act('review', () => api.pr.review(p.id, reviewer || undefined))} busy={busy === 'review'} />
          <Gate cls={conflicts.length ? 'bad' : 'ok'} label={conflicts.length ? `⚠️ 충돌 ${conflicts.length}개` : '🔄 충돌 없음'} btn="최신으로 맞추기" onClick={() => act('update', () => api.pr.update(p.id), (r) => (r.message ? r.message : r.conflicts.length ? `⚠️ 충돌 ${r.conflicts.length}개 — 직원에게 정리를 맡기세요` : `🔄 본 프로젝트의 최신 변경 ${r.updated}개를 가져왔어요`))} busy={busy === 'update'} disabled={p.status === 'working'} />
        </div>
      )}

      {isOpen && (
        <div className="row pr-actions">
          <button className="merge-btn" disabled={blocked || !!busy || warn || p.checks?.state === 'running'} onClick={() => merge(false)}>{busy === 'merge' ? '⏳ 합치는 중...' : '✅ 합치기'}</button>
          {warn && !blocked && <button className="ghost" disabled={!!busy} onClick={() => merge(true)}>⚠️ 그래도 합치기</button>}
          <button className="ghost" disabled={p.status === 'working'} onClick={() => onPreview?.(p.branchName)} title="PR 작업 폴더를 실행해 보기">▶ PR 미리보기</button>
          <span style={{ flex: 1 }} />
          <button className="ghost danger" disabled={p.status === 'working' || !!busy} onClick={() => { if (confirm(`PR #${p.n}을 합치지 않고 닫을까요?\n작업 폴더가 지워지고, 본 프로젝트는 그대로예요.`)) act('close', () => api.pr.close(p.id), '🗑️ 닫았어요'); }}>닫기</button>
        </div>
      )}
      {p.status === 'working' && <div className="hint">⏳ {author}이(가) 작업 중이에요. 끝나면 자동으로 검사와 리뷰를 해요.</div>}
      {isOpen && !files.length && p.status !== 'working' && <div className="hint">아직 바뀐 파일이 없어요.</div>}
      {msg && <div className={msg.bad ? 'sync-error' : 'sync-ok'}>{msg.bad ? '⚠️ ' : ''}{msg.text}{msg.code === 'CONFLICT' && <div className="small">충돌 파일: {msg.conflicts.join(', ')}</div>}</div>}

      <div className="tabs pr-tabs">
        <button className={tab === 'files' ? 'on' : ''} onClick={() => setTab('files')}>📄 변경 {files.length}</button>
        <button className={tab === 'checks' ? 'on' : ''} onClick={() => setTab('checks')}>🧪 검사</button>
        <button className={tab === 'review' ? 'on' : ''} onClick={() => setTab('review')}>🔁 리뷰</button>
        {isOpen && <button className={tab === 'fix' ? 'on' : ''} onClick={() => setTab('fix')}>🛠️ 수정 요청</button>}
        <button className={tab === 'log' ? 'on' : ''} onClick={() => setTab('log')}>📜 기록</button>
      </div>

      {tab === 'files' && <DiffView diff={diff} />}
      {tab === 'checks' && (
        <div className="pr-checks">
          {!(p.checks?.items || []).length && <p className="muted">{p.checks?.state === 'running' ? '검사 중...' : '아직 검사하지 않았어요.'}</p>}
          {(p.checks?.items || []).map((i) => (
            <details key={i.id} className="card" open={i.ok === false}>
              <summary>{i.ok === true ? '✅' : i.ok === false ? '❌' : '➖'} {i.name}</summary>
              <pre className="pr-out">{i.output}</pre>
            </details>
          ))}
        </div>
      )}
      {tab === 'review' && (
        <div>
          {isOpen && (
            <div className="row" style={{ gap: 6, marginBottom: 8 }}>
              <select value={reviewer} onChange={(e) => setReviewer(e.target.value)}>
                <option value="">리뷰어: 설정의 기본 리뷰어</option>
                {agents.filter((a) => a.id !== p.agentId).map((a) => <option key={a.id} value={a.id}>{a.name} · {a.title}</option>)}
              </select>
              <button disabled={!!busy || p.review?.state === 'running' || !files.length} onClick={() => act('review', () => api.pr.review(p.id, reviewer || undefined))}>🔁 리뷰 요청</button>
            </div>
          )}
          {p.review?.text ? <pre className="pr-review">{p.review.text}</pre> : <p className="muted">{p.review?.state === 'running' ? `${p.review.reviewer}이(가) 리뷰 중...` : '아직 리뷰가 없어요.'}</p>}
          {p.review?.meta && <div className="small muted">{p.review.meta}</div>}
        </div>
      )}
      {tab === 'fix' && isOpen && (
        <div>
          <p className="small muted" style={{ marginTop: 0 }}>{author}에게 이 PR에서 이어서 고치게 해요. 본 프로젝트는 그대로고, 고친 뒤 다시 검사·리뷰해요.</p>
          {presets.length > 0 && <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>{presets.map(([label, text]) => <button key={label} className="ghost small" onClick={() => setFixText(text)}>{label}</button>)}</div>}
          <textarea rows={6} style={{ width: '100%' }} value={fixText} placeholder="예: 결제 버튼을 오른쪽으로 옮기고, 금액이 0원이면 버튼을 막아줘" onChange={(e) => setFixText(e.target.value)} />
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 6 }}>
            <button disabled={!fixText.trim() || p.status === 'working' || !!busy} onClick={() => sendFix(fixText)}>🛠️ {author}에게 맡기기</button>
          </div>
        </div>
      )}
      {tab === 'log' && (
        <ul className="pr-log small">
          {[...(p.log || [])].reverse().map((l, i) => <li key={i}><span className="muted">{new Date(l.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span> {l.text}</li>)}
        </ul>
      )}
    </div>
  );
}

function Gate({ cls, label, btn, onClick, busy, disabled }) {
  return (
    <div className={`pr-gate ${cls || ''}`}>
      <span>{label}</span>
      {btn && <button className="link small" disabled={busy || disabled} onClick={onClick}>{busy ? '⏳' : btn}</button>}
    </div>
  );
}

function DiffView({ diff }) {
  const [openSet, setOpenSet] = useState(() => new Set());
  const files = diff?.files || [];
  useEffect(() => { setOpenSet(new Set(files.slice(0, 3).map((f) => f.path))); }, [diff]);
  const totals = useMemo(() => files.reduce((a, f) => [a[0] + f.adds, a[1] + f.dels], [0, 0]), [diff]);
  if (!diff) return <p className="muted">변경 내용을 불러오는 중...</p>;
  if (!files.length) return <p className="muted">바뀐 파일이 없어요.</p>;
  return (
    <div className="diff">
      <div className="small muted" style={{ marginBottom: 6 }}>파일 {files.length}개 · <span className="d-add">+{totals[0]}</span> <span className="d-del">−{totals[1]}</span></div>
      {files.map((f) => {
        const on = openSet.has(f.path);
        const [k, kc] = KIND[f.kind] || [f.kind, ''];
        return (
          <div key={f.path} className="diff-file">
            <div className="diff-head" onClick={() => { const n = new Set(openSet); on ? n.delete(f.path) : n.add(f.path); setOpenSet(n); }}>
              <span>{on ? '▾' : '▸'} <code>{f.path}</code> <span className={`kind ${kc}`}>{k}</span></span>
              <span className="small">{f.binary ? '바이너리' : <><span className="d-add">+{f.adds}</span> <span className="d-del">−{f.dels}</span></>}</span>
            </div>
            {on && !f.binary && (
              <pre className="diff-body">
                {f.patch.split('\n').slice(4).map((line, i) => (
                  <div key={i} className={line.startsWith('+') ? 'l-add' : line.startsWith('-') ? 'l-del' : line.startsWith('@@') ? 'l-hunk' : ''}>{line || ' '}</div>
                ))}
              </pre>
            )}
          </div>
        );
      })}
    </div>
  );
}
