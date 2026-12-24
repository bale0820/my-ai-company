import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const COLUMNS = [
  { id: 'todo', label: '📝 할 일' },
  { id: 'doing', label: '⏳ 진행 중' },
  { id: 'review', label: '🔍 검토' },
  { id: 'done', label: '✅ 완료' },
];
const ORDER = COLUMNS.map((c) => c.id);

// 📋 작업 보드: 프로젝트별 칸반. ▶ 실행하면 담당 직원이 그 프로젝트에서 작업한다
export default function TaskBoard({ projects, agents, departments, initialProject, busyKeys, onOpen }) {
  const [project, setProject] = useState(initialProject || projects[0]?.name || '');
  const [tasks, setTasks] = useState([]);
  const [form, setForm] = useState({ title: '', desc: '', assigneeId: '' });
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    if (project) setTasks(await api.tasks.list(project));
  }
  useEffect(() => {
    load();
    return api.on('tasks-changed', load);
  }, [project]);
  useEffect(() => {
    if (!project && projects[0]) setProject(projects[0].name);
  }, [projects]);

  async function add(e) {
    e.preventDefault();
    setError('');
    try {
      await api.tasks.create({ project, ...form });
      setForm({ title: '', desc: '', assigneeId: form.assigneeId });
      setAdding(false);
    } catch (err) {
      setError(cleanError(err));
    }
  }
  const move = (t, dir) => api.tasks.update(t.id, { status: ORDER[ORDER.indexOf(t.status) + dir] });
  const run = (t) => api.tasks.run(t.id).catch((err) => setError(cleanError(err)));
  const nameOf = (id) => agents.find((a) => a.id === id)?.name;
  const deptIcon = (id) => departments.find((d) => d.id === agents.find((a) => a.id === id)?.departmentId)?.icon || '👤';

  if (!projects.length) return <p className="tip">왼쪽에서 프로젝트를 먼저 만들어 주세요.</p>;

  return (
    <div className="board">
      <div className="board-bar">
        <select value={project} onChange={(e) => setProject(e.target.value)}>
          {projects.map((p) => <option key={p.name}>{p.name}</option>)}
        </select>
        <span className="muted small">{tasks.length}개 작업</span>
        <button className="add-task" onClick={() => setAdding((a) => !a)}>＋ 작업 추가</button>
      </div>
      {adding && (
        <form className="card task-form" onSubmit={add}>
          <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="작업 제목 (예: 상품 목록 API 만들기)" autoFocus />
          <textarea rows={2} value={form.desc} onChange={(e) => setForm({ ...form, desc: e.target.value })} placeholder="자세한 설명 (선택)" />
          <div className="row">
            <select value={form.assigneeId} onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}>
              <option value="">담당자 미정</option>
              {agents.map((a) => <option key={a.id} value={a.id}>{deptIcon(a.id)} {a.name} · {a.title}</option>)}
            </select>
            <button>추가</button>
          </div>
        </form>
      )}
      {error && <p className="error">{error}</p>}

      <div className="columns">
        {COLUMNS.map((col) => {
          const list = tasks.filter((t) => t.status === col.id);
          return (
            <div key={col.id} className={'column col-' + col.id}>
              <div className="column-head">{col.label} <span>{list.length}</span></div>
              {list.map((t) => {
                const running = t.status === 'doing' && busyKeys.includes(`${t.assigneeId}::${t.project}`);
                return (
                  <div key={t.id} className="task">
                    <div className="task-title">{t.title}</div>
                    {t.desc && <div className="task-desc">{t.desc}</div>}
                    <div className="task-meta">
                      <select value={t.assigneeId || ''} onChange={(e) => api.tasks.update(t.id, { assigneeId: e.target.value })} disabled={t.status === 'doing'}>
                        <option value="">담당자 미정</option>
                        {agents.map((a) => <option key={a.id} value={a.id}>{deptIcon(a.id)} {a.name}</option>)}
                      </select>
                      {t.source?.startsWith('meeting:') && <span className="badge">🗣️ 회의</span>}
                    </div>
                    {t.result && <div className="task-result">{t.result}</div>}
                    {t.changedFiles?.length > 0 && <div className="task-files">📝 {t.changedFiles.join(', ')}</div>}
                    <div className="task-actions">
                      {t.status !== 'todo' && t.status !== 'doing' && <button onClick={() => move(t, -1)} title="이전 단계">←</button>}
                      {t.status === 'todo' && (
                        <button className="run" disabled={!t.assigneeId} title={t.assigneeId ? '담당자가 작업 시작' : '담당자를 먼저 정하세요'} onClick={() => run(t)}>▶ 실행</button>
                      )}
                      {running && <span className="muted small">작업 중...</span>}
                      {t.assigneeId && t.status !== 'todo' && (
                        <button onClick={() => onOpen(t.assigneeId, t.project)} title="담당자 대화 보기">💬</button>
                      )}
                      {t.status === 'review' && <button className="ok" onClick={() => move(t, 1)}>완료 ✓</button>}
                      {t.status !== 'doing' && <button className="del" onClick={() => api.tasks.remove(t.id)} title="삭제">🗑</button>}
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      <p className="hint">▶ 실행하면 담당 직원이 이 프로젝트 폴더에서 작업하고, 끝나면 🔍 검토로 옮겨져요. 파일 변경은 여전히 결재를 받아요.</p>
    </div>
  );
}
