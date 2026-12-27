// preload: 메인 프로세스 기능 중 "허락한 것만" 화면에 window.company 로 열어준다.
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel, args) => ipcRenderer.invoke(channel, args);

// 회사 이벤트 구독 (해제 함수를 돌려준다)
function on(event, cb) {
  const channel = 'company:' + event;
  const handler = (e, data) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('company', {
  info: () => call('company:info'),
  on, // on('agent-event' | 'approval-request' | 'approval-resolved' | 'busy-changed' | 'tasks-changed' | 'meeting-progress' | 'agents-changed' | 'projects-changed' | 'remote-changed', cb)

  agents: {
    list: () => call('agents:list'),
    history: (agentId, projectName) => call('agents:history', { agentId, projectName }),
    clearHistory: (agentId, projectName) => call('agents:clearHistory', { agentId, projectName }),
    chat: (agentId, message) => call('agents:chat', { agentId, message }),
    reask: (agentId) => call('agents:reask', { agentId }),
    work: (agentId, projectName, message) => call('agents:work', { agentId, projectName, message }),
    stop: (agentId, projectName) => call('agents:stop', { agentId, projectName }),
    busy: () => call('agents:busy'),
    setModel: (agentId, model) => call('agents:setModel', { agentId, model }),
    hire: (data) => call('agents:hire', data),
    update: (agentId, patch) => call('agents:update', { agentId, patch }),
    fire: (agentId) => call('agents:fire', { agentId }),
  },
  departments: {
    list: () => call('departments:list'),
    addTerm: (departmentId, term, meaning) => call('departments:addTerm', { departmentId, term, meaning }),
    removeTerm: (departmentId, term) => call('departments:removeTerm', { departmentId, term }),
  },
  projects: {
    list: () => call('projects:list'),
    create: (name) => call('projects:create', { name }),
  },
  approvals: {
    list: () => call('approval:list'),
    respond: (id, approved, reason) => call('approval:respond', { id, approved, reason }),
  },
  tasks: {
    list: (project) => call('tasks:list', { project }),
    create: (data) => call('tasks:create', data),
    update: (id, patch) => call('tasks:update', { id, patch }),
    remove: (id) => call('tasks:remove', { id }),
    run: (id) => call('tasks:run', { id }),
  },
  meetings: {
    list: () => call('meetings:list'),
    start: (topic, departmentIds) => call('meetings:start', { topic, departmentIds }),
    toTasks: (meetingId, project) => call('meetings:toTasks', { meetingId, project }),
  },
  usage: { summary: () => call('usage:summary') },
  models: { list: () => call('models:list') },
  settings: {
    get: () => call('settings:get'),
    reloadEnv: () => call('settings:reloadEnv'),
    saveValue: (name, value) => call('settings:saveValue', { name, value }),
    set: (patch) => call('settings:set', patch),
  },
  claude: {
    status: () => call('claude:status'),
    login: () => call('claude:login'),
    logout: () => call('claude:logout'),
  },
  local: {
    status: () => call('local:status'),
    start: () => call('local:start'),
    install: () => call('local:install'),
    pull: (model) => call('local:pull', { model }),
    cancelPull: (model) => call('local:cancelPull', { model }),
    remove: (model) => call('local:remove', { model }),
    share: (on) => call('local:share', { on }),
    installEngine: () => call('local:installEngine'),
    logs: () => call('local:logs'),
    vcredist: () => call('local:vcredist'),
  },
  preview: {
    check: (projectName) => call('preview:check', { projectName }),
    ask: (projectName, agentId, question) => call('preview:ask', { projectName, agentId, question }),
  },
  sec: {
    scan: (projectName) => call('sec:scan', { projectName }),
    review: (projectName, ruleReport) => call('sec:review', { projectName, ruleReport }),
  },
  prompt: {
    enhance: (o) => call('prompt:enhance', o),
    editSnippet: (o) => call('prompt:editSnippet', o),
  },
  maker: {
    list: () => call('maker:list'),
    genres: () => call('maker:genres'),
    create: (spec) => call('maker:create', spec),
    plan: (id, image) => call('maker:plan', { id, image }),
    interview: (id, image) => call('maker:interview', { id, image }),
    answer: (id, answers, image) => call('maker:answer', { id, answers, image }),
    updateDesign: (id, design) => call('maker:updateDesign', { id, design }),
    build: (id) => call('maker:build', { id }),
    rebuild: (id, projectName) => call('maker:rebuild', { id, projectName }),
    revise: (id, projectName, request) => call('maker:revise', { id, projectName, request }),
    play: (id, projectName) => call('maker:play', { id, projectName }),
    open: (id, projectName) => call('maker:open', { id, projectName }),
    cancel: (id) => call('maker:cancel', { id }),
    remove: (id) => call('maker:remove', { id }),
    playtest: (id, projectName) => call('maker:playtest', { id, projectName }),
    getConfig: (id, projectName) => call('maker:getConfig', { id, projectName }),
    setConfig: (id, projectName, values) => call('maker:setConfig', { id, projectName, values }),
    resetConfig: (id, projectName) => call('maker:resetConfig', { id, projectName }),
    listFiles: (id, projectName) => call('maker:listFiles', { id, projectName }),
    readFile: (id, projectName, rel) => call('maker:readFile', { id, projectName, rel }),
    writeFile: (id, projectName, rel, text) => call('maker:writeFile', { id, projectName, rel, text }),
    shot: (id, projectName) => call('maker:shot', { id, projectName }),
    askScreen: (id, projectName, question) => call('maker:askScreen', { id, projectName, question }),
  },
  unity: {
    status: () => call('unityCli:status'),
    installCli: () => call('unityCli:installCli'),
    login: () => call('unityCli:login'),
    installEditor: (version) => call('unityCli:installEditor', { version }),
    cancel: () => call('unityCli:cancel'),
  },
  game: {
    list: () => call('game:list'),
    start: (id) => call('game:start', { id }),
    check: (id) => call('game:check', { id }),
    markDone: (id, stepId) => call('game:markDone', { id, stepId }),
    reset: (id) => call('game:reset', { id }),
    action: (id, name) => call('game:action', { id, name }),
    ask: (id, question, screenshot) => call('game:ask', { id, question, screenshot }),
    openGuide: () => call('game:openGuide'),
    openFolder: (id) => call('game:openFolder', { id }),
  },
  voice: {
    status: () => call('voice:status'),
    pull: (id) => call('voice:pull', { id }),
    cancel: (id) => call('voice:cancel', { id }),
    remove: (id) => call('voice:remove', { id }),
    transcribe: (wav) => call('voice:transcribe', { wav }),
  },
  loops: {
    list: () => call('loops:list'),
    create: (spec) => call('loops:create', spec),
    update: (id, patch) => call('loops:update', { id, patch }),
    remove: (id) => call('loops:remove', { id }),
    runNow: (id) => call('loops:runNow', { id }),
  },
  codemap: { info: (projectName) => call('codemap:info', { projectName }) },
  versions: {
    list: (projectName) => call('versions:list', { projectName }),
    changes: (projectName, sha) => call('versions:changes', { projectName, sha }),
    snapshot: (projectName) => call('versions:snapshot', { projectName }),
    restore: (projectName, sha) => call('versions:restore', { projectName, sha }),
  },
  knowledge: {
    list: (query) => call('knowledge:list', { query }),
    add: (text, source, agentName) => call('knowledge:add', { text, source, agentName }),
    addDocument: (name, text) => call('knowledge:addDocument', { name, text }),
    remove: (id) => call('knowledge:remove', { id }),
    reindex: () => call('knowledge:reindex'),
  },
  gpt: {
    engine: () => call('gpt:engine'),
    install: () => call('gpt:install'),
    status: () => call('gpt:status'),
    login: () => call('gpt:login'),
    logout: () => call('gpt:logout'),
  },
  market: {
    categories: () => call('market:categories'),
    search: (q, category, page) => call('market:search', { q, category, page }),
    install: (fullName, hint) => call('market:install', { fullName, hint }),
    list: () => call('market:list'),
    info: (id) => call('market:info', { id }),
    remove: (id) => call('market:remove', { id }),
    start: (id, option, custom) => call('market:start', { id, option, custom }),
    terminal: (id, option, custom) => call('market:terminal', { id, option, custom }),
    requirements: (id) => call('market:requirements', { id }),
    guide: (id) => call('market:guide', { id }),
    releases: (fullName) => call('market:releases', { fullName }),
    downloadRelease: (fullName, asset, hint) => call('market:downloadRelease', { fullName, asset, hint }),
    launch: (id, file) => call('market:launch', { id, file }),
    installTool: (toolId) => call('market:installTool', { toolId }),
    runtimes: () => call('market:runtimes'),
    stop: (id) => call('market:stop', { id }),
    logs: (id) => call('market:logs', { id }),
    toProject: (id) => call('market:toProject', { id }),
    review: (id) => call('market:review', { id }),
    openFolder: (id) => call('market:openFolder', { id }),
    openUrl: (url, title) => call('market:openUrl', { url, title }),
    openExternal: (url) => call('market:openExternal', { url }),
    on: (event, cb) => {
      const channel = 'market:' + event;
      const handler = (e, data) => cb(data);
      ipcRenderer.on(channel, handler);
      return () => ipcRenderer.removeListener(channel, handler);
    },
  },
  diag: {
    run: () => call('diag:run'),
    last: () => call('diag:last'),
    fix: (id) => call('diag:fix', { id }),
    ask: () => call('diag:ask'),
  },
  update: {
    status: () => call('update:status'),
    check: () => call('update:check'),
    download: () => call('update:download'),
    install: () => call('update:install'),
  },
  remote: {
    status: () => call('remote:status'),
    regenerateToken: () => call('remote:regenerateToken'),
  },
});
