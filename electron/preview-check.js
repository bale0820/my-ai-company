// 👀 미리보기 눈: 실행 중인 프로젝트를 보이지 않는 브라우저 창에서 열어
// 콘솔 오류, 실패한 요청(404·500 등), 로딩 시간, 스크린샷을 모은다.
// - 직원(Claude)이 작업 중에 look_at_preview 도구로 직접 부를 수 있고, ▶ 미리보기 탭의 [👀 화면 점검]으로도 쓴다.
// - 내 PC(localhost)에서 실행 중인 주소만 연다. 별도 세션(partition)이라 다른 창과 섞이지 않는다.
const { BrowserWindow, session } = require('electron');

const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/;
let busy = Promise.resolve();

function inspect(url, { width = 1280, height = 800, settleMs = 1500, timeoutMs = 20000 } = {}) {
  if (!LOCAL.test(String(url))) return Promise.reject(new Error('내 PC에서 실행 중인 주소(localhost)만 점검할 수 있어요'));
  // 한 번에 하나씩 (webRequest 리스너가 세션 단위라서)
  const run = busy.then(() => doInspect(url, { width, height, settleMs, timeoutMs }));
  busy = run.catch(() => {});
  return run;
}

async function doInspect(url, { width, height, settleMs, timeoutMs }) {
  const ses = session.fromPartition('preview-check'); // 저장 안 되는 임시 세션
  const win = new BrowserWindow({ show: false, width, height, webPreferences: { partition: 'preview-check', sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' })); // 새 창 금지
  wc.on('will-navigate', (e, u) => { if (!LOCAL.test(u)) e.preventDefault(); }); // 바깥 사이트로 이동 금지
  const consoleMsgs = [];
  const failed = [];
  const levelName = (l) => (typeof l === 'string' ? l : ['debug', 'info', 'warning', 'error'][l] || 'info');
  wc.on('console-message', (e, level, message, line, sourceId) => {
    const lv = levelName(e?.level ?? level);
    const text = String(e?.message ?? message ?? '');
    if (/Electron Security Warning/.test(text)) return; // 개발 모드에서만 나오는 Electron 안내는 빼기
    if (lv === 'error' || lv === 'warning') consoleMsgs.push({ level: lv, text: text.slice(0, 500), source: String(e?.sourceId ?? sourceId ?? '').replace(/^https?:\/\/[^/]+/, ''), line: e?.lineNumber ?? line });
  });
  wc.on('render-process-gone', (_e, d) => consoleMsgs.push({ level: 'error', text: `페이지가 멈췄어요 (${d.reason})` }));
  const filter = { urls: ['<all_urls>'] };
  ses.webRequest.onCompleted(filter, (d) => {
    if (d.webContentsId === wc.id && d.statusCode >= 400) failed.push({ url: d.url.replace(/^https?:\/\/[^/]+/, '') || d.url, status: d.statusCode });
  });
  ses.webRequest.onErrorOccurred(filter, (d) => {
    if (d.webContentsId === wc.id && !/ERR_ABORTED/.test(d.error)) failed.push({ url: d.url.replace(/^https?:\/\/[^/]+/, '') || d.url, error: d.error });
  });
  const t0 = Date.now();
  let loadMs = null;
  let loadError = null;
  try {
    const loaded = new Promise((resolve) => {
      wc.once('did-finish-load', () => { loadMs = Date.now() - t0; resolve(); });
      wc.once('did-fail-load', (_e, code, desc) => { loadError = `${desc} (${code})`; resolve(); });
    });
    wc.loadURL(url).catch(() => {}); // 실패는 did-fail-load로 잡는다
    await Promise.race([loaded, new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
    if (loadMs == null && !loadError) loadError = `${Math.round(timeoutMs / 1000)}초 안에 열리지 않았어요`;
    await new Promise((r) => setTimeout(r, settleMs)); // 스크립트가 돌 시간
    const title = wc.getTitle();
    const bodyText = await wc.executeJavaScript('(document.body && document.body.innerText || "").slice(0, 400)', true).catch(() => '');
    let shot = null;
    try {
      const img = await wc.capturePage();
      const small = img.getSize().width > 1024 ? img.resize({ width: 1024 }) : img;
      shot = { mediaType: 'image/jpeg', base64: small.toJPEG(70).toString('base64') };
    } catch {}
    return {
      url, title, loadMs, loadError, blank: !String(bodyText).trim(), bodyText: String(bodyText).trim().slice(0, 300),
      console: consoleMsgs.slice(0, 40), failed: failed.slice(0, 30), screenshot: shot, at: Date.now(),
    };
  } finally {
    ses.webRequest.onCompleted(null);
    ses.webRequest.onErrorOccurred(null);
    if (!win.isDestroyed()) win.destroy();
  }
}

// 사람·AI가 읽을 짧은 보고서
function reportText(r) {
  const lines = [`👀 화면 점검: ${r.url}`];
  lines.push(r.loadError ? `❌ 열기 실패: ${r.loadError}` : `⏱️ 로딩 ${r.loadMs}ms · 제목 "${r.title || '-'}"${r.blank ? ' · ⚠️ 화면에 글자가 하나도 없음 (빈 화면?)' : ''}`);
  const errs = r.console.filter((c) => c.level === 'error');
  const warns = r.console.filter((c) => c.level === 'warning');
  lines.push(`콘솔 오류 ${errs.length}개, 경고 ${warns.length}개, 실패한 요청 ${r.failed.length}개`);
  for (const c of errs.slice(0, 12)) lines.push(`- [오류] ${c.text}${c.source ? ` (${c.source}:${c.line})` : ''}`);
  for (const c of warns.slice(0, 5)) lines.push(`- [경고] ${c.text}`);
  for (const f of r.failed.slice(0, 10)) lines.push(`- [요청 실패] ${f.url} → ${f.status || f.error}`);
  if (r.bodyText) lines.push(`화면 글자 일부: ${r.bodyText.replace(/\s+/g, ' ').slice(0, 200)}`);
  return lines.join('\n');
}

module.exports = { inspect, reportText };
