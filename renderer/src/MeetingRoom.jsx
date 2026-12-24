import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;

// 🗣️ 회의실: 안건 하나를 여러 부서에 동시에 묻고, 기획팀장이 결정 사항과 할 일로 정리한다
export default function MeetingRoom({ departments, projects, onSentToBoard }) {
  const [topic, setTopic] = useState('');
  const [picked, setPicked] = useState(['planning', 'dev', 'design']);
  const [meetings, setMeetings] = useState([]);
  const [openId, setOpenId] = useState(null);
  const [error, setError] = useState('');
  const [targetProject, setTargetProject] = useState('');

  useEffect(() => {
    api.meetings.list().then(setMeetings);
    // 회의 진행 상황 실시간 반영
    return api.on('meeting-progress', (m) => {
      setMeetings((list) => [m, ...list.filter((x) => x.id !== m.id)]);
    });
  }, []);
  useEffect(() => {
    if (!targetProject && projects[0]) setTargetProject(projects[0].name);
  }, [projects]);

  const toggle = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  async function start(e) {
    e.preventDefault();
    setError('');
    const t = topic.trim();
    if (!t) return;
    setTopic('');
    try {
      const m = await api.meetings.start(t, picked);
      setOpenId(m.id);
    } catch (err) {
      setError(cleanError(err));
      setTopic(t);
    }
  }

  async function toBoard(m) {
    try {
      await api.meetings.toTasks(m.id, targetProject);
      onSentToBoard();
    } catch (err) {
      setError(cleanError(err));
    }
  }

  const running = meetings.find((m) => m.status === 'running');
  const shown = meetings.find((m) => m.id === (openId || running?.id)) || meetings[0];

  return (
    <div className="meeting">
      <form className="card meeting-form" onSubmit={start}>
        <textarea rows={2} value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="회의 안건 (예: 쇼핑몰 첫 버전에 어떤 기능을 넣을까?)" disabled={!!running} />
        <div className="dept-pick">
          {departments.map((d) => (
            <button type="button" key={d.id} className={picked.includes(d.id) ? 'on' : ''} onClick={() => toggle(d.id)}>{d.icon} {d.name}</button>
          ))}
        </div>
        <div className="row-btns end">
          <span className="muted small">{picked.length}개 부서 · 팀장들이 동시에 의견을 내요</span>
          <button disabled={!!running || picked.length < 2 || !topic.trim()}>{running ? '회의 중...' : '🗣️ 회의 시작'}</button>
        </div>
      </form>
      {error && <p className="error">{error}</p>}

      {shown && (
        <div className="minutes">
          <div className="minutes-head">
            <b>📄 {shown.topic}</b>
            <span className="muted small">{new Date(shown.createdAt).toLocaleString()}</span>
          </div>
          <div className="opinions">
            {shown.opinions.map((o) => (
              <div key={o.departmentId} className="opinion">
                <div className="op-head">{o.dept} · {o.name}</div>
                <div className="op-body">{o.text ?? '💭 의견 정리 중...'}</div>
                {o.meta && <div className="meta">{o.meta}</div>}
              </div>
            ))}
          </div>
          {shown.status === 'running' && !shown.summary && shown.opinions.every((o) => o.text) && <p className="tip">📋 기획팀장이 회의록을 정리하는 중...</p>}
          {shown.summary && (
            <div className="summary">
              <div className="op-head">📋 회의록 · {shown.summaryBy}</div>
              <div className="op-body">{shown.summary}</div>
              {shown.summaryMeta && <div className="meta">{shown.summaryMeta}</div>}
              {shown.actions?.length > 0 && (
                <div className="to-board">
                  <span>✅ 할 일 {shown.actions.length}개를</span>
                  <select value={targetProject} onChange={(e) => setTargetProject(e.target.value)}>
                    {projects.map((p) => <option key={p.name}>{p.name}</option>)}
                  </select>
                  <button onClick={() => toBoard(shown)} disabled={!targetProject}>📋 작업 보드로 보내기</button>
                  {shown.sentTo && <span className="muted small">({shown.sentTo}에 보냄)</span>}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {meetings.length > 1 && (
        <div className="past">
          <h3>지난 회의</h3>
          {meetings.map((m) => (
            <button key={m.id} className={'past-item' + (shown?.id === m.id ? ' on' : '')} onClick={() => setOpenId(m.id)}>
              {m.status === 'running' ? '⏳' : '📄'} {m.topic.slice(0, 40)}
              <span className="muted small">{new Date(m.createdAt).toLocaleDateString()}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
