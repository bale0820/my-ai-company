import React, { useEffect, useRef, useState } from 'react';
import Settings from './Settings.jsx';

const api = window.company;

const PROVIDER_LABEL = {
  claude: 'Claude · API 키',
  'claude-account': 'Claude · 계정',
  openai: 'GPT · API 키',
  mock: 'mock (연결 안 됨)',
};

export default function App() {
  const [info, setInfo] = useState(null);
  const [projects, setProjects] = useState([]);
  const [agents, setAgents] = useState([]);
  const [current, setCurrent] = useState(null); // 선택한 직원
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [newProject, setNewProject] = useState('');
  const [error, setError] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const chatEnd = useRef(null);

  // 프로그램 켜질 때 회사 정보 불러오기
  useEffect(() => {
    (async () => {
      setInfo(await api.info());
      setProjects(await api.projects.list());
      const list = await api.agents.list();
      setAgents(list);
      if (list[0]) selectAgent(list[0]);
    })();
  }, []);

  // 중괄호 필수: 최신 브라우저는 scrollIntoView가 Promise를 돌려줘서, 그대로 return하면 React가 정리 함수로 착각한다
  useEffect(() => {
    chatEnd.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // 설정이 바뀌면 직원 연결 상태(Claude 계정 / API 키 / mock) 다시 불러오기
  async function refreshAgents() {
    const list = await api.agents.list();
    setAgents(list);
    setCurrent((c) => (c ? list.find((a) => a.id === c.id) || c : c));
  }

  async function selectAgent(a) {
    setCurrent(a);
    setMessages(await api.agents.history(a.id));
  }

  async function createProject(e) {
    e.preventDefault();
    setError('');
    try {
      await api.projects.create(newProject);
      setNewProject('');
      setProjects(await api.projects.list());
    } catch (err) {
      setError(cleanError(err));
    }
  }

  async function send(e) {
    e.preventDefault();
    const text = input.trim();
    if (!text || !current || busy) return;
    setInput('');
    setBusy(true);
    setMessages((m) => [...m, { role: 'user', content: text }]);
    try {
      const r = await api.agents.chat(current.id, text);
      setMessages((m) => [
        ...m,
        { role: 'assistant', content: r.text, meta: `${r.provider} · ${r.usage.input}/${r.usage.output} 토큰` },
      ]);
    } catch (err) {
      setMessages((m) => [...m, { role: 'assistant', content: '⚠️ ' + cleanError(err) }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app">
      {/* 상단 바 */}
      <header className="topbar">
        <span className="logo">🏢</span>
        <strong>{info?.name ?? '...'}</strong>
        <span className="sub">CEO 집무실</span>
        <button className="settings-btn" onClick={() => setShowSettings(true)}>⚙️ 설정</button>
      </header>
      {showSettings && <Settings onClose={() => setShowSettings(false)} onChanged={refreshAgents} />}

      <div className="body">
        {/* 왼쪽: 프로젝트 */}
        <aside className="panel projects">
          <h2>📁 프로젝트</h2>
          <form onSubmit={createProject} className="row">
            <input value={newProject} onChange={(e) => setNewProject(e.target.value)} placeholder="새 프로젝트 이름" />
            <button>+</button>
          </form>
          {error && <p className="error">{error}</p>}
          <ul>
            {projects.length === 0 && <li className="empty">아직 프로젝트가 없어요</li>}
            {projects.map((p) => (
              <li key={p.path} title={p.path}>{p.name}</li>
            ))}
          </ul>
          <p className="path">{info?.dir}</p>
        </aside>

        {/* 가운데: 사무실 */}
        <main className="panel office">
          <h2>🏢 사무실</h2>
          <div className="desks">
            {agents.map((a) => (
              <button
                key={a.id}
                className={'desk' + (current?.id === a.id ? ' active' : '')}
                onClick={() => selectAgent(a)}
              >
                <div className="avatar">🧑‍💻</div>
                <div className="name">{a.name}</div>
                <div className="role">{a.role}</div>
                <div className={'conn conn-' + a.activeProvider}>{PROVIDER_LABEL[a.activeProvider] || a.activeProvider}</div>
                <div className={'status' + (busy && current?.id === a.id ? ' working' : '')}>
                  {busy && current?.id === a.id ? '작업 중...' : '대기 중'}
                </div>
              </button>
            ))}
            <div className="desk hire">＋<div className="role">직원 채용 (준비 중)</div></div>
          </div>
        </main>

        {/* 오른쪽: 채팅 */}
        <section className="panel chat">
          <h2>💬 {current ? `${current.name}에게 지시` : '직원을 선택하세요'}</h2>
          <div className="messages">
            {messages.map((m, i) => (
              <div key={i} className={'msg ' + m.role}>
                {m.content}
                {m.meta && <div className="meta">{m.meta}</div>}
              </div>
            ))}
            <div ref={chatEnd} />
          </div>
          <form onSubmit={send} className="row">
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="지시 내용 입력" disabled={!current} />
            <button disabled={busy || !current}>지시</button>
          </form>
        </section>
      </div>
    </div>
  );
}

// IPC 에러 메시지 앞에 붙는 "Error invoking remote method ..." 제거
function cleanError(err) {
  return String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
