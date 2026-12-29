import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const SRC = { calc: '🧮 계산', teacher: '🧑‍🏫 선생님', me: '✍️ 직접' };
const when = (t) => new Date(t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

// 🧑‍🏫 사내 AI 자동 학습 (🗄️ 데이터 탭 안)
export default function Trainer({ sets, flash }) {
  const [sum, setSum] = useState(null);
  const [st, setSt] = useState({});
  const [models, setModels] = useState([]);
  const [prog, setProg] = useState(null);
  const [tab, setTab] = useState('pending');
  const load = async () => {
    try {
      const [s, cfg, ms] = await Promise.all([api.trainer.summary(), api.settings.get(), api.trainer.models().catch(() => [])]);
      setSum(s); setSt(cfg.settings || cfg); setModels(ms); setProg(s.job);
    } catch (e) { flash?.('⚠️ ' + cleanError(e)); }
  };
  useEffect(() => {
    load();
    const offs = [api.on('trainer-changed', load), api.on('trainer-progress', (p) => setProg(p.finished ? null : p))];
    return () => offs.forEach((o) => o());
  }, []);
  const patch = async (p) => { await api.settings.set(p); setSt({ ...st, ...p }); };
  const act = (fn, ok) => fn().then((r) => { if (ok) flash?.(typeof ok === 'function' ? ok(r) : ok); return r; }).catch((e) => flash?.('⚠️ ' + cleanError(e)));
  if (!sum) return null;
  const c = sum.counts;
  const trainable = sets.filter((d) => d.secret === false);
  const busy = !!prog;
  const lastTrain = sum.runs.find((r) => r.kind === 'train');
  return (
    <section className="card trn">
      <h3 style={{ marginTop: 0 }}>🧑‍🏫 사내 AI 자동 학습 <span className="small muted">(🏠 내 PC에서만 · Claude·GPT 안 씀)</span></h3>
      <div className="ap-flow small">🧑‍🏫 선생님이 정답 만들기 → 🔍 자동 검사 → 👀 애매한 것만 내 확인 → 🎓 학습 → 📝 시험 → ✅ 좋아지면 교체 &nbsp;·&nbsp; 🔒 비밀 데이터는 학습에 안 쓰고 참고만</div>

      <div className="trn-stats">
        <Stat n={c.approved} label="✅ 통과" sub={`학습 ${c.train} · 시험 ${c.test}`} />
        <Stat n={c.pending} label="👀 확인 대기" sub="내가 볼 것" hot={c.pending > 0} />
        <Stat n={c.rejected} label="🗑️ 버림" sub="근거 없음" />
        <Stat n={trainable.length} label="📚 학습용 데이터" sub={`🔒 비밀 ${sets.length - trainable.length}개 제외`} />
      </div>

      {prog && (
        <div className="trn-prog">
          <div className="ap-bar" style={{ flex: 1 }}>
            <div className="small">{{ generate: '🧑‍🏫 정답 만드는 중', train: '🎓 학습 중', evaluate: '📝 시험 보는 중' }[prog.kind]} {prog.total ? `${prog.done}/${prog.total}` : ''} {prog.note ? `· ${prog.note}` : ''}</div>
            <div className="ap-track"><div className="ap-fill good" style={{ width: `${prog.total ? (prog.done / prog.total) * 100 : 8}%` }} /></div>
          </div>
          <button className="ghost" onClick={() => api.trainer.cancel()}>멈추기</button>
        </div>
      )}

      <h4>1. 🧑‍🏫 정답 만들기</h4>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <label className="small">선생님 모델</label>
        <select value={st.teacherModel || ''} onChange={(e) => patch({ teacherModel: e.target.value })}>
          <option value="">기본 사내 AI 모델</option>
          {models.map((m) => <option key={m.id} value={m.id}>{m.label} ({m.sizeGb}GB)</option>)}
        </select>
        <button disabled={busy || !trainable.length} onClick={() => act(() => api.trainer.generate({}), (r) => `🧑‍🏫 계산 ${r.calc} · 통과 ${r.approved} · 확인 대기 ${r.pending} · 버림 ${r.rejected}`)}>🧑‍🏫 정답 만들기</button>
      </div>
      {!trainable.length && <div className="hint">학습에 쓸 데이터가 없어요. 위 목록에서 비밀이 아닌 데이터의 🔒를 끄세요.</div>}
      <div className="hint">선생님은 배울 모델보다 큰 모델일수록 좋아요 (예: 노트북 램 32GB면 큰 모델을 받아서 밤에 돌리기). 표는 AI 없이 계산으로 정답을 만들어서 100% 정확해요.</div>
      <label className="switch small"><input type="checkbox" checked={st.trainAutoGenerate !== false} onChange={(e) => patch({ trainAutoGenerate: e.target.checked })} /><span>학습용 데이터를 넣으면 자동으로 정답 만들기</span></label>

      <h4>2. 👀 확인 <span className="small muted">— 자동 검사에서 애매하게 나온 것만</span></h4>
      <div className="tabs pr-tabs">
        <button className={tab === 'pending' ? 'on' : ''} onClick={() => setTab('pending')}>👀 확인 대기 {c.pending}</button>
        <button className={tab === 'approved' ? 'on' : ''} onClick={() => setTab('approved')}>✅ 통과 {c.approved}</button>
        <button className={tab === 'rejected' ? 'on' : ''} onClick={() => setTab('rejected')}>🗑️ 버림 {c.rejected}</button>
        <button className={tab === 'add' ? 'on' : ''} onClick={() => setTab('add')}>✍️ 직접 추가</button>
      </div>
      {tab === 'add' ? <AddQA flash={flash} /> : <QAList status={tab} flash={flash} />}

      <h4>3. 🎓 학습 <span className="small muted">— 데스크탑 그래픽카드 (WSL2)</span></h4>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <label className="small">베이스 모델</label>
        <select value={st.trainBase || '8b'} onChange={(e) => patch({ trainBase: e.target.value })}>
          <option value="8b">Qwen3 8B (RTX 4060 8GB 꽉 참)</option>
          <option value="4b">Qwen3 4B (가볍고 안전)</option>
        </select>
        <button disabled={busy || c.train < 30} onClick={() => act(() => api.trainer.train({ base: st.trainBase || '8b' }), (r) => (r.status === 'done' ? (r.adopted ? `✅ 학습 완료 · 시험 ${r.before?.score ?? '-'}% → ${r.after.score}% · 새 모델로 교체했어요` : `학습 완료 · 시험 ${r.after.score}% (지금 모델 ${r.before?.score}%보다 낮아서 교체 안 함)`) : `⚠️ ${r.error}`))}>🎓 학습 시작</button>
        {c.train < 30 && <span className="small muted">학습 문제 {c.train}/30개 (100개 이상 추천)</span>}
      </div>
      <label className="switch small"><input type="checkbox" checked={!!st.trainWeekly} onChange={(e) => patch({ trainWeekly: e.target.checked })} /><span>매주 일요일 새벽 자동 학습 (새 문제가 20개 이상 쌓였을 때 · 이 PC가 켜져 있어야 함)</span></label>
      <details className="small">
        <summary>처음 한 번 준비 · 직접 실행하기</summary>
        <ol className="steps-list">
          <li>PowerShell(관리자)에서 <code>wsl --install -d Ubuntu</code> (이미 있으면 건너뛰기)</li>
          <li>Ubuntu에서 <code>sudo apt install -y python3-venv python3-pip</code></li>
          <li>Windows용 NVIDIA 드라이버 최신 설치 → Ubuntu에서 <code>nvidia-smi</code>가 나오면 준비 끝</li>
          <li>🎓 학습 시작을 누르면 첫 번째에만 학습 도구를 설치해요 (10~20분). 직접 하려면: <code className="sel">{sum.command}</code></li>
        </ol>
        <div className="row" style={{ gap: 6 }}>
          <button className="link small" onClick={() => act(() => api.trainer.export(), (r) => `📤 학습 ${r.train}개 · 시험 ${r.test}개 파일을 만들었어요`)}>📤 학습 파일만 만들기</button>
          <button className="link small" onClick={() => api.trainer.openDir()}>📂 학습 폴더</button>
          <button className="link small" onClick={() => act(() => api.trainer.importGguf(), (r) => r && (r.adopted ? `📥 불러와서 시험 ${r.after.score}% → 교체했어요` : `📥 시험 ${r.after.score}% · 지금 모델(${r.before?.score}%)보다 낮아서 그대로 둬요`))}>📥 다른 곳에서 학습한 GGUF 불러오기</button>
        </div>
      </details>
      {lastTrain && <TrainRun run={lastTrain} />}

      <h4>4. 📝 시험 기록 <span className="small muted">— 학습에 안 쓴 문제로 채점</span></h4>
      <div className="row" style={{ gap: 6, alignItems: 'center' }}>
        <button className="ghost" disabled={busy || c.test < 5} onClick={() => act(() => api.trainer.evaluate(), (r) => `📝 ${r.model}: ${r.score}% (${r.correct}/${r.n})`)}>📝 지금 모델 시험 보기</button>
        {c.test < 5 && <span className="small muted">시험 문제 {c.test}/5개</span>}
      </div>
      {sum.evals.length > 0 && (
        <table className="ds-table small" style={{ marginTop: 6 }}>
          <thead><tr><th>언제</th><th>모델</th><th>점수</th><th>맞힘</th></tr></thead>
          <tbody>{sum.evals.map((e, i) => <tr key={i}><td>{when(e.at)}</td><td>{e.model}</td><td><b>{e.score}%</b></td><td>{e.correct}/{e.n}</td></tr>)}</tbody>
        </table>
      )}
    </section>
  );
}

function Stat({ n, label, sub, hot }) {
  return <div className={`trn-stat${hot ? ' hot' : ''}`}><div className="trn-n">{n}</div><div className="small">{label}</div><div className="small muted">{sub}</div></div>;
}

function QAList({ status, flash }) {
  const [items, setItems] = useState(null);
  const load = () => api.trainer.list(status, 100).then(setItems).catch(() => setItems([]));
  useEffect(() => { setItems(null); load(); return api.on('trainer-changed', load); }, [status]);
  if (!items) return <p className="muted small">불러오는 중...</p>;
  if (!items.length) return <p className="muted small">{status === 'pending' ? '확인할 것이 없어요 👍' : '없어요'}</p>;
  return <div className="qa-list">{items.slice(0, status === 'pending' ? 30 : 50).map((it) => <QAItem key={it.id} it={it} status={status} flash={flash} />)}</div>;
}

function QAItem({ it, status, flash }) {
  const [q, setQ] = useState(it.q);
  const [a, setA] = useState(it.a);
  const changed = q !== it.q || a !== it.a;
  const set = (s) => api.trainer.update(it.id, { q, a, status: s }).catch((e) => flash?.('⚠️ ' + cleanError(e)));
  return (
    <div className={`qa-item ${status}`}>
      <div className="small muted">{SRC[it.source]} · {it.dataset}{it.check?.reasons?.length ? ` · ⚠️ ${it.check.reasons.join(' / ')}` : ''}{it.source === 'teacher' ? ` · 근거 ${Math.round((it.check?.score || 0) * 100)}%` : ''}{it.split === 'test' && status === 'approved' ? ' · 📝 시험용' : ''}</div>
      {status === 'pending' ? (
        <>
          <input value={q} onChange={(e) => setQ(e.target.value)} />
          <textarea rows={2} value={a} onChange={(e) => setA(e.target.value)} />
          {it.chunk && <details className="small"><summary>근거 자료 보기</summary><pre className="pr-out">{it.chunk}</pre></details>}
          <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
            <button className="ghost small danger" onClick={() => set('rejected')}>🗑️ 버리기</button>
            <button className="small" onClick={() => set('approved')}>{changed ? '✏️ 고쳐서 통과' : '✅ 통과'}</button>
          </div>
        </>
      ) : (
        <div className="spread">
          <div style={{ minWidth: 0 }}><b className="small">Q. {it.q}</b><div className="small">A. {it.a}</div></div>
          <span className="row" style={{ gap: 4 }}>
            {status === 'rejected' && <button className="link small" onClick={() => set('pending')}>다시 보기</button>}
            {status === 'approved' && <button className="link small" onClick={() => set('pending')}>되돌리기</button>}
            <button className="link small danger" onClick={() => api.trainer.remove(it.id)}>지우기</button>
          </span>
        </div>
      )}
    </div>
  );
}

function AddQA({ flash }) {
  const [q, setQ] = useState('');
  const [a, setA] = useState('');
  return (
    <div className="qa-item">
      <input value={q} placeholder="질문 — 예: 마감 정산은 몇 시에 해?" onChange={(e) => setQ(e.target.value)} />
      <textarea rows={2} value={a} placeholder="정답 — 예: 매일 22시에 포스기에서 정산하고 금고에 넣어요" onChange={(e) => setA(e.target.value)} />
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="small" disabled={!q.trim() || !a.trim()} onClick={() => api.trainer.add(q, a).then(() => { setQ(''); setA(''); flash?.('✍️ 추가했어요'); }).catch((e) => flash?.('⚠️ ' + cleanError(e)))}>✍️ 추가</button>
      </div>
      <p className="hint">직접 쓴 정답은 검사 없이 통과로 들어가요. 회사 말투·규칙을 가르칠 때 가장 효과가 좋아요. 비밀 내용은 쓰지 마세요 (학습하면 모델에서 지울 수 없어요).</p>
    </div>
  );
}

function TrainRun({ run }) {
  const [log, setLog] = useState('');
  return (
    <div className={run.status === 'failed' ? 'sync-error' : run.status === 'done' ? 'sync-ok' : 'card small'}>
      <div className="small">
        🎓 {when(run.at)} · {run.base?.toUpperCase()} · 학습 {run.train}문제 ·{' '}
        {run.status === 'done' ? (run.adopted ? `✅ 시험 ${run.before?.score ?? '-'}% → ${run.after?.score}% · 새 모델(${run.model})로 교체` : `시험 ${run.after?.score}% · 지금 모델(${run.before?.score}%)보다 낮아서 교체 안 함`) : run.status === 'running' ? '⏳ 진행 중' : `⚠️ ${run.error || run.status}`}
      </div>
      <button className="link small" onClick={async () => setLog(log ? '' : await api.trainer.runLog(run.id))}>{log ? '기록 닫기' : '학습 기록 보기'}</button>
      {log && <pre className="pr-out">{log}</pre>}
    </div>
  );
}
