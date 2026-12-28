// 🛡️ 출시 전 보안 점검: AI가 쓴 코드에서 자주 생기는 구멍을 찾는다.
// 1단계(무료·몇 초): 규칙으로 훑기 — 코드에 박힌 키·비밀번호, 위험한 함수, SQL 이어붙이기, 모두 허용 CORS 등
// 2단계(무료·인터넷): npm audit — 쓰는 패키지의 알려진 취약점
// 3단계(선택·토큰 사용): 직원이 코드를 읽고 정밀 점검 (company.js의 reviewProjectSecurity)
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'coverage', '__pycache__', '.venv', 'venv', 'Library', 'Temp', 'Logs', 'Builds', '.myco-releases', 'vendor']);
const TEXT = /\.(js|jsx|mjs|cjs|ts|tsx|vue|svelte|py|rb|php|go|java|kt|cs|html?|json|ya?ml|toml|ini|cfg|conf|env|sh|ps1|sql|md|txt)$|^\.env/i;
const MAX = 1024 * 1024;

// 찾은 값은 화면에 그대로 보여 주지 않는다 (앞 4글자 + ****)
const mask = (s) => String(s).slice(0, 4) + '****' + (String(s).length > 12 ? String(s).slice(-2) : '');

const SECRET_RULES = [
  { id: 'anthropic-key', re: /sk-ant-[A-Za-z0-9_-]{20,}/g, title: 'Anthropic API 키가 코드에 들어 있음' },
  { id: 'openai-key', re: /sk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{32,}/g, title: 'OpenAI API 키가 코드에 들어 있음' },
  { id: 'aws-key', re: /AKIA[0-9A-Z]{16}/g, title: 'AWS 액세스 키가 코드에 들어 있음' },
  { id: 'github-token', re: /(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g, title: 'GitHub 토큰이 코드에 들어 있음' },
  { id: 'google-key', re: /AIza[0-9A-Za-z_-]{35}/g, title: 'Google API 키가 코드에 들어 있음' },
  { id: 'slack-token', re: /xox[baprs]-[A-Za-z0-9-]{10,}/g, title: 'Slack 토큰이 코드에 들어 있음' },
  { id: 'private-key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g, title: '개인 키(Private Key)가 파일에 들어 있음' },
];
const FIX_SECRET = '키를 코드에서 지우고 환경변수(.env)로 옮긴 뒤 .gitignore에 .env를 추가하세요. 이미 GitHub에 올렸다면 그 키는 폐기하고 새로 발급하세요.';

const CODE_RULES = [
  { id: 'hardcoded-password', sev: 'medium', re: /\b(password|passwd|pwd|secret|api[_-]?key|token)\s*[:=]\s*['"][^'"\s]{6,}['"]/i, title: '비밀번호·키 같은 값이 코드에 직접 적혀 있음', fix: '환경변수(process.env.XXX / os.environ)로 읽게 바꾸세요.', skipFile: /(test|spec|example|sample|mock)/i },
  { id: 'eval', sev: 'high', re: /\beval\s*\(|new Function\s*\(/, title: 'eval / new Function 사용 (외부 입력이 들어가면 아무 코드나 실행됨)', fix: 'JSON.parse나 명시적인 분기로 바꾸세요.', lang: /\.(m?[jt]sx?|cjs|vue|html?)$/ },
  { id: 'shell-inject', sev: 'high', re: /\bexec(?:Sync)?\s*\(\s*(?:`[^`]*\$\{|[^)]*\+\s*\w)/, title: '명령 실행에 변수를 이어붙임 (명령어 주입 위험)', fix: 'execFile(명령, [인자배열])처럼 인자를 따로 넘기세요.', lang: /\.(m?[jt]sx?|cjs)$/ },
  { id: 'py-shell', sev: 'high', re: /subprocess\.\w+\([^)]*shell\s*=\s*True|os\.system\(/, title: 'shell=True / os.system 사용 (명령어 주입 위험)', fix: 'subprocess.run([명령, 인자...])로 바꾸세요.', lang: /\.py$/ },
  { id: 'sql-concat', sev: 'high', re: /(?:['"`]\s*(?:SELECT\b[^'"`]*\bFROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b[^'"`]*['"`]\s*\+\s*\w)|(?:`[^`]*\b(?:SELECT\b[^`]*\bFROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b[^`]*\$\{)|(?:f['"][^'"]*\b(?:SELECT\b[^'"]*\bFROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b[^'"]*\{)/i, title: 'SQL 문에 값을 이어붙임 (SQL 인젝션 위험)', fix: '플레이스홀더(?, $1)와 매개변수 바인딩을 쓰세요.' },
  { id: 'inner-html', sev: 'medium', re: /\.innerHTML\s*=\s*(?!\s*['"`][^'"`$]*['"`]\s*;?$)|dangerouslySetInnerHTML/, title: 'innerHTML에 값을 그대로 넣음 (XSS 위험)', fix: 'textContent를 쓰거나, 꼭 필요하면 DOMPurify로 정리하세요.', lang: /\.(m?[jt]sx?|vue|html?)$/ },
  { id: 'cors-all', sev: 'medium', re: /cors\(\s*\)|origin\s*:\s*['"]\*['"]|Access-Control-Allow-Origin['"]?\s*[,:]\s*['"]\*['"]/, title: 'CORS를 모든 사이트에 허용', fix: '허용할 도메인만 origin에 적으세요.' },
  { id: 'jwt-secret', sev: 'high', re: /jwt\.sign\([^,]+,\s*['"][^'"]+['"]/, title: 'JWT 비밀키가 코드에 직접 적혀 있음', fix: 'process.env.JWT_SECRET처럼 환경변수로 옮기세요.' },
  { id: 'weak-hash', sev: 'medium', re: /createHash\(\s*['"](?:md5|sha1)['"]\)|hashlib\.(?:md5|sha1)\(/, title: 'MD5/SHA1 사용 (비밀번호 저장용이면 위험)', fix: '비밀번호는 bcrypt/argon2를 쓰세요.' },
  { id: 'insecure-random', sev: 'low', re: /Math\.random\(\)[^;\n]*(token|secret|password|session|key)/i, title: 'Math.random으로 토큰·비밀값 생성', fix: 'crypto.randomBytes / crypto.randomUUID를 쓰세요.' },
  { id: 'debug-on', sev: 'medium', re: /^\s*DEBUG\s*=\s*True|app\.run\([^)]*debug\s*=\s*True/m, title: '디버그 모드가 켜져 있음 (오류 화면에 내부 정보 노출)', fix: '배포할 때는 환경변수로 끄세요.', lang: /\.py$/ },
  { id: 'pickle', sev: 'high', re: /pickle\.loads?\(|yaml\.load\((?![^)]*Loader)/, title: '신뢰할 수 없는 데이터를 pickle/yaml.load로 읽음 (코드 실행 위험)', fix: 'json 또는 yaml.safe_load를 쓰세요.', lang: /\.py$/ },
  { id: 'tls-off', sev: 'high', re: /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0|verify\s*=\s*False/, title: 'HTTPS 인증서 검사를 끔 (중간자 공격 위험)', fix: '검사를 켜고, 사설 인증서면 CA를 지정하세요.' },
];

function walk(dir, rel = '', out = []) {
  let ents = [];
  try { ents = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (out.length > 3000) break;
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(dir, p, out); }
    else if (e.isFile() && TEXT.test(e.name) && !/(package-lock|yarn\.lock|pnpm-lock)/.test(e.name)) out.push(p);
  }
  return out;
}

function gitignored(dir, name) {
  try { return fs.readFileSync(path.join(dir, '.gitignore'), 'utf8').split(/\r?\n/).some((l) => l.trim() === name || l.trim() === name + '*' || l.trim() === '*' + name || l.trim() === '.env*'); } catch { return false; }
}

function scanRules(dir) {
  const findings = [];
  const add = (f) => { if (findings.length < 200) findings.push(f); };
  for (const rel of walk(dir)) {
    let text;
    try {
      if (fs.statSync(path.join(dir, rel)).size > MAX) continue;
      text = fs.readFileSync(path.join(dir, rel), 'utf8');
    } catch { continue; }
    const base = path.basename(rel);
    if (/^\.env(\..+)?$/.test(base) && !/example|sample|template/.test(base) && !gitignored(dir, base) && !gitignored(dir, '.env')) {
      add({ sev: 'high', id: 'env-not-ignored', file: rel, line: 0, title: '.env 파일이 .gitignore에 없음 (GitHub에 비밀값이 올라갈 수 있음)', fix: '.gitignore에 .env를 추가하세요.' });
    }
    const lines = text.split(/\r?\n/);
    lines.forEach((ln, i) => {
      if (ln.length > 2000) return; // 압축된 번들 줄은 건너뜀
      for (const r of SECRET_RULES) {
        for (const m of ln.matchAll(r.re)) add({ sev: 'high', id: r.id, file: rel, line: i + 1, title: r.title, evidence: mask(m[0]), fix: FIX_SECRET });
      }
      for (const r of CODE_RULES) {
        if (r.lang && !r.lang.test(rel)) continue;
        if (r.skipFile && r.skipFile.test(rel)) continue;
        if (/^\s*(\/\/|#|\*|<!--)/.test(ln) || /\bre:\s*\//.test(ln)) continue; // 주석·규칙 정의 줄은 넘김
        if (r.re.test(ln)) {
          const ev = r.id === 'hardcoded-password' ? ln.trim().replace(/(['"])([^'"]{2})[^'"]*(['"])/, '$1$2****$3') : ln.trim();
          add({ sev: r.sev, id: r.id, file: rel, line: i + 1, title: r.title, evidence: ev.slice(0, 160), fix: r.fix });
        }
      }
    });
  }
  return findings;
}

// 2단계: npm audit (package-lock.json이 있을 때만, 인터넷 필요)
function npmAudit(dir, npm) {
  return new Promise((resolve) => {
    if (!npm || !fs.existsSync(path.join(dir, 'package.json')) || !fs.existsSync(path.join(dir, 'package-lock.json'))) return resolve(null);
    execFile(npm.cmd, [...npm.args, 'audit', '--json', '--omit=dev'], { cwd: dir, env: npm.env, timeout: 90000, maxBuffer: 20 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      try {
        const j = JSON.parse(stdout);
        const v = j.metadata?.vulnerabilities || {};
        const top = Object.values(j.vulnerabilities || {}).filter((x) => ['high', 'critical'].includes(x.severity)).slice(0, 10).map((x) => ({ name: x.name, severity: x.severity, fix: x.fixAvailable ? 'npm audit fix로 고칠 수 있음' : '수동 업데이트 필요' }));
        resolve({ counts: v, top });
      } catch {
        resolve({ error: '패키지 취약점 확인 실패 (인터넷 연결 확인)' });
      }
    });
  });
}

async function scan(dir, { npm } = {}) {
  const t0 = Date.now();
  const findings = scanRules(dir);
  const audit = await npmAudit(dir, npm);
  if (audit?.counts) {
    const c = audit.counts;
    if ((c.critical || 0) + (c.high || 0) > 0) findings.unshift({ sev: 'high', id: 'npm-audit', file: 'package.json', line: 0, title: `패키지 취약점: 심각 ${c.critical || 0} · 높음 ${c.high || 0} · 보통 ${c.moderate || 0}`, evidence: audit.top.map((t) => `${t.name}(${t.severity})`).join(', '), fix: 'npm audit fix를 실행하거나 해당 패키지를 최신 버전으로 올리세요.' });
  }
  const count = (s) => findings.filter((f) => f.sev === s).length;
  const summary = { high: count('high'), medium: count('medium'), low: count('low') };
  const verdict = summary.high ? '위험' : summary.medium ? '주의' : '안전';
  return { verdict, summary, findings, audit, ms: Date.now() - t0, at: Date.now() };
}

function reportText(r) {
  const lines = [`🛡️ 보안 점검 결과: ${r.verdict} (위험 ${r.summary.high} · 주의 ${r.summary.medium} · 참고 ${r.summary.low})`];
  for (const f of r.findings.slice(0, 40)) lines.push(`- [${{ high: '위험', medium: '주의', low: '참고' }[f.sev]}] ${f.file}${f.line ? ':' + f.line : ''} — ${f.title}${f.evidence ? ` (${f.evidence})` : ''} → ${f.fix}`);
  return lines.join('\n');
}

module.exports = { scan, scanRules, reportText, SECRET_RULES, _mask: mask };
