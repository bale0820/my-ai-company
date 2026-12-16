// preload: 메인 프로세스 기능 중 "허락한 것만" 화면에 window.company 로 열어준다.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('company', {
  info: () => ipcRenderer.invoke('company:info'),
  agents: {
    list: () => ipcRenderer.invoke('agents:list'),
    history: (agentId) => ipcRenderer.invoke('agents:history', agentId),
    chat: (agentId, message) => ipcRenderer.invoke('agents:chat', { agentId, message }),
  },
  projects: {
    list: () => ipcRenderer.invoke('projects:list'),
    create: (name) => ipcRenderer.invoke('projects:create', name),
  },
});
