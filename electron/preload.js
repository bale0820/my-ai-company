// preload: 메인 프로세스 기능 중 "허락한 것만" 화면에 window.company 로 열어준다.
const { contextBridge, ipcRenderer } = require('electron');

// 메인 → 화면 이벤트 구독 (해제 함수를 돌려준다)
function on(channel, cb) {
  const handler = (e, data) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('company', {
  info: () => ipcRenderer.invoke('company:info'),
  agents: {
    list: () => ipcRenderer.invoke('agents:list'),
    history: (agentId, projectName) => ipcRenderer.invoke('agents:history', { agentId, projectName }),
    chat: (agentId, message) => ipcRenderer.invoke('agents:chat', { agentId, message }),
    work: (agentId, projectName, message) => ipcRenderer.invoke('agents:work', { agentId, projectName, message }),
    stop: (agentId, projectName) => ipcRenderer.invoke('agents:stop', { agentId, projectName }),
    setModel: (agentId, model) => ipcRenderer.invoke('agents:setModel', { agentId, model }),
    onEvent: (cb) => on('agents:event', cb),
  },
  usage: {
    summary: () => ipcRenderer.invoke('usage:summary'),
  },
  models: {
    list: () => ipcRenderer.invoke('models:list'),
  },
  departments: {
    list: () => ipcRenderer.invoke('departments:list'),
    addTerm: (departmentId, term, meaning) => ipcRenderer.invoke('departments:addTerm', { departmentId, term, meaning }),
    removeTerm: (departmentId, term) => ipcRenderer.invoke('departments:removeTerm', { departmentId, term }),
  },
  approvals: {
    list: () => ipcRenderer.invoke('approval:list'),
    respond: (id, approved, reason) => ipcRenderer.invoke('approval:respond', { id, approved, reason }),
    onRequest: (cb) => on('approval:request', cb),
  },
  projects: {
    list: () => ipcRenderer.invoke('projects:list'),
    create: (name) => ipcRenderer.invoke('projects:create', name),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    reloadEnv: () => ipcRenderer.invoke('settings:reloadEnv'),
    saveValue: (name, value) => ipcRenderer.invoke('settings:saveValue', { name, value }),
    set: (patch) => ipcRenderer.invoke('settings:set', patch),
  },
  claude: {
    status: () => ipcRenderer.invoke('claude:status'),
    login: () => ipcRenderer.invoke('claude:login'),
    logout: () => ipcRenderer.invoke('claude:logout'),
  },
});
