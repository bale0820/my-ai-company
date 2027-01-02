import React, { useEffect, useRef, useState } from 'react';
import Settings from './Settings.jsx';
import ApprovalCard from './ApprovalCard.jsx';
import Glossary, { Highlight } from './Glossary.jsx';
import UsageModal from './UsageModal.jsx';
import HireModal from './HireModal.jsx';
import TaskBoard from './TaskBoard.jsx';
import MeetingRoom from './MeetingRoom.jsx';
import Market from './Market.jsx';
import ProjectRun from './ProjectRun.jsx';
import Knowledge from './Knowledge.jsx';
import Diagnose from './Diagnose.jsx';
import Customers from './Customers.jsx';
import History from './History.jsx';
import CodeMap from './CodeMap.jsx';
import ProjectSync, { CloneModal } from './ProjectSync.jsx';
import ProjectPRs from './ProjectPRs.jsx';
import AutoPilot from './AutoPilot.jsx';
import Lab from './Lab.jsx';
import Plan from './Plan.jsx';
import Anything from './Anything.jsx';
import DataStore from './DataStore.jsx';
import Loops from './Loops.jsx';
import GameStudio from './GameStudio.jsx';
import EnhanceButton from './PromptEnhancer.jsx';
import { startRecording, stopRecording, cancelRecording, speak, stopSpeaking } from './voice.js';
import { cleanError } from './util.js';

export const AVATAR = { office: '🕴️', planning: '🧑‍💼', dev: '🧑‍💻', qa: '🕵️', design: '🧑‍🎨', docs: '✍️', edu: '🧑‍🏫', biz: '🤝', customer: '🙋', legal: '🧑‍⚖️' };

const api = window.company;

const PROVIDER_LABEL = {
  claude: 'Claude · API 키',
  'claude-account': 'Claude · 계정',
  openai: 'GPT · API 키',
  'openai-account': 'GPT · 계정',
  local: '🏠 사내 AI · 무료',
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
  const [busyKeys, setBusyKeys] = useState([]); // 작업 중인 "직원::프로젝트" (메인 프로세스가 알려줌)
  const [approvals, setApprovals] = useState([]);
  const [newProject, setNewProject] = useState('');
  const [error, setError] = useState('');
  const [departments, setDepartments] = useState([]);
  const [models, setModels] = useState([]);
  const [monthCost, setMonthCost] = useState(null);
  const [tab, setTab] = useState('office'); // office | board | meeting | loops | game | market | (프로젝트) run | history | map
  // 프로젝트를 닫으면 프로젝트 도구 탭(미리보기·기록·지도)에서 사무실로
  useEffect(() => { setPrPreview(null); }, [project?.name]);
  useEffect(() => { api.pr.counts().then(setPrCounts).catch(() => {}); }, []);
  useEffect(() => {
    const check = () => api.autopilot.list().then((l) => setApRunning(l.some((r) => ['running', 'pausing', 'planning'].includes(r.status)))).catch(() => {});
    check();
    const offs = [api.on('autopilot-changed', check), api.on('autopilot-report', (d) => flash(`${d.title} — ${d.text}`))];
    return () => offs.forEach((o) => o());
  }, []);
  useEffect(() => { api.sync.summary().then((r) => setSyncInfo(r.projects || {})).catch(() => {}); }, []);
  useEffect(() => { if (!project && ['run', 'history', 'map', 'sync', 'pr'].includes(tab)) setTab('office'); }, [project, tab]);
  const [modal, setModal] = useState(null); // settings | usage | hire
  const [hireDept, setHireDept] = useState(null);
  const [showGlossary, setShowGlossary] = useState(false);
  const [confirmFire, setConfirmFire] = useState(null);
  const [toast, setToast] = useState('');
  const [update, setUpdate] = useState(null); // 🔄 업데이트 상태
  const [autoRun, setAutoRun] = useState(false); // ▶ 버튼으로 들어왔을 때 바로 실행
  const [runningIds, setRunningIds] = useState([]); // 실행 중인 프로젝트
  const chatEnd = useRef(null);
  const inputRef = useRef(null);
  const view = useRef({ agentId: null, projectName: '' }); // 이벤트 핸들러에서 최신 선택값 참조
  // 🎙️ 음성
  const [mic, setMic] = useState('idle'); // idle | rec | stt
  const [micSec, setMicSec] = useState(0);
  const voiceCfg = useRef({});
  const micRef = useRef('idle');
  const agentsRef = useRef([]);
  const [diag, setDiag] = useState(null); // 🩺 마지막 자가 진단 요약
  const [settingsFocus, setSettingsFocus] = useState('');
  const [motto, setMotto] = useState('');
  // 창 제목(맨 위 제목 줄)에도 문구를 늘 보이게
  useEffect(() => { document.title = motto ? `${motto} · My AI Company` : 'My AI Company'; }, [motto]);
  const [splash, setSplash] = useState('');
  const [apRunning, setApRunning] = useState(false); // 🤖 자율 모드 진행 중 표시
  const [prCounts, setPrCounts] = useState({}); // 🔀 프로젝트별 열린 PR 수
  const [prPreview, setPrPreview] = useState(null); // ▶ PR 작업 폴더 미리보기 ("이름#PR3")
  const [syncInfo, setSyncInfo] = useState({}); // ☁️ 프로젝트별 GitHub 연결 상태
  const [cust, setCust] = useState(null); // 🤝 고객팀 요약 (안 읽은 수, CEO 승인 대기)
  const sendRef = useRef(null);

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
      setBusyKeys(await api.agents.busy());
      setUpdate(await api.update.status());
      refreshCost();
      refreshRunning();
      const list = await api.agents.list();
      setAgents(list);
      if (list[0]) open(list[0], null);
    })();

    const offs = [
      // 대화 기록 한 줄 추가 (내 지시, 직원 답변, 활동, 리뷰) → 지금 보고 있는 화면이면 바로 표시
      api.on('agent-event', ({ agentId, projectName, entry }) => {
        const v = view.current;
        if (v.agentId === agentId && (v.projectName || '') === (projectName || '')) {
          setMessages((m) => [...m, entry]);
          if (entry.role === 'assistant' && voiceCfg.current.voiceReadAloud) speak(entry.content, voiceCfg.current.voiceName); // 🔊 답변 읽기
        }
        if (entry.role === 'assistant' || entry.role === 'review') {
          refreshCost();
          refreshAgents(); // 실제로 쓴 연결(구독/API/mock)이 책상 표시와 어긋나지 않게
        }
      }),
      api.on('approval-request', (req) => setApprovals((a) => [...a, req])),
      api.on('approval-resolved', ({ id }) => setApprovals((a) => a.filter((x) => x.id !== id))),
      api.on('busy-changed', setBusyKeys),
      api.on('agents-changed', async () => {
        refreshAgents();
        setDepartments(await api.departments.list());
      }),
      api.on('projects-changed', async () => setProjects(await api.projects.list())),
      api.on('update-status', setUpdate),
      // Ctrl+Shift+Space: 한비서에게 말하기 (한 번 더 누르면 녹음 끝)
      api.on('voice-hotkey', async () => {
        if (micRef.current === 'rec') return toggleMic();
        if (micRef.current !== 'idle') return;
        const chief = agentsRef.current.find((a) => a.departmentId === 'office');
        if (chief) await open(chief, null);
        toggleMic();
      }),
      api.on('models-changed', async () => setModels(await api.models.list())),
      // 🔔 작업 완료 음성 알림 (지금 그 대화를 보고 있고 🔊 답변 읽기가 켜져 있으면 답변을 읽으니 생략)
      api.on('work-done', (d) => {
        const c = voiceCfg.current;
        if (c.doneAlert === false || c.doneVoice === false) return;
        const v = view.current;
        if (c.voiceReadAloud && v.agentId === d.agentId && (v.projectName || '') === d.projectName) return;
        speak(d.ok ? `${d.agentName}이 ${d.projectName} 작업을 마쳤어요${d.changed ? `. 파일 ${d.changed}개를 바꿨어요` : ''}` : `${d.agentName}의 ${d.projectName} 작업이 실패했어요. 확인해 주세요`, c.voiceName);
      }),
      api.on('failover', (d) => flash(d.text)),
      api.on('sync-notice', (d) => flash(d.text)),
      api.on('pr-changed', () => api.pr.counts().then(setPrCounts).catch(() => {})),
      api.on('sync-changed', () => api.sync.summary().then((r) => setSyncInfo(r.projects || {})).catch(() => {})),
      api.on('customers-changed', (s) => setCust(s)),
      api.on('customer-notice', (d) => flash(`${d.title}${d.body ? ` — ${d.body}` : ''}`)),
      api.market.on('apps-changed', refreshRunning),
      api.market.on('app-stopped', refreshRunning),
      api.market.on('app-url', refreshRunning),
    ];
    // 🩺 켜고 10초 뒤 조용히 자가 진단 (문제가 있으면 🩺 버튼에 숫자가 뜬다)
    api.cust.summary().then(setCust).catch(() => {});
    const diagTimer = setTimeout(() => api.diag.run().then((r) => setDiag(r.summary)).catch(() => {}), 10000);
    offs.push(() => clearTimeout(diagTimer));
    const onFocus = () => refreshAgents(); // 창으로 돌아오면 연결 상태 다시 읽기
    window.addEventListener('focus', onFocus);
    return () => {
      offs.forEach((off) => off());
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  // 중괄호 필수: 최신 브라우저는 scrollIntoView가 Promise를 돌려줘서, 그대로 return하면 React가 정리 함수로 착각한다
  useEffect(() => {
    chatEnd.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, approvals]);

  function flash(text) {
    setToast(text);
    setTimeout(() => setToast(''), 2500);
  }

  // 실행 중인 프로젝트 목록 (프로젝트 옆 ▶/● 표시용)
  async function refreshRunning() {
    const ps = await api.projects.list();
    const st = await Promise.all(ps.map((p) => api.market.info(`p:${p.name}`).then((i) => (i.running ? p.name : null)).catch(() => null)));
    setRunningIds(st.filter(Boolean));
  }

  async function refreshCost() {
    const u = await api.usage.summary();
    setMonthCost(u.apiCostUsd);
  }

  async function refreshAgents() {
    const list = await api.agents.list();
    setAgents(list);
    setCurrent((c) => (c ? list.find((a) => a.id === c.id) || list[0] : c));
  }

  async function changeModel(agentId, model) {
    await api.agents.setModel(agentId, model);
  }

  // 직원 + 프로젝트 조합으로 화면 열기 (기록은 파일에서 불러온다)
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
      if (current) open(current, p);
    } catch (err) {
      setError(cleanError(err));
    }
  }

  // 🎙️ 녹음 시작/끝 → 받아쓰기 → (설정에 따라) 바로 보내기
  function setMicState(v) {
    micRef.current = v;
    setMic(v);
  }
  async function toggleMic() {
    if (micRef.current === 'idle') {
      try {
        stopSpeaking();
        await startRecording();
        setMicState('rec');
        setMicSec(0);
      } catch (err) {
        flash('⚠️ 마이크를 쓸 수 없어요. Windows 설정 → 개인 정보 → 마이크에서 앱 접근을 켜 주세요. (' + cleanError(err) + ')');
      }
    } else if (micRef.current === 'rec') {
      setMicState('stt');
      try {
        const wav = await stopRecording();
        if (!wav) return flash('🎙️ 너무 짧아요. 버튼을 누르고 말한 다음 다시 누르세요.');
        const r = await api.voice.transcribe(wav);
        if (!r.text) return flash('🎙️ 알아들은 말이 없어요. 다시 말해 주세요.');
        if (voiceCfg.current.voiceAutoSend !== false && sendRef.current) sendRef.current(r.text);
        else { setInput(r.text); inputRef.current?.focus(); }
      } catch (err) {
        flash('⚠️ ' + cleanError(err));
      } finally {
        setMicState('idle');
      }
    }
  }

  // 보내면 끝: 내 메시지와 답변은 모두 agent-event로 들어온다
  async function send(e, spoken) {
    e?.preventDefault();
    const text = (spoken ?? input).trim();
    if (!text || !current || busy) return;
    if (!spoken) setInput('');
    try {
      if (project) await api.agents.work(current.id, project.name, text);
      else await api.agents.chat(current.id, text);
    } catch (err) {
      flash('⚠️ ' + cleanError(err));
    }
  }

  async function respond(id, approved, reason) {
    await api.approvals.respond(id, approved, reason);
  }

  async function clearHistory() {
    await api.agents.clearHistory(current.id, project?.name || '');
    setMessages([]);
    flash('대화 기록을 지웠어요');
  }

  async function fire(agent) {
    try {
      await api.agents.fire(agent.id);
      flash(`${agent.name} 퇴사 처리했어요`);
    } catch (err) {
      flash('⚠️ ' + cleanError(err));
    }
    setConfirmFire(null);
  }

  // 📌 답변을 지식 창고에 저장: 바로 앞 질문과 함께 Q/A로
  async function pin(i) {
    const a = messages[i];
    const q = [...messages.slice(0, i)].reverse().find((m) => m.role === 'user');
    const text = q ? `Q: ${q.content}\nA: ${a.content}` : a.content;
    try {
      await api.knowledge.add(text, `${current?.name || ''}의 답변`, current?.name || '');
      flash('📌 지식 창고에 저장했어요');
    } catch (err) {
      flash('⚠️ ' + cleanError(err));
    }
  }

  sendRef.current = (text) => send(null, text);
  agentsRef.current = agents;
  // 녹음 시간 표시 (2분이면 자동으로 끝)
  useEffect(() => {
    if (mic !== 'rec') return;
    const t = setInterval(() => setMicSec((x) => { if (x + 1 >= 120) toggleMic(); return x + 1; }), 1000);
    return () => clearInterval(t);
  }, [mic]);
  // 음성 설정 불러오기 (설정 창을 닫을 때마다 다시)
  useEffect(() => {
    if (modal === null) api.settings.get().then((r) => { voiceCfg.current = r.settings || {}; setMotto(r.settings?.motto || ''); }).catch(() => {});
  }, [modal]);
  // ✨ 회사 문구: 켤 때 한 번 크게
  useEffect(() => {
    api.settings.get().then((r) => {
      const m = r.settings?.motto || '';
      setMotto(m);
      if (m && r.settings?.mottoSplash !== false) { setSplash(m); setTimeout(() => setSplash(''), 2600); }
    }).catch(() => {});
  }, []);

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
      {splash && (
        <div className="motto-splash" onClick={() => setSplash('')}>
          <div className="motto-splash-text">{splash.split(/\s+—\s+/).map((part, i) => <div key={i} className={i ? 'motto-sub' : ''}>{part}</div>)}</div>
        </div>
      )}
      {motto && (
        <div className="motto-bar" title="⚙️ 설정 → ✨ 회사 문구에서 바꿀 수 있어요">
          {motto.split(/\s+—\s+/).map((part, i) => <span key={i} className={i ? 'motto-bar-sub' : 'motto-bar-main'}>{i ? ' · ' : '✨ '}{part}</span>)}
        </div>
      )}
      <header className="topbar">
        <span className="logo">🏢</span>
        <strong>{info?.name ?? '...'}</strong>
        <span className="sub">CEO 집무실 · v{info?.version}</span>
        {approvals.length > 0 && <span className="inbox">📥 결재 대기 {approvals.length}</span>}
        {update?.status === 'available' && (
          <button className="update-btn" onClick={() => api.update.download().catch((e) => flash('⚠️ ' + cleanError(e)))} title={update.notes || ''}>
            🔄 v{update.latest} 받기
          </button>
        )}
        {update?.status === 'downloading' && <span className="update-btn busy">🔄 받는 중 {update.percent}%</span>}
        {update?.status === 'downloaded' && (
          <button className="update-btn ready" onClick={() => api.update.install()}>✨ 재시작해서 v{update.latest} 설치</button>
        )}
        <div className="toolbar">
        <button className="cost-btn" onClick={() => setModal('usage')} title="인건비 현황">
          💰 이번 달 ${(monthCost || 0).toFixed(2)}
        </button>
        <button className={`settings-btn${cust?.waitingCeo ? ' diag-meh' : ''}`} onClick={() => setModal('customers')} title="고객팀: 고객 포털로 들어온 요청 관리">
          🤝 고객{cust?.unread ? ` ${cust.unread}` : ''}{cust?.waitingCeo ? ' ⭐' : ''}
        </button>
        <button className={`settings-btn${diag?.fail ? ' diag-bad' : diag?.warn ? ' diag-meh' : ''}`} onClick={() => setModal('diagnose')} title="자가 진단: 프로그램이 제대로 돌아가는지 점검">
          🩺{diag ? (diag.fail ? ` ${diag.fail}` : diag.warn ? ` ${diag.warn}` : '') : ''}
        </button>
        <button className="settings-btn" onClick={() => setModal('knowledge')} title="지식 창고: 직원에게 가르친 내용">📚 지식</button>
        <button className="any-btn" onClick={() => setModal('anything')} title="만들고 싶은 걸 한 줄로 적으면 알아서 만들어요">🪄 무엇이든 만들기</button>
        <button className="settings-btn" onClick={() => setModal('settings')}>⚙️ 설정</button>
        </div>
      </header>
      {modal === 'usage' && <UsageModal models={models} onChangeModel={changeModel} onClose={() => { setModal(null); refreshCost(); }} />}
      {modal === 'clone' && <CloneModal onClose={() => setModal(null)} onCloned={async (r) => { setProjects(await api.projects.list()); flash(`📥 「${r.name}」을 가져왔어요`); }} />}
      {modal === 'knowledge' && <Knowledge onClose={() => setModal(null)} />}
      {modal === 'anything' && <Anything flash={flash} onClose={() => setModal(null)} onOpenAuto={() => setTab('auto')} />}
      {modal === 'settings' && <Settings agents={agents} focus={settingsFocus} onClose={() => { setModal(null); setSettingsFocus(''); }} onChanged={refreshAgents} />}
      {modal === 'customers' && (
        <Customers
          agents={agents}
          flash={flash}
          onClose={() => setModal(null)}
          onOpenProject={(projectName, agentId) => {
            setModal(null);
            const agent = agentsRef.current.find((a) => a.id === agentId) || agentsRef.current.find((a) => a.departmentId === 'dev') || agentsRef.current[0];
            if (agent) open(agent, projects.find((x) => x.name === projectName) || { name: projectName });
          }}
        />
      )}
      {modal === 'diagnose' && (
        <Diagnose
          onClose={() => setModal(null)}
          onDone={(r) => setDiag(r.summary)}
          onOpenSettings={(focus) => { setSettingsFocus(focus); setModal('settings'); }}
          onAsk={async () => {
            const { agentId } = await api.diag.ask();
            setModal(null);
            const chief = agentsRef.current.find((a) => a.id === agentId);
            if (chief) open(chief, null);
          }}
        />
      )}
      {modal === 'hire' && (
        <HireModal departments={departments} models={models} initialDept={hireDept} onClose={() => setModal(null)} onHired={(m) => flash(`🎉 ${m.name} 입사!`)} />
      )}
      {toast && <div className="global-toast">{toast}</div>}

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
            <li className={!project ? 'selected' : ''} onClick={() => current && open(current, null)}>💬 일반 대화</li>
            {projects.length === 0 && <li className="empty">아직 프로젝트가 없어요</li>}
            {projects.map((p) => (
              <li key={p.path} title={p.path} className={project?.name === p.name ? 'selected' : ''} onClick={() => current && open(current, p)}>
                📂 {p.name}
                {prCounts[p.name] > 0 && <span className="pr-badge" title={`열린 PR ${prCounts[p.name]}개`} onClick={(e) => { e.stopPropagation(); if (current) open(current, p); setTab('pr'); }}>🔀{prCounts[p.name]}</span>}
                {syncInfo[p.name]?.conflict ? <span className="sync-badge bad" title="GitHub 충돌: ☁️ GitHub 탭에서 해결">⚠️</span>
                  : syncInfo[p.name]?.remoteNewer ? <span className="sync-badge" title="다른 PC에서 올린 새 변경이 있어요" onClick={(e) => { e.stopPropagation(); if (current) open(current, p); setTab('sync'); }}>⬇️</span>
                  : syncInfo[p.name] ? <span className="sync-badge dim" title={`GitHub 연결됨: ${syncInfo[p.name].owner}/${syncInfo[p.name].repo}`}>☁️</span> : null}
                {approvals.some((a) => a.projectName === p.name) && <span className="dot" />}
                <button
                  className={'run-btn' + (runningIds.includes(p.name) ? ' on' : '')}
                  title={runningIds.includes(p.name) ? '실행 중 · 미리보기 보기' : '실행 / 미리보기'}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (current) open(current, p);
                    setTab('run');
                    if (!runningIds.includes(p.name)) setAutoRun(true);
                  }}
                >
                  {runningIds.includes(p.name) ? '●' : '▶'}
                </button>
              </li>
            ))}
          </ul>
          <button className="ghost small clone-btn" onClick={() => setModal('clone')} title="다른 PC에서 GitHub에 올린 프로젝트를 이 PC로 받기">📥 GitHub에서 가져오기</button>
          <p className="path">{info?.dir}</p>
        </aside>

        {/* 가운데: 사무실 / 작업 보드 / 회의실 */}
        <main className="panel office">
          <div className="tabs">
            <button className={tab === 'office' ? 'on' : ''} onClick={() => setTab('office')}>🏢 사무실</button>
            <button className={tab === 'plan' ? 'on' : ''} onClick={() => setTab('plan')}>🎯 계획</button>
            <button className={tab === 'board' ? 'on' : ''} onClick={() => setTab('board')}>📋 작업 보드</button>
            <button className={tab === 'meeting' ? 'on' : ''} onClick={() => setTab('meeting')}>🗣️ 회의실</button>
            <button className={tab === 'loops' ? 'on' : ''} onClick={() => setTab('loops')}>⏰ 예약</button>
            <button className={tab === 'game' ? 'on' : ''} onClick={() => setTab('game')}>🎮 게임</button>
            <button className={tab === 'data' ? 'on' : ''} onClick={() => setTab('data')}>🗄️ 데이터</button>
            <button className={tab === 'auto' ? 'on' : ''} onClick={() => setTab('auto')}>🤖 자율{apRunning ? ' ●' : ''}</button>
            <button className={tab === 'lab' ? 'on' : ''} onClick={() => setTab('lab')}>🧪 실험실</button>
            <button className={tab === 'market' ? 'on' : ''} onClick={() => setTab('market')}>🧰 앱 마켓</button>
            {/* 프로젝트 도구: 왼쪽에서 프로젝트를 골랐을 때만 */}
            {project && (
              <span className="tab-group" title={`📁 ${project.name}`}>
                <button className={tab === 'pr' ? 'on' : ''} onClick={() => setTab('pr')}>🔀 PR{prCounts[project.name] ? ` ${prCounts[project.name]}` : ''}</button>
                <button className={tab === 'run' ? 'on' : ''} onClick={() => { setPrPreview(null); setTab('run'); }}>▶ 미리보기</button>
                <button className={tab === 'history' ? 'on' : ''} onClick={() => setTab('history')}>🕰️ 기록</button>
                <button className={tab === 'map' ? 'on' : ''} onClick={() => setTab('map')}>🗺️ 지도</button>
                <button className={tab === 'sync' ? 'on' : ''} onClick={() => setTab('sync')}>☁️ GitHub{syncInfo[project.name]?.remoteNewer ? ' ⬇️' : ''}</button>
              </span>
            )}
          </div>

          {tab === 'office' && (
            <div className="office-bar">
              <span className="muted small">부서 {departments.length}개 · 직원 {agents.length}명</span>
              <button className="hire-btn" onClick={() => { setHireDept(null); setModal('hire'); }}>🧑‍💼 직원 채용</button>
            </div>
          )}
          {tab === 'office' && (
            <div className="floors">
              {departments.map((d) => (
                <div key={d.id} className={'dept' + (dept?.id === d.id ? ' active' : '')}>
                  <div className="dept-head">
                    <span className="dept-name">{d.icon} {d.name}</span>
                    <span className="dept-terms">👥 {d.memberIds.length} · 📖 {d.glossary.length}
                      <button className="dept-hire" title={`${d.name}에 직원 채용`} onClick={() => { setHireDept(d.id); setModal('hire'); }}>＋</button>
                    </span>
                  </div>
                  <p className="dept-mission">{d.mission}</p>
                  <div className="desks">
                    {agents
                      .filter((a) => a.departmentId === d.id)
                      .map((a, idx) => {
                        const working = busyKeys.some((k) => k.startsWith(a.id + '::'));
                        const waiting = approvals.some((x) => x.agentId === a.id);
                        return (
                          <div key={a.id} className={'desk' + (current?.id === a.id ? ' active' : '')} onClick={() => open(a, project)}>
                            {idx > 0 && (
                              <button className="fire-btn" title="퇴사" onClick={(e) => { e.stopPropagation(); setConfirmFire(a); }}>✕</button>
                            )}
                            <div className="avatar">{AVATAR[d.id] || '🧑‍💻'}</div>
                            <div className="name">{a.name}</div>
                            <div className="role">{a.title}</div>
                            <div className={'conn conn-' + a.activeProvider}>{PROVIDER_LABEL[a.activeProvider] || a.activeProvider}</div>
                            <div className="model-tag">{a.modelLabel}</div>
                            <div className={'status' + (waiting ? ' waiting' : working ? ' working' : '')}>
                              {waiting ? '✋ 결재 대기' : working ? '작업 중...' : '대기 중'}
                            </div>
                            {confirmFire?.id === a.id && (
                              <div className="confirm" onClick={(e) => e.stopPropagation()}>
                                <span>{a.name} 퇴사?</span>
                                <button className="danger" onClick={() => fire(a)}>퇴사</button>
                                <button onClick={() => setConfirmFire(null)}>취소</button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                  </div>
                </div>
              ))}
            </div>
          )}

          {tab === 'board' && <TaskBoard projects={projects} agents={agents} departments={departments} initialProject={project?.name} busyKeys={busyKeys} onOpen={(agentId, projectName) => {
            const a = agents.find((x) => x.id === agentId);
            const p = projects.find((x) => x.name === projectName);
            if (a && p) open(a, p);
          }} />}

          {tab === 'pr' && project && <ProjectPRs project={project} agents={agents} flash={flash} onPreview={(name) => { setPrPreview(name); setTab('run'); setAutoRun(true); }} />}
          {tab === 'run' && prPreview && <div className="pr-preview-bar">🔀 <b>{prPreview.replace(/^.*#/, '')}</b> 작업 폴더를 미리보는 중 (아직 합치기 전) <button className="link" onClick={() => setPrPreview(null)}>본 프로젝트 보기</button> <button className="link" onClick={() => setTab('pr')}>PR로 돌아가기</button></div>}
          {tab === 'run' && (
            <ProjectRun
              key={prPreview || project?.name}
              project={prPreview ? { name: prPreview } : project}
              agents={agents}
              currentAgent={current}
              autoStart={autoRun}
              onAutoStarted={() => setAutoRun(false)}
              flash={flash}
              onShowAgent={(agentId) => { const a = agents.find((x) => x.id === agentId); if (a) open(a, null); }}
              onAskFix={async (agentId, message) => {
                const a = agents.find((x) => x.id === agentId);
                if (!a || !project) return;
                await open(a, project);
                flash(`🛠️ ${a.name}에게 오류 수정을 맡겼어요`);
                api.agents.work(a.id, project.name, message).catch((err) => flash('⚠️ ' + cleanError(err)));
              }}
            />
          )}

          {tab === 'history' && <History project={project} flash={flash} />}
          {tab === 'map' && <CodeMap project={project} />}
          {tab === 'sync' && project && <ProjectSync project={project} flash={flash} />}
          {tab === 'loops' && <Loops agents={agents} projects={projects} flash={flash} />}
          {tab === 'game' && <GameStudio flash={flash} agents={agents} />}

          {tab === 'data' && <DataStore agents={agents} projects={projects} flash={flash} />}
          {tab === 'plan' && <Plan flash={flash} />}
          {tab === 'lab' && <Lab agents={agents} flash={flash} />}
          {tab === 'auto' && <AutoPilot projects={projects} project={project} agents={agents} flash={flash} onOpenPR={(name) => { const p = projects.find((x) => x.name === name); if (p && current) open(current, p); setTab('pr'); }} />}
          {tab === 'market' && <Market onImported={(name) => flash(`📂 "${name}" 프로젝트로 가져왔어요. 직원에게 분석이나 수정을 시켜 보세요`)} />}

          {tab === 'meeting' && <MeetingRoom departments={departments} agents={agents} projects={projects} onSentToBoard={() => { setTab('board'); flash('📋 작업 보드에 추가했어요'); }} />}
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
              <button className={'glossary-btn' + (showGlossary ? ' on' : '')} onClick={() => setShowGlossary((s) => !s)}>📖 용어집</button>
            )}
            {messages.length > 0 && !busy && (
              <button className="glossary-btn" onClick={clearHistory} title="이 대화 기록 지우기 (새로 시작)">🧹</button>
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
                {m.role === 'review' && <div className="review-head">🔁 {m.reviewer} 코드 리뷰</div>}
                {m.role === 'assistant' || m.role === 'note' || m.role === 'review' ? (
                  <Highlight text={m.content} glossary={dept?.glossary} onAsk={askTerm} />
                ) : (
                  m.content
                )}
                {m.meta && <div className="meta">{m.meta}</div>}
                {m.routed && i === messages.length - 1 && !project && (
                  <button className="reask-btn" disabled={busy} onClick={() => api.agents.reask(current.id).catch((e) => flash('⚠️ ' + cleanError(e)))}>
                    ☁️ {m.original}로 다시 묻기
                  </button>
                )}
                {m.role === 'assistant' && !m.content.startsWith('⚠️') && !m.content.startsWith('📌') && (
                  <span className="msg-tools">
                    <button title="🔊 소리로 듣기" onClick={() => speak(m.content, voiceCfg.current.voiceName)}>🔊</button>
                    <button title="📚 지식 창고에 저장 (다음부터 참고)" onClick={() => pin(i)}>📌</button>
                  </span>
                )}
              </div>
            ))}
            {busy && <div className="msg activity">⏳ 작업 중...</div>}
            {myApprovals.map((a) => <ApprovalCard key={a.id} request={a} onRespond={respond} />)}
            {otherApprovals > 0 && <p className="tip">다른 곳에 결재 대기 {otherApprovals}건이 있어요 (빨간 점)</p>}
            <div ref={chatEnd} />
          </div>
          <form onSubmit={send} className="row">
            <input
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={project ? `${project.name}에서 할 일 지시` : dept ? `${dept.name}에 질문하거나 지시하기` : '지시 내용 입력'}
              disabled={!current}
            />
            <EnhanceButton small label={false} text={input} kind={project ? 'work' : 'chat'} agents={agents} context={current ? `받는 사람: ${current.name} (${current.title})${project ? ` / 프로젝트: ${project.name}` : ''}` : ''} onApply={(t) => { setInput(t); inputRef.current?.focus(); }} />
            <button
              type="button"
              className={'mic-btn ' + mic}
              disabled={!current || mic === 'stt'}
              title="말로 지시하기 (Ctrl+Shift+Space: 어디서든 한비서에게)"
              onClick={toggleMic}
            >
              {mic === 'rec' ? `⏹ ${micSec}s` : mic === 'stt' ? '✍️…' : '🎙️'}
            </button>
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
