import React, { useEffect, useRef, useState } from 'react';
import Settings from './Settings.jsx';
import ApprovalCard from './ApprovalCard.jsx';
import Glossary, { Highlight } from './Glossary.jsx';
import UsageModal from './UsageModal.jsx';

const AVATAR = { planning: '🧑‍💼', dev: '🧑‍💻', qa: '🕵️', design: '🧑‍🎨', docs: '✍️', edu: '🧑‍🏫', biz: '🤝' };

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
  const [project, setProject] = useState(null); // 선택한 프로젝트 (null = 일반 대화)
  const [agents, setAgents] = useState([]);
  const [current, setCurrent] = useState(null); // 선택한 직원
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [busyKeys, setBusyKeys] = useState([]); // 작업 중인 "직원::프로젝트"
  const [approvals, setApprovals] = useState([]); // 결재 대기 목록
  const [newProject, setNewProject] = useState('');
  const [error, setError] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [departments, setDepartments] = useState([]);
  const [showGlossary, setShowGlossary] = useState(false);
  const [showUsage, setShowUsage] = useState(false);
  const [models, setModels] = useState([]);
  const [monthCost, setMonthCost] = useState(null);
  const chatEnd = useRef(null);
  const inputRef = useRef(null);
  const view = useRef({ agentId: null, projectName: '' }); // 이벤트 핸들러에서 최신 선택값 참조

  const key = (agentId, projectName) => `${agentId}::${projectName || ''}`;
  const currentKey = current ? key(current.id, project?.name) : '';
  const busy = busyKeys.includes(currentKey);

  // 프로그램 켜질 때 회사 정보 불러오기 + 이벤트 구독
  useEffect(() => {
    (async () => {
      setInfo(await api.info());
      setProjects(await api.projects.list());
      setApprovals(await api.approvals.list());
      setDepartments(await api.departments.list());
      setModels(await api.models.list());
      refreshCost();
      const list = await api.agents.list();
      setAgents(list);
      if (list[0]) open(list[0], null);
    })();

    // 직원 작업 진행 상황 (활동 기록) → 지금 보고 있는 화면이면 바로 추가
    const offEvent = api.agents.onEvent(({ agentId, projectName, entry }) => {
      const v = view.current;
      if (v.agentId === agentId && (v.projectName || '') === (projectName || '')) {
        setMessages((m) => [...m, entry]);
      }
    });
    // 결재 요청 도착
    const offApproval = api.approvals.onRequest((req) => setApprovals((a) => [...a, req]));
    return () => {
      offEvent();
      offApproval();
    };
  }, []);

  // 중괄호 필수: 최신 브라우저는 scrollIntoView가 Promise를 돌려줘서, 그대로 return하면 React가 정리 함수로 착각한다
  useEffect(() => {
    chatEnd.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, approvals]);

  async function refreshCost() {
    const u = await api.usage.summary();
    setMonthCost(u.apiCostUsd);
  }

  async function changeModel(agentId, model) {
    await api.agents.setModel(agentId, model);
    await refreshAgents();
  }

  async function refreshAgents() {
    const list = await api.agents.list();
    setAgents(list);
    setCurrent((c) => (c ? list.find((a) => a.id === c.id) || c : c));
  }

  // 직원 + 프로젝트 조합으로 화면 열기
  async function open(agent, proj) {
    setCurrent(agent);
    setProject(proj);
    view.current = { agentId: agent.id, projectName: proj?.name || '' };
    setMessages(await api.agents.history(agent.id, proj?.name || ''));
  }

  async function createProject(e) {
    e.preventDefault();
    setError('');
    try {
      const p = await api.projects.create(newProject);
      setNewProject('');
      setProjects(await api.projects.list());
      if (current) open(current, p);
    } catch (err) {
      setError(cleanError(err));
    }
  }

  async function send(e) {
    e.preventDefault();
    const text = input.trim();
    if (!text || !current || busy) return;
    const k = currentKey;
    const agentId = current.id;
    const projectName = project?.name;
    setInput('');
    setBusyKeys((b) => [...b, k]);
    setMessages((m) => [...m, { role: 'user', content: text }]);

    try {
      let entry;
      if (projectName) {
        entry = await api.agents.work(agentId, projectName, text); // 프로젝트 폴더에서 실제 작업
      } else {
        const r = await api.agents.chat(agentId, text); // 일반 대화
        entry = { role: 'assistant', content: r.text, meta: r.meta };
      }
      if (view.current.agentId === agentId && (view.current.projectName || '') === (projectName || '')) {
        setMessages((m) => [...m, entry]);
      }
    } catch (err) {
      setMessages((m) => [...m, { role: 'assistant', content: '⚠️ ' + cleanError(err) }]);
    } finally {
      setBusyKeys((b) => b.filter((x) => x !== k));
      refreshCost();
    }
  }

  async function respond(id, approved, reason) {
    await api.approvals.respond(id, approved, reason);
    setApprovals((a) => a.filter((x) => x.id !== id));
    setMessages((m) => [...m, { role: 'activity', content: approved ? '✅ CEO 승인' : `❌ CEO 반려${reason ? `: ${reason}` : ''}` }]);
  }

  // 용어를 누르면 질문을 입력창에 채워 준다
  function askTerm(term) {
    setInput(`"${term}"이(가) 뭐야? 우리 회사 일에 빗대서 쉽게 설명해줘`);
    inputRef.current?.focus();
  }

  function updateGlossary(departmentId, glossary) {
    setDepartments((ds) => ds.map((d) => (d.id === departmentId ? { ...d, glossary } : d)));
  }

  const dept = departments.find((d) => d.id === current?.departmentId);
  const myApprovals = approvals.filter((a) => a.key === currentKey);
  const otherApprovals = approvals.length - myApprovals.length;

  return (
    <div className="app">
      <header className="topbar">
        <span className="logo">🏢</span>
        <strong>{info?.name ?? '...'}</strong>
        <span className="sub">CEO 집무실</span>
        {approvals.length > 0 && <span className="inbox">📥 결재 대기 {approvals.length}</span>}
        <button className="cost-btn" onClick={() => setShowUsage(true)} title="인건비 현황">
          💰 이번 달 ${(monthCost || 0).toFixed(2)}
        </button>
        <button className="settings-btn" onClick={() => setShowSettings(true)}>⚙️ 설정</button>
      </header>
      {showUsage && <UsageModal models={models} onChangeModel={changeModel} onClose={() => { setShowUsage(false); refreshCost(); }} />}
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
            <li className={!project ? 'selected' : ''} onClick={() => current && open(current, null)}>
              💬 일반 대화
            </li>
            {projects.length === 0 && <li className="empty">아직 프로젝트가 없어요</li>}
            {projects.map((p) => (
              <li
                key={p.path}
                title={p.path}
                className={project?.name === p.name ? 'selected' : ''}
                onClick={() => current && open(current, p)}
              >
                📂 {p.name}
                {approvals.some((a) => a.projectName === p.name) && <span className="dot" />}
              </li>
            ))}
          </ul>
          <p className="path">{info?.dir}</p>
        </aside>

        {/* 가운데: 사무실 */}
        <main className="panel office">
          <h2>🏢 사무실 <span className="muted small">부서를 눌러 팀장과 대화하세요</span></h2>
          <div className="floors">
            {departments.map((d) => (
              <div key={d.id} className={'dept' + (dept?.id === d.id ? ' active' : '')}>
                <div className="dept-head">
                  <span className="dept-name">{d.icon} {d.name}</span>
                  <span className="dept-terms">📖 {d.glossary.length}</span>
                </div>
                <p className="dept-mission">{d.mission}</p>
                <div className="desks">
                  {agents
                    .filter((a) => a.departmentId === d.id)
                    .map((a) => {
                      const working = busyKeys.some((k) => k.startsWith(a.id + '::'));
                      const waiting = approvals.some((x) => x.agentId === a.id);
                      return (
                        <button
                          key={a.id}
                          className={'desk' + (current?.id === a.id ? ' active' : '')}
                          onClick={() => open(a, project)}
                        >
                          <div className="avatar">{AVATAR[d.id] || '🧑‍💻'}</div>
                          <div className="name">{a.name}</div>
                          <div className="role">{a.title}</div>
                          <div className={'conn conn-' + a.activeProvider}>{PROVIDER_LABEL[a.activeProvider] || a.activeProvider}</div>
                          <div className="model-tag">{a.modelLabel}</div>
                          <div className={'status' + (waiting ? ' waiting' : working ? ' working' : '')}>
                            {waiting ? '✋ 결재 대기' : working ? '작업 중...' : '대기 중'}
                          </div>
                        </button>
                      );
                    })}
                </div>
              </div>
            ))}
          </div>
        </main>

        {/* 오른쪽: 채팅 + 결재 */}
        <section className="panel chat">
          <h2>
            {dept ? `${dept.icon} ${dept.name}` : '💬'} · {current ? `${current.name} ${current.title || ''}` : '직원을 선택하세요'}
            <span className="where">{project ? `📂 ${project.name}` : '일반 대화'}</span>
            {current && models.length > 0 && (
              <select className="model-select" value={current.model} onChange={(e) => changeModel(current.id, e.target.value)} title="이 직원이 쓸 모델">
                {models.map((m) => <option key={m.id} value={m.id}>{m.label} {m.tier}</option>)}
              </select>
            )}
            {dept && (
              <button className={'glossary-btn' + (showGlossary ? ' on' : '')} onClick={() => setShowGlossary((s) => !s)}>
                📖 용어집
              </button>
            )}
          </h2>
          {showGlossary && dept && <Glossary department={dept} onAsk={askTerm} onChanged={updateGlossary} />}
          <div className="messages">
            {messages.length === 0 && project && (
              <p className="tip">
                이 프로젝트 폴더에서 일을 시켜 보세요. 예: "Express로 Hello API 만들어줘"
                <br />파일을 만들거나 명령을 실행하기 전에 결재를 요청해요.
              </p>
            )}
            {messages.map((m, i) => (
              <div key={i} className={'msg ' + m.role}>
                {m.role === 'assistant' || m.role === 'note' ? (
                  <Highlight text={m.content} glossary={dept?.glossary} onAsk={askTerm} />
                ) : (
                  m.content
                )}
                {m.meta && <div className="meta">{m.meta}</div>}
              </div>
            ))}
            {myApprovals.map((a) => (
              <ApprovalCard key={a.id} request={a} onRespond={respond} />
            ))}
            {otherApprovals > 0 && <p className="tip">다른 프로젝트에 결재 대기 {otherApprovals}건이 있어요 (빨간 점)</p>}
            <div ref={chatEnd} />
          </div>
          <form onSubmit={send} className="row">
            <input
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                project ? `${project.name}에서 할 일 지시` : dept ? `${dept.name}에 질문하거나 지시하기` : '지시 내용 입력'
              }
              disabled={!current}
            />
            {busy && project ? (
              <button type="button" className="stop" onClick={() => api.agents.stop(current.id, project.name)}>중지</button>
            ) : (
              <button disabled={busy || !current}>지시</button>
            )}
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
