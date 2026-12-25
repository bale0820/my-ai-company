import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const KIND = { A: ['＋', 'added'], M: ['✎', 'modified'], D: ['－', 'deleted'] };

function when(t) {
  const d = new Date(t);
  const diff = (Date.now() - t) / 1000;
  if (diff < 60) return '방금';
  if (diff < 3600) return `${Math.floor(diff / 60)}분 전`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}시간 전`;
  return d.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function Files({ files }) {
  if (!files) return <div className="muted small">불러오는 중...</div>;
  if (!files.length) return <div className="muted small">바뀐 파일 없음</div>;
  return (
    <div className="ver-files">
      {files.slice(0, 80).map((f) => (
        <div key={f.path} className={'ver-file ' + KIND[f.kind][1]}>
          <span className="k">{KIND[f.kind][0]}</span> {f.path}
        </div>
      ))}
      {files.length > 80 && <div className="muted small">… 외 {files.length - 80}개</div>}
    </div>
  );
}

// 🕰️ 기록: 프로젝트의 저장 지점 타임라인 + 되돌리기
export default function History({ project, flash }) {
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(null); // 펼친 저장 지점 sha
  const [files, setFiles] = useState({});
  const [confirmSha, setConfirmSha] = useState(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    if (!project) return;
    try {
      setData(await api.versions.list(project.name));
    } catch (err) {
      setData({ commits: [], pending: [], error: cleanError(err) });
    }
  }
  useEffect(() => {
    setData(null);
    setOpen(null);
    setFiles({});
    load();
    return api.on('versions-changed', (e) => e?.projectName === project?.name && load());
  }, [project?.name]);

  async function toggle(sha) {
    setOpen(open === sha ? null : sha);
    if (!files[sha]) setFiles((f) => ({ ...f, [sha]: null }));
    if (!files[sha]) {
      const list = await api.versions.changes(project.name, sha).catch(() => []);
      setFiles((f) => ({ ...f, [sha]: list }));
    }
  }

  async function restore(c) {
    setBusy(true);
    try {
      const r = await api.versions.restore(project.name, c.sha);
      flash(`⏪ ${when(c.time)} 시점으로 되돌렸어요 (파일 ${r.restored}개)`);
      setConfirmSha(null);
    } catch (err) {
      flash('⚠️ ' + cleanError(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveNow() {
    const r = await api.versions.snapshot(project.name).catch((e) => flash('⚠️ ' + cleanError(e)));
    flash(r ? `💾 저장 지점을 만들었어요 (파일 ${r.files.length}개)` : '바뀐 게 없어서 저장할 게 없어요');
  }

  if (!project) return <p className="tip">왼쪽에서 프로젝트를 고르세요. 직원이 프로젝트에서 일할 때마다 작업 전후로 자동 저장돼요.</p>;
  if (!data) return <p className="tip">불러오는 중...</p>;

  return (
    <div className="history">
      <div className="run-head">
        <b>🕰️ {project.name} 기록</b>
        <span className="badge">저장 지점 {data.commits.length}개</span>
        <button className="ghost small push" onClick={saveNow}>💾 지금 저장</button>
      </div>
      <p className="hint">
        직원이 일하기 <b>전</b>과 <b>후</b>에 자동으로 저장 지점을 만들어요. 결과가 이상하면 <b>작업 전</b> 지점에서 <b>⏪ 되돌리기</b>를 누르세요.
        되돌리기 직전 상태도 저장되니까, 되돌린 것도 다시 되돌릴 수 있어요.
      </p>
      {data.error && <p className="error">⚠️ {data.error}</p>}

      {data.pending.length > 0 && (
        <div className="ver-item pending">
          <div className="ver-head">
            <span className="dot-y" /> <b>저장 안 된 변경 {data.pending.length}개</b>
            <span className="muted small">직접 고친 파일 등 · 다음 작업 전에 자동 저장돼요</span>
          </div>
          <Files files={data.pending} />
        </div>
      )}

      {data.commits.length === 0 && <p className="tip">아직 저장 지점이 없어요. 직원에게 이 프로젝트 일을 시키면 자동으로 생겨요.</p>}

      <div className="ver-list">
        {data.commits.map((c, i) => {
          const before = c.message.startsWith('📸');
          return (
            <div key={c.sha} className={'ver-item' + (i === 0 ? ' latest' : '')}>
              <div className="ver-head" onClick={() => toggle(c.sha)}>
                <span className={'ver-dot ' + (before ? 'b' : c.message.startsWith('⏪') ? 'r' : 'a')} />
                <span className="ver-msg">{c.message}</span>
                <span className="muted small">{when(c.time)}{i === 0 ? ' · 현재' : ''}</span>
                <span className="muted small">{open === c.sha ? '▲' : '▼'}</span>
              </div>
              {open === c.sha && (
                <div className="ver-body">
                  <Files files={files[c.sha]} />
                  {i > 0 && (confirmSha === c.sha ? (
                    <div className="row">
                      <span className="warn-text">프로젝트 파일이 이 시점 상태로 바뀌어요. 진행할까요?</span>
                      <button className="danger" disabled={busy} onClick={() => restore(c)}>{busy ? '되돌리는 중...' : '⏪ 네, 되돌리기'}</button>
                      <button className="ghost" onClick={() => setConfirmSha(null)}>취소</button>
                    </div>
                  ) : (
                    <button className="restore-btn" onClick={() => setConfirmSha(c.sha)}>⏪ 이 시점으로 되돌리기</button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
