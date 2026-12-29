import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const KIND_CLS = { structured: 'k-add', semi: 'k-mod', unstructured: 'k-del' };
const sizeText = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(b / 1024))}KB`);
function shape(d) {
  if (d.profiles?.length) return d.profiles.map((p) => `${p.profiles ? '' : ''}${p.rowCount}행 × ${p.columns.length}열`).join(', ');
  if (d.lines) return `${d.lines}줄`;
  if (d.pairs) return `값 ${d.pairs}개`;
  if (d.textChars) return `${d.textChars.toLocaleString()}자`;
  return '';
}

export default function DataStore({ agents, projects, flash }) {
  const [sets, setSets] = useState(null);
  const [view, setView] = useState(null);
  const [busy, setBusy] = useState('');
  const load = () => api.data.list().then(setSets).catch((e) => flash?.('⚠️ ' + cleanError(e)));
  useEffect(() => { load(); return api.on('datastore-changed', load); }, []);
  async function add() {
    setBusy('add');
    try {
      const r = await api.data.pick();
      if (r.added.length) flash?.(`🗄️ ${r.added.length}개 넣었어요`);
      if (r.errors.length) flash?.('⚠️ ' + r.errors.map((e) => `${e.file}: ${e.error}`).join(' / '));
    } catch (e) { flash?.('⚠️ ' + cleanError(e)); } finally { setBusy(''); }
  }
  if (!sets) return <p className="muted">불러오는 중...</p>;
  return (
    <div className="dsx">
      <div className="ds-lock small">🔒 여기 넣은 데이터는 <b>내 PC에만</b> 있고 <b>🏠 사내 AI만</b> 읽어요. Claude·GPT에는 절대 보내지 않아요 (🔒 비밀 자료로 만들기에서 내가 확인한 가짜 명세서만 나가요).</div>

      <section className="card">
        <div className="spread">
          <h3 style={{ margin: 0 }}>🗄️ 사내 데이터 {sets.length ? <span className="muted small">{sets.length}개</span> : null}</h3>
          <button disabled={busy === 'add'} onClick={add}>{busy === 'add' ? '⏳ 읽는 중...' : '＋ 데이터 넣기'}</button>
        </div>
        <div className="small muted" style={{ margin: '4px 0 8px' }}>정형: CSV·TSV·엑셀 · 반정형: JSON·XML·로그 · 비정형: TXT·MD·HTML·Word·PDF (파일당 50MB까지)</div>
        {!sets.length && <p className="muted">아직 데이터가 없어요. ＋ 데이터 넣기로 시작하세요.</p>}
        {sets.map((d) => (
          <div key={d.id} className="ds-row">
            <label className="switch" title="켜면 사내 AI가 대화·질문할 때 이 데이터를 찾아서 근거로 써요"><input type="checkbox" checked={d.enabled} onChange={(e) => api.data.enable(d.id, e.target.checked)} /><span /></label>
            <div style={{ flex: 1, minWidth: 0 }}>
              <b>{d.name}</b> <span className={`kind ${KIND_CLS[d.kind]}`}>{d.kindLabel}</span> <span className="small muted">{d.format.toUpperCase()} · {sizeText(d.size)} · {shape(d)}{d.truncated ? ' · 일부만 색인' : ''}</span>
              <div className="small muted">{d.enabled ? '✅ 사내 AI가 참고' : '⏸ 참고 안 함'} · {d.embedded ? '🧠 의미 검색' : '🔤 글자 검색'}</div>
            </div>
            <button className="link small" onClick={() => setView(view === d.id ? null : d.id)}>{view === d.id ? '닫기' : '🔍 보기'}</button>
            <button className="link small danger" onClick={() => { if (confirm(`「${d.name}」을 지울까요? 복사해 둔 파일도 지워져요 (원본 파일은 그대로).`)) api.data.remove(d.id); }}>지우기</button>
          </div>
        ))}
        {view && <Preview id={view} />}
      </section>

      <AskBox sets={sets} />
      <SecretBuild sets={sets} agents={agents} projects={projects} flash={flash} />
      <Training sets={sets} flash={flash} />
    </div>
  );
}

function Preview({ id }) {
  const [p, setP] = useState(null);
  useEffect(() => { api.data.preview(id).then(setP).catch(() => {}); }, [id]);
  if (!p) return null;
  return (
    <div className="ds-preview">
      {(p.profiles || []).map((t) => (
        <div key={t.name} style={{ marginBottom: 8 }}>
          <b className="small">📋 {t.name} · {t.rowCount}행</b>
          <table className="ds-table small"><thead><tr><th>열</th><th>종류</th><th>요약</th></tr></thead><tbody>
            {t.columns.map((c) => <tr key={c.name}><td>{c.name}</td><td>{{ number: '숫자', date: '날짜', text: '글자' }[c.type]}</td><td>{c.type === 'number' ? `합계 ${c.sum} · 평균 ${c.mean}` : c.type === 'date' ? `${c.from} ~ ${c.to}` : `${c.distinct}가지 · ${c.top.map((x) => x[0]).slice(0, 3).join(', ')}`}</td></tr>)}
          </tbody></table>
        </div>
      ))}
      <details className="small"><summary>사내 AI가 읽는 조각 보기</summary>{p.samples.map((s, i) => <pre key={i} className="pr-out">{s}</pre>)}</details>
    </div>
  );
}

function AskBox({ sets }) {
  const [q, setQ] = useState('');
  const [a, setA] = useState(null);
  const [busy, setBusy] = useState(false);
  async function ask() {
    setBusy(true);
    setA(null);
    try { setA(await api.data.ask(q)); } catch (e) { setA({ text: '⚠️ ' + cleanError(e), sources: [] }); } finally { setBusy(false); }
  }
  return (
    <section className="card">
      <h3 style={{ marginTop: 0 }}>💬 사내 AI에게 묻기 <span className="small muted">(🏠 내 PC에서만 · 무료)</span></h3>
      <div className="row" style={{ gap: 6 }}>
        <input style={{ flex: 1 }} value={q} placeholder="예: 12월 지점별 매출 합계는? / 회의록에서 마감 시간 결정 내용은?" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && q.trim() && !busy) ask(); }} />
        <button disabled={!q.trim() || busy || !sets.some((d) => d.enabled)} onClick={ask}>{busy ? '⏳' : '묻기'}</button>
      </div>
      {a && <div className="ds-answer"><pre className="pr-review">{a.text}</pre>{a.sources?.length > 0 && <div className="small muted">근거: {a.sources.join(', ')}</div>}</div>}
      <p className="hint">사내 AI 직원과 대화할 때도 「참고」로 켠 데이터를 자동으로 찾아 써요. 복잡한 분석은 작은 모델이라 틀릴 수 있어요 — 합계·평균은 데이터 요약 값을 쓰게 돼 있어요.</p>
    </section>
  );
}

function SecretBuild({ sets, agents, projects, flash }) {
  const [step, setStep] = useState(1);
  const [goal, setGoal] = useState('');
  const [ids, setIds] = useState([]);
  const [hide, setHide] = useState(false);
  const [spec, setSpec] = useState(null);
  const [text, setText] = useState('');
  const [leaks, setLeaks] = useState([]);
  const [proj, setProj] = useState('');
  const cloud = agents.filter((a) => a.provider !== 'local' && ['dev', 'game'].includes(a.departmentId));
  const [agentId, setAgentId] = useState('');
  const [busy, setBusy] = useState('');
  const [builds, setBuilds] = useState([]);
  const loadBuilds = () => api.secret.list().then(setBuilds).catch(() => {});
  useEffect(() => { loadBuilds(); return api.on('secret-changed', loadBuilds); }, []);
  useEffect(() => { if (!agentId && cloud[0]) setAgentId(cloud[0].id); }, [agents]);
  useEffect(() => {
    if (step !== 2) return;
    const t = setTimeout(() => api.secret.check(`${text}\n${proj}`, ids).then(setLeaks).catch(() => {}), 500);
    return () => clearTimeout(t);
  }, [text, proj, step]);
  async function makeSpec() {
    setBusy('spec');
    try {
      const r = await api.secret.spec({ goal, datasetIds: ids, hideColumns: hide });
      setSpec(r);
      setText(r.spec);
      setLeaks(r.leaks);
      // 프로젝트 이름도 클라우드 직원에게 보이므로 목표 원문에서 따오지 않는다
      if (!proj) { const d = new Date(); setProj(`비밀자료-${d.getMonth() + 1}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`); }
      setStep(2);
    } catch (e) { flash?.('⚠️ ' + cleanError(e)); } finally { setBusy(''); }
  }
  async function build(force = false) {
    if (force && !confirm('진짜 값으로 보이는 것이 남아 있어요. 정말 이대로 클라우드 직원에게 보낼까요?')) return;
    setBusy('build');
    try {
      const r = await api.secret.build({ projectName: proj.trim(), spec: text, samples: spec.samples, datasetIds: ids, agentId, force });
      if (!r.ok) { setLeaks(r.leaks || []); flash?.('⚠️ ' + r.error); return; }
      flash?.(`🔒 「${r.project}」에 명세서를 넣고 ${agents.find((a) => a.id === agentId)?.name}에게 맡겼어요`);
      setStep(1); setSpec(null); setGoal(''); setText('');
    } catch (e) { flash?.('⚠️ ' + cleanError(e)); } finally { setBusy(''); }
  }
  return (
    <section className="card">
      <h3 style={{ marginTop: 0 }}>🔒 비밀 자료로 만들기</h3>
      <div className="ap-flow small">비밀 자료 → 🏠 내 PC에서 「비밀 없는 명세서 + 가짜 샘플」 → 👀 내가 확인 → 🧠 클라우드 직원이 제작 → ▶ 내 PC에서 진짜 데이터로 실행</div>
      {step === 1 && (
        <>
          <label className="small">무엇을 만들고 싶어요?</label>
          <textarea rows={3} style={{ width: '100%' }} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="예: 매출 엑셀을 넣으면 지점별 주간 보고서 PDF를 만들어 주는 프로그램" />
          <label className="small">쓸 데이터 (모양만 나가요)</label>
          <div className="ds-pick">{sets.map((d) => <label key={d.id} className="switch small"><input type="checkbox" checked={ids.includes(d.id)} onChange={(e) => setIds(e.target.checked ? [...ids, d.id] : ids.filter((x) => x !== d.id))} /><span>{d.name} <span className={`kind ${KIND_CLS[d.kind]}`}>{d.kindLabel}</span></span></label>)}</div>
          <label className="switch small" style={{ marginTop: 6 }}><input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} /><span>열 이름도 숨기기 (열1, 열2… — 열 이름만 봐도 비밀이 드러날 때)</span></label>
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
            <button disabled={!goal.trim() || !ids.length || !!busy} onClick={makeSpec}>{busy === 'spec' ? '🏠 만드는 중...' : '🏠 비밀 없는 명세서 만들기'}</button>
          </div>
        </>
      )}
      {step === 2 && spec && (
        <>
          <div className={leaks.length ? 'sync-error' : 'sync-ok'}>
            {leaks.length ? <>⚠️ 진짜 값으로 보이는 것 {leaks.length}개 — 지우거나 바꾸세요: {leaks.slice(0, 12).map((l) => <code key={l.value} title={l.why} style={{ marginRight: 6 }}>{l.value}</code>)}</> : '✅ 비밀 검사 통과 — 진짜 값이 보이지 않아요. 그래도 한 번 읽어 보세요.'}
          </div>
          <label className="small">명세서 (클라우드 직원에게 가는 내용 — 직접 고칠 수 있어요)</label>
          <textarea rows={14} className="mono" style={{ width: '100%' }} value={text} onChange={(e) => setText(e.target.value)} />
          {spec.samples.map((s) => <details key={s.name} className="small"><summary>🧪 가짜 샘플 {s.name}</summary><pre className="pr-out">{s.content}</pre></details>)}
          <div className="ap-limits">
            <div><label className="small">프로젝트 (새 이름이면 만들어요 · 이름도 직원에게 보여요)</label><input list="proj-list" value={proj} onChange={(e) => setProj(e.target.value)} /><datalist id="proj-list">{projects.map((p) => <option key={p.name} value={p.name} />)}</datalist></div>
            <div><label className="small">맡길 직원</label><select value={agentId} onChange={(e) => setAgentId(e.target.value)}>{cloud.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.title}</option>)}</select></div>
          </div>
          <div className="row" style={{ gap: 6, marginTop: 8 }}>
            <button className="ghost" onClick={() => setStep(1)}>← 다시</button>
            <span style={{ flex: 1 }} />
            {leaks.length > 0 && <button className="ghost danger" disabled={!!busy} onClick={() => build(true)}>그래도 보내기</button>}
            <button disabled={!!busy || !!leaks.length || !proj.trim() || !agentId} onClick={() => build(false)}>{busy === 'build' ? '⏳' : '🧠 개발팀에 맡기기'}</button>
          </div>
        </>
      )}
      {builds.length > 0 && <Builds builds={builds} sets={sets} flash={flash} />}
    </section>
  );
}

function Builds({ builds, sets, flash }) {
  const [busy, setBusy] = useState('');
  const [masked, setMasked] = useState(null);
  async function run(b, target) {
    setBusy(b.id);
    try {
      const r = await api.secret.run({ projectName: target || b.project, datasetId: b.datasetIds[0], buildId: b.id });
      flash?.(r.code === 0 ? `▶ 실행 완료 · 결과 파일 ${r.files.length}개` : '⚠️ 실행 중 오류 — 아래 기록을 확인하세요');
    } catch (e) { flash?.('⚠️ ' + cleanError(e)); } finally { setBusy(''); }
  }
  return (
    <div style={{ marginTop: 12 }}>
      <b className="small">만든 것</b>
      {builds.slice(0, 6).map((b) => {
        const last = b.runs?.[0];
        return (
          <div key={b.id} className="ds-build">
            <div className="spread">
              <span><b>📂 {b.project}</b> <span className="small muted">{new Date(b.createdAt).toLocaleDateString('ko-KR')} · 데이터: {b.datasetIds.map((id) => sets.find((d) => d.id === id)?.name || '(지워짐)').join(', ')}</span></span>
              <button className="small" disabled={busy === b.id || !sets.some((d) => d.id === b.datasetIds[0])} onClick={() => run(b)}>{busy === b.id ? '⏳ 실행 중...' : '▶ 진짜 데이터로 실행'}</button>
            </div>
            {last && (
              <div className="small">
                {last.code === 0 ? '✅' : '❌'} {new Date(last.at).toLocaleString('ko-KR')} · 결과 {last.files.length}개 <button className="link small" onClick={() => api.secret.openDir(last.outDir)}>📂 결과 폴더</button>
                {last.code !== 0 && <button className="link small" onClick={async () => setMasked(await api.secret.maskError(last.log, b.datasetIds))}>🛠️ 오류를 가려서 보기</button>}
                <details><summary>실행 기록 (내 PC에만 있어요)</summary><pre className="pr-out">{last.log}</pre></details>
              </div>
            )}
          </div>
        );
      })}
      {masked && (
        <div className="card small">
          <b>🛠️ 가린 오류 — 직원에게 보내기 전에 읽어 보세요</b>
          {masked.leaks.length > 0 && <div className="sync-error">⚠️ 아직 남은 값: {masked.leaks.map((l) => l.value).join(', ')}</div>}
          <pre className="pr-out">{masked.text}</pre>
          <button className="small" onClick={() => { navigator.clipboard.writeText(masked.text); flash?.('📋 복사했어요. 🔀 PR 탭 → 🛠️ 수정 요청에 붙여 넣으세요'); }}>📋 복사</button>
        </div>
      )}
    </div>
  );
}

function Training({ sets, flash }) {
  const [ids, setIds] = useState([]);
  const [prog, setProg] = useState(null);
  const [files, setFiles] = useState([]);
  const load = () => api.data.trainFiles().then(setFiles).catch(() => {});
  useEffect(() => {
    load();
    return api.on('datastore-progress', (p) => { setProg(p.finished ? null : p); if (p.finished) { load(); flash?.(`🎓 질문-답 ${p.pairs}개를 만들었어요`); } });
  }, []);
  return (
    <section className="card">
      <h3 style={{ marginTop: 0 }}>🎓 학습 데이터 만들기 <span className="small muted">(🏠 사내 AI만 사용)</span></h3>
      <p className="small muted" style={{ marginTop: 0 }}>고른 데이터로 「질문 → 답」 쌍을 만들어요. 표는 합계·평균 같은 정확한 값으로, 문서는 사내 AI가 자료에 있는 내용만으로 만들어요. 결과(JSONL)는 LoRA 파인튜닝에 쓸 수 있어요.</p>
      <div className="ds-pick">{sets.map((d) => <label key={d.id} className="switch small"><input type="checkbox" checked={ids.includes(d.id)} onChange={(e) => setIds(e.target.checked ? [...ids, d.id] : ids.filter((x) => x !== d.id))} /><span>{d.name}</span></label>)}</div>
      <div className="row" style={{ gap: 6, marginTop: 8, alignItems: 'center' }}>
        {prog ? (
          <>
            <div className="ap-bar" style={{ flex: 1 }}><div className="small">만드는 중 {prog.done}/{prog.total} · 질문-답 {prog.pairs}개</div><div className="ap-track"><div className="ap-fill good" style={{ width: `${prog.total ? (prog.done / prog.total) * 100 : 5}%` }} /></div></div>
            <button className="ghost" onClick={() => api.data.trainCancel()}>멈추기</button>
          </>
        ) : <button disabled={!ids.length} onClick={() => api.data.train(ids).catch((e) => flash?.('⚠️ ' + cleanError(e)))}>🎓 만들기</button>}
        <span style={{ flex: 1 }} />
        <button className="link small" onClick={() => api.data.openTraining()}>📂 학습 데이터 폴더</button>
      </div>
      {files.length > 0 && <ul className="pr-log small">{files.slice(0, 5).map((f) => <li key={f.name}>📄 {f.name} · {f.pairs}쌍 · {(f.size / 1024).toFixed(0)}KB</li>)}</ul>}
      <details className="small"><summary>이 파일로 사내 AI를 실제로 학습시키려면 (LoRA)</summary>
        <ol className="steps-list">
          <li>데스크탑(RTX 4060)에서 Unsloth 같은 LoRA 도구로 8B급 모델을 이 JSONL로 학습해요 (1~3시간).</li>
          <li>학습된 모델을 GGUF로 바꿔서 ⚙️ 설정 → 🏠 사내 AI → 모델 폴더에 넣어요.</li>
          <li>효과: 말투·회사 용어·자주 묻는 사실은 좋아지지만, 복잡한 추론 실력은 거의 그대로예요. 대부분은 위 「참고」(RAG)만으로 충분해요.</li>
        </ol>
      </details>
    </section>
  );
}
