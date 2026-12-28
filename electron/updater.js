// 🔄 자동 업데이트: GitHub 릴리스에 새 버전이 올라오면 알려 주고, 받아서 재시작할 때 설치한다
// 저장소가 비공개라면 설정에 넣은 내 GitHub 토큰(읽기 전용)으로 확인한다. 토큰은 내 PC에만 저장된다.
const { app } = require('electron');

const FEED = { provider: 'github', owner: 'bale0820', repo: 'my-ai-company', private: true };
let autoUpdater = null;
let state = { status: 'idle', current: null, latest: null, notes: null, percent: 0, error: null, checkedAt: null };
let broadcast = () => {};

function set(patch) {
  state = { ...state, ...patch };
  broadcast(state);
}

function init({ onStatus }) {
  broadcast = onStatus || broadcast;
  state.current = app.getVersion();
  if (!app.isPackaged) {
    set({ status: 'dev' }); // 개발 모드(npm run dev)에서는 업데이트 확인 안 함
    return;
  }
  autoUpdater = require('electron-updater').autoUpdater;
  autoUpdater.autoDownload = false; // 받을지는 CEO가 결정
  autoUpdater.autoInstallOnAppQuit = true; // 받아 둔 업데이트는 프로그램을 끌 때 설치
  autoUpdater.logger = null;

  autoUpdater.on('checking-for-update', () => set({ status: 'checking', error: null }));
  autoUpdater.on('update-available', (info) => set({ status: 'available', latest: info.version, notes: cleanNotes(info.releaseNotes), checkedAt: Date.now() }));
  autoUpdater.on('update-not-available', (info) => set({ status: 'latest', latest: info.version, checkedAt: Date.now() }));
  autoUpdater.on('download-progress', (p) => set({ status: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (info) => set({ status: 'downloaded', latest: info.version, percent: 100 }));
  autoUpdater.on('error', (err) => set({ status: 'error', error: friendly(err), checkedAt: Date.now() }));

  setTimeout(check, 15000); // 켜고 15초 뒤 첫 확인
  setInterval(check, 6 * 60 * 60 * 1000); // 이후 6시간마다
}

function cleanNotes(notes) {
  const text = Array.isArray(notes) ? notes.map((n) => n.note).join('\n') : String(notes || '');
  return text.replace(/<[^>]+>/g, '').trim().slice(0, 1500) || null;
}

function friendly(err) {
  const msg = String(err?.message || err);
  if (/404|Not Found|authentication|401|GH_TOKEN/i.test(msg)) {
    return process.env.GITHUB_TOKEN
      ? 'GitHub 토큰으로 릴리스를 읽지 못했어요. 토큰에 my-ai-company 저장소의 Contents 읽기 권한이 있는지 확인하세요.'
      : '저장소가 비공개라서 GitHub 토큰이 필요해요. ⚙️ 설정 → API 키 칸의 "GitHub 토큰"에 넣어 주세요.';
  }
  if (/ENOTFOUND|ETIMEDOUT|ECONNRESET|net::/i.test(msg)) return '인터넷 연결을 확인해 주세요.';
  if (/No published versions|Cannot find latest/i.test(msg)) return '아직 올라온 릴리스가 없어요.';
  return msg.split('\n')[0].slice(0, 200);
}

async function check() {
  if (!autoUpdater) return state;
  if (['checking', 'downloading', 'downloaded'].includes(state.status)) return state;
  try {
    autoUpdater.setFeedURL(FEED); // 토큰이 새로 들어왔을 수 있어서 매번 다시 설정
    await autoUpdater.checkForUpdates();
  } catch (err) {
    set({ status: 'error', error: friendly(err), checkedAt: Date.now() });
  }
  return state;
}

async function download() {
  if (!autoUpdater) throw new Error('개발 모드에서는 업데이트할 수 없어요');
  if (state.status !== 'available') throw new Error('받을 업데이트가 없어요');
  set({ status: 'downloading', percent: 0 });
  await autoUpdater.downloadUpdate();
  return state;
}

function install() {
  if (!autoUpdater || state.status !== 'downloaded') throw new Error('먼저 업데이트를 받아 주세요');
  global.__mycoUpdating = true; // ☁️ 끄기 전 확인창 건너뛰기
  setImmediate(() => autoUpdater.quitAndInstall(false, true)); // 설치 후 자동으로 다시 실행
  return true;
}

const status = () => state;

module.exports = { init, check, download, install, status };
