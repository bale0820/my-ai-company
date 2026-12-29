// 🩺 자가 진단: 프로그램이 제대로 돌아가는지 한 번에 점검하고, 고칠 수 있는 건 버튼 하나로 고친다.
// 각 점검은 서로 독립적이라 하나가 실패해도 나머지는 계속한다 (점검마다 시간 제한).
const fs = require('fs');
const os = require('os');
const path = require('path');

let deps = {}; // main.js에서 주입: { companyDir, getSettings, claudeStatus, gptEngine, gptStatus, localStatus, updateStatus, remoteStatus, voiceStatus, runtimesStatus, approvals, failover, resolveProvider, unityStatus, hasGameProjects }
let last = null;

function init(d) { deps = d; }

const GB = 1024 ** 3;
const withTimeout = (p, ms, label) => Promise.race([
  Promise.resolve().then(() => p),
  new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} 확인이 ${ms / 1000}초 안에 끝나지 않았어요`)), ms)),
]);

// 회사 폴더의 주요 JSON 파일 (깨지면 대화·작업 기록이 안 보인다)
const DATA_FILES = ['sessions.json', 'tasks.json', 'meetings.json', 'departments.json', 'usage.json', 'loops.json', 'knowledge.json'];

// 점검 목록: { id, group, label, run: async () => ({ status, detail, fix? }) }
// status: ok | warn | fail | info
const CHECKS = [
  // ── 연결 ──
  { id: 'claude', group: '🔌 AI 연결', label: 'Claude 연결', run: async () => {
    const st = await deps.claudeStatus();
    const hasKey = !!process.env.ANTHROPIC_API_KEY;
    if (st?.loggedIn) return { status: 'ok', detail: `구독 로그인됨${st.email ? ` (${st.email})` : ''}${hasKey ? ' · API 키도 있음' : ''}` };
    if (hasKey) return { status: 'ok', detail: 'API 키로 연결됨 (쓴 만큼 요금)' };
    if (st && st.available === false) return { status: 'fail', detail: 'Claude 실행 파일을 찾지 못했어요. 프로그램을 다시 설치하거나 업데이트해 주세요.', fix: { type: 'open', target: 'settings', label: '⚙️ 설정 열기' } };
    return { status: 'fail', detail: 'Claude 로그인이나 API 키가 없어서 Claude 직원이 흉내(mock)만 내요.', fix: { type: 'open', target: 'settings', label: '⚙️ Claude 로그인' } };
  } },
  { id: 'gpt', group: '🔌 AI 연결', label: 'GPT 연결', run: async () => {
    const eng = await deps.gptEngine();
    const hasKey = !!process.env.OPENAI_API_KEY;
    if (!eng?.installed && !hasKey) return { status: 'warn', detail: 'GPT 엔진이 없어요. GPT 직원과 🔁 한도 자동 전환·🥊 교차 검토를 쓰려면 설치하세요.', fix: { type: 'open', target: 'settings', label: '⚙️ GPT 엔진 설치' } };
    const st = eng?.installed ? await deps.gptStatus() : { loggedIn: false };
    if (st?.loggedIn) return { status: 'ok', detail: 'ChatGPT 구독 로그인됨' };
    if (hasKey) return { status: 'ok', detail: 'OpenAI API 키로 연결됨 (쓴 만큼 요금)' };
    return { status: 'warn', detail: 'GPT 엔진은 있지만 로그인이 안 돼 있어요.', fix: { type: 'open', target: 'settings', label: '⚙️ ChatGPT 로그인' } };
  } },
  { id: 'limits', group: '🔌 AI 연결', label: '🔁 한도 자동 전환', run: async () => {
    const s = deps.getSettings();
    const fo = deps.failover;
    const resting = ['claude', 'openai'].filter((v) => fo.isLimited(v));
    if (resting.length) {
      return { status: 'warn', detail: resting.map((v) => `${fo.VENDOR_LABEL[v]} 한도 휴식 중 (약 ${fo.minutesLeft(v)}분 남음) — 그동안 다른 모델이 대신 처리`).join(', ') + '. 한도가 풀렸으면 바로 다시 쓸 수 있어요.', fix: { type: 'run', id: 'clearLimits', label: '🔄 휴식 해제' } };
    }
    if (s.failover === 'off') return { status: 'info', detail: '꺼져 있어요. 한도가 차면 오류만 보여 줘요.' };
    const both = deps.resolveProvider('claude') !== 'mock' && deps.resolveProvider('openai') !== 'mock';
    if (!both) return { status: 'warn', detail: 'Claude와 GPT가 둘 다 연결돼 있어야 서로 넘겨줄 수 있어요. 지금은 한쪽 한도가 차면 일이 멈춰요.' };
    return { status: 'ok', detail: '준비됨 (Claude ↔ GPT' + (process.env.MYCO_LOCAL_MODEL ? ' → 🏠 사내 AI' : '') + ')' };
  } },

  { id: 'portal', group: '🔌 AI 연결', label: '🤝 고객 포털 서버', run: async () => {
    const st = deps.portalStatus ? deps.portalStatus() : null;
    if (!st || !st.configured) return { status: 'info', detail: '설정 안 함 (고객 요청을 받으려면 🤝 고객팀 → ⚙️ 서버 연결)' };
    try {
      const r = await deps.portalTest();
      return { status: 'ok', detail: `연결됨 (${st.url}) · 고객 ${r.customers}명 · 요청 ${r.requests}건` };
    } catch (err) {
      return { status: 'fail', detail: `${String(err.message).slice(0, 140)} — 서버(미니 PC)가 켜져 있는지, 주소·토큰이 맞는지 확인하세요.` };
    }
  } },

  // ── 사내 AI ──
  { id: 'local', group: '🏠 사내 AI', label: '사내 AI 모델', run: async () => {
    const st = await deps.localStatus();
    const gpu = st?.gpu?.name ? `${st.gpu.name}${st.gpu.vramGb ? ` ${st.gpu.vramGb}GB` : ''}` : '그래픽카드 정보 없음';
    if (st?.engine === 'remote') return st.remote?.running ? { status: 'ok', detail: `다른 PC의 사내 AI에 연결됨 (${st.remote.url})` } : { status: 'fail', detail: `다른 PC의 사내 AI(${st.remote?.url || '주소 없음'})에 연결할 수 없어요. 그 PC가 켜져 있고 공유가 켜졌는지 확인하세요.`, fix: { type: 'open', target: 'settings', label: '⚙️ 사내 AI 설정' } };
    if (st?.ready) return { status: 'ok', detail: `기본 모델 ${st.defaultModel} · ${gpu}${st.hasEmbed ? ' · 의미 검색 모델 있음' : ''}` };
    return { status: 'warn', detail: `받아 둔 모델이 없어요. 쉬운 질문을 무료로 처리하려면 모델을 받으세요 (${gpu}).`, fix: { type: 'open', target: 'settings', label: '⚙️ 모델 받기' } };
  } },

  // ── 컴퓨터 ──
  { id: 'disk', group: '💻 컴퓨터', label: '저장 공간', run: async () => {
    const st = fs.statfsSync(deps.companyDir);
    const free = (st.bavail * st.bsize) / GB;
    const txt = `남은 공간 ${free.toFixed(1)}GB`;
    if (free < 2) return { status: 'fail', detail: txt + ' — 너무 적어요. 모델·빌드 파일이 저장되지 않을 수 있어요.' };
    if (free < 10) return { status: 'warn', detail: txt + ' — 사내 AI 모델(5GB 안팎)이나 Unity를 받기엔 부족할 수 있어요.' };
    return { status: 'ok', detail: txt };
  } },
  { id: 'cloudbackup', group: '💻 컴퓨터', label: '클라우드 백업 폴더', run: async () => {
    // 회사 폴더(🗄️ 사내 데이터 포함)가 OneDrive 등 자동 백업 폴더 안에 있으면 비밀 데이터가 클라우드로 올라간다
    const dir = path.resolve(deps.companyDir);
    const roots = [process.env.OneDrive, process.env.OneDriveConsumer, process.env.OneDriveCommercial].filter(Boolean).map((p) => path.resolve(p));
    const inRoot = roots.find((r) => dir.toLowerCase().startsWith(r.toLowerCase() + path.sep) || dir.toLowerCase() === r.toLowerCase());
    const name = inRoot ? 'OneDrive' : /[\\/](OneDrive[^\\/]*|Dropbox|Google Drive|iCloudDrive|내 드라이브)[\\/]/i.exec(dir)?.[1];
    if (name) return { status: 'warn', detail: `회사 폴더가 ${name} 안에 있어요 (${dir}). 🗄️ 사내 데이터·학습 데이터·대화 기록까지 클라우드에 자동으로 올라가요. 비밀 데이터를 쓴다면: OneDrive 설정 → 동기화 및 백업 → 백업 관리에서 「문서」 백업을 끄거나, 회사 폴더를 백업되지 않는 곳으로 옮기세요.` };
    return { status: 'ok', detail: '회사 폴더가 자동 백업 폴더 밖에 있어요' };
  } },
  { id: 'memory', group: '💻 컴퓨터', label: '메모리', run: async () => {
    const total = os.totalmem() / GB;
    const free = os.freemem() / GB;
    const txt = `전체 ${total.toFixed(0)}GB · 여유 ${free.toFixed(1)}GB`;
    if (free < 1) return { status: 'warn', detail: txt + ' — 여유가 적어서 사내 AI나 빌드가 느려질 수 있어요. 안 쓰는 프로그램을 닫아 보세요.' };
    return { status: 'ok', detail: txt };
  } },
  { id: 'write', group: '💻 컴퓨터', label: '프로젝트 폴더 쓰기', run: async () => {
    const dir = path.join(deps.companyDir, 'projects');
    if (!fs.existsSync(dir)) return { status: 'fail', detail: '프로젝트 폴더가 없어요.', fix: { type: 'run', id: 'mkdirs', label: '📁 다시 만들기' } };
    const f = path.join(dir, `.myco-write-test-${process.pid}`);
    fs.writeFileSync(f, 'ok');
    fs.unlinkSync(f);
    return { status: 'ok', detail: dir };
  } },
  { id: 'runtimes', group: '💻 컴퓨터', label: '내장 Node·Python', run: async () => {
    const st = deps.runtimesStatus();
    const miss = [!st?.node?.npm && 'npm', !st?.python?.bundled && 'Python'].filter(Boolean);
    if (!miss.length) return { status: 'ok', detail: '앱 마켓 실행·보안 점검(npm audit)에 쓸 도구가 준비됨' };
    return { status: 'warn', detail: `${miss.join(', ')}이(가) 안 보여요. 앱 마켓의 일부 프로그램 실행이나 보안 점검이 안 될 수 있어요. 최신 버전으로 업데이트해 보세요.` };
  } },

  // ── 데이터 ──
  { id: 'data', group: '🗂️ 회사 데이터', label: '기록 파일', run: async () => {
    const broken = [];
    let count = 0;
    for (const name of DATA_FILES) {
      const f = path.join(deps.companyDir, name);
      if (!fs.existsSync(f)) continue;
      count++;
      try { JSON.parse(fs.readFileSync(f, 'utf8') || 'null'); } catch { broken.push(name); }
    }
    const histDir = path.join(deps.companyDir, 'history');
    if (fs.existsSync(histDir)) {
      for (const name of fs.readdirSync(histDir).filter((n) => n.endsWith('.json'))) {
        count++;
        try { JSON.parse(fs.readFileSync(path.join(histDir, name), 'utf8') || 'null'); } catch { broken.push('history/' + name); }
      }
    }
    if (broken.length) return { status: 'fail', detail: `깨진 파일 ${broken.length}개: ${broken.slice(0, 4).join(', ')}${broken.length > 4 ? ' …' : ''} (정전이나 강제 종료로 생길 수 있어요)`, fix: { type: 'run', id: 'quarantine', label: '🧹 깨진 파일 치우기', confirm: '깨진 파일 이름 뒤에 .broken을 붙여 옆으로 치우고, 새로 시작해요. 원본은 지우지 않아요. 진행할까요?' }, files: broken };
    return { status: 'ok', detail: `파일 ${count}개 정상` };
  } },
  { id: 'approvals', group: '🗂️ 회사 데이터', label: '결재 대기', run: async () => {
    const n = deps.approvals();
    return n ? { status: 'warn', detail: `결재 ${n}건이 기다리고 있어요. 결재하기 전까지 그 작업은 멈춰 있어요.` } : { status: 'ok', detail: '없음' };
  } },

  // ── 기능 ──
  { id: 'update', group: '🧩 기능', label: '업데이트', run: async () => {
    const st = deps.updateStatus();
    if (st.status === 'available') return { status: 'warn', detail: `새 버전 v${st.latest}이 있어요.`, fix: { type: 'run', id: 'update', label: '🔄 받기' } };
    if (st.status === 'downloaded') return { status: 'warn', detail: `v${st.latest}을 받아 뒀어요. 재시작하면 설치돼요.` };
    if (st.status === 'error') return { status: 'warn', detail: '업데이트 확인 실패: ' + String(st.error || '').slice(0, 100) };
    if (st.status === 'dev') return { status: 'info', detail: '개발 모드라 확인 안 함' };
    return { status: 'ok', detail: st.status === 'latest' ? '최신 버전' : '확인 중' };
  } },
  { id: 'remote', group: '🧩 기능', label: '📱 폰 리모컨', run: async () => {
    const s = deps.getSettings();
    if (!s.remoteEnabled) return { status: 'info', detail: '꺼져 있어요' };
    const st = await deps.remoteStatus();
    if (st.running) return { status: 'ok', detail: `켜짐 (포트 ${st.port}${st.clients ? ` · 폰 ${st.clients}대 연결` : ''})` };
    return { status: 'fail', detail: `켜 두었는데 서버가 안 돌아요${st.error ? `: ${st.error}` : ''}. 다른 프로그램이 같은 포트를 쓰고 있으면 포트를 바꿔 보세요.`, fix: { type: 'open', target: 'settings', label: '⚙️ 리모컨 설정' } };
  } },
  { id: 'voice', group: '🧩 기능', label: '🎙️ 음성 비서', run: async () => {
    const st = deps.voiceStatus();
    if (st.engine && st.installed?.length) return { status: 'ok', detail: `받아쓰기 준비됨 (${st.installed.join(', ')})` };
    return { status: 'info', detail: '받아쓰기 모델이 없어요. 마이크로 말하려면 ⚙️ 설정 → 🎙️ 음성 비서에서 받으세요.' };
  } },
  { id: 'unity', group: '🧩 기능', label: '🎮 Unity', run: async () => {
    if (!deps.hasGameProjects()) return { status: 'info', detail: '게임 프로젝트가 없어서 건너뜀' };
    const st = await deps.unityStatus();
    if (st?.editors?.length || st?.editor) return { status: 'ok', detail: 'Unity 에디터 찾음' };
    return { status: 'warn', detail: '게임 프로젝트는 있는데 Unity 에디터를 못 찾았어요.', fix: { type: 'open', target: 'game', label: '🎮 게임 탭에서 설치' } };
  } },
];

async function run() {
  const started = Date.now();
  const results = await Promise.all(CHECKS.map(async (c) => {
    try {
      const r = await withTimeout(c.run(), 25000, c.label);
      return { id: c.id, group: c.group, label: c.label, ...r };
    } catch (err) {
      return { id: c.id, group: c.group, label: c.label, status: 'warn', detail: '확인하지 못했어요: ' + String(err.message || err).slice(0, 120) };
    }
  }));
  const count = (s) => results.filter((r) => r.status === s).length;
  last = { at: Date.now(), ms: Date.now() - started, results, summary: { ok: count('ok'), warn: count('warn'), fail: count('fail'), info: count('info') } };
  return last;
}

// 진단 결과를 글로 (비서실장에게 물어볼 때·복사용). 개인 정보(이메일)는 뺀다.
function reportText(rep = last) {
  if (!rep) return '';
  const icon = { ok: '✅', warn: '⚠️', fail: '❌', info: 'ℹ️' };
  const lines = [`🩺 자가 진단 (${new Date(rep.at).toLocaleString('ko-KR')}) — 정상 ${rep.summary.ok}, 주의 ${rep.summary.warn}, 문제 ${rep.summary.fail}`];
  let g = '';
  for (const r of rep.results) {
    if (r.group !== g) { g = r.group; lines.push(`\n${g}`); }
    lines.push(`${icon[r.status]} ${r.label}: ${String(r.detail).replace(/\s*\([^)]*@[^)]*\)/g, '')}`);
  }
  return lines.join('\n');
}

// 고치기 버튼
async function fix(id) {
  if (id === 'clearLimits') { deps.failover.clearLimits(); return '🔄 한도 휴식을 해제했어요. 다음 요청부터 원래 모델을 다시 써요.'; }
  if (id === 'mkdirs') { fs.mkdirSync(path.join(deps.companyDir, 'projects'), { recursive: true }); return '📁 프로젝트 폴더를 다시 만들었어요.'; }
  if (id === 'update') { await deps.downloadUpdate(); return '🔄 업데이트를 받기 시작했어요.'; }
  if (id === 'quarantine') {
    const item = last?.results.find((r) => r.id === 'data');
    const files = item?.files || [];
    const moved = [];
    for (const rel of files) {
      const f = path.join(deps.companyDir, rel);
      if (!f.startsWith(deps.companyDir + path.sep) || !fs.existsSync(f)) continue;
      // 다시 한 번 확인: 지금도 깨져 있을 때만 치운다
      try { JSON.parse(fs.readFileSync(f, 'utf8') || 'null'); continue; } catch {}
      let dest = f + '.broken';
      for (let i = 2; fs.existsSync(dest); i++) dest = `${f}.broken${i}`;
      fs.renameSync(f, dest);
      moved.push(rel);
    }
    return moved.length ? `🧹 ${moved.length}개를 .broken으로 치웠어요 (${moved.join(', ')}). 프로그램을 다시 시작하면 깨끗한 파일로 시작해요.` : '치울 파일이 없어요 (이미 정상이에요).';
  }
  throw new Error('모르는 고치기 동작이에요');
}

module.exports = { init, run, fix, reportText, last: () => last, CHECKS, DATA_FILES };
