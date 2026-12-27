// 🔁 한도 자동 전환: Claude(또는 GPT) 구독 한도가 차거나 요청이 막히면
// 다른 회사 모델(→ 대화라면 🏠 사내 AI까지)로 넘겨서 일이 멈추지 않게 한다.
// 한 번 한도에 걸린 회사는 잠시(기본 30분) 건너뛰고 바로 대체 모델을 쓴다.

const LIMIT_RE = /rate.?limit|usage.?limit|limit (reached|exceeded)|reached your|quota|insufficient_quota|credit balance|too many requests|overloaded|\b429\b|\b529\b|한도|사용량.*초과/i;

function isLimitError(err) {
  const msg = typeof err === 'string' ? err : `${err?.message || ''} ${err?.status || ''} ${err?.code || ''}`;
  return LIMIT_RE.test(msg);
}

function vendorOf(provider) {
  const p = String(provider || '');
  if (p.startsWith('openai') || p === 'codex') return 'openai';
  if (p.startsWith('claude')) return 'claude';
  if (p === 'local') return 'local';
  return p;
}

// 같은 급의 다른 회사 모델
const COUNTERPART = {
  'claude-haiku-5-5': 'gpt-6.1-terra',
  'claude-sonnet-5-5': 'gpt-6.2-sol',
  'claude-opus-5-5': 'gpt-6.3-astra',
  'gpt-6-luna': 'claude-haiku-5-5',
  'gpt-6.1-terra': 'claude-haiku-5-5',
  'gpt-6.2-sol': 'claude-sonnet-5-5',
  'gpt-6.3-astra': 'claude-opus-5-5',
};
function counterpart(model, vendor) {
  if (COUNTERPART[model]) return COUNTERPART[model];
  return vendor === 'openai' ? 'claude-sonnet-5-5' : 'gpt-6.2-sol';
}

// 한도에 걸린 회사 기록 (프로그램이 켜져 있는 동안만)
const limited = new Map(); // vendor -> until(ms)
let cooldownMs = 30 * 60 * 1000;
function markLimited(vendor, now = Date.now()) {
  limited.set(vendor, now + cooldownMs);
}
function isLimited(vendor, now = Date.now()) {
  const until = limited.get(vendor);
  if (!until) return false;
  if (until <= now) { limited.delete(vendor); return false; }
  return true;
}
function minutesLeft(vendor, now = Date.now()) {
  const until = limited.get(vendor);
  return until ? Math.max(1, Math.ceil((until - now) / 60000)) : 0;
}
function clearLimits() { limited.clear(); }
function setCooldown(ms) { cooldownMs = ms; }

/**
 * 대체 모델 목록
 * @param agent { provider, model }
 * @param opts.forWork  프로젝트 파일 작업이면 사내 AI는 제외 (파일 작업 불가)
 * @param opts.mode     'auto' | 'other' | 'local' | 'off'
 * @param opts.isConnected (provider) => boolean  연결된 회사만
 * @param opts.hasLocal  사내 AI 모델이 준비됐는지
 */
function fallbacks(agent, { forWork = false, mode = 'auto', isConnected = () => true, hasLocal = false } = {}) {
  if (mode === 'off') return [];
  const vendor = vendorOf(agent.provider);
  if (vendor === 'local') return [];
  const out = [];
  const otherProvider = vendor === 'claude' ? 'openai' : 'claude';
  if ((mode === 'auto' || mode === 'other') && isConnected(otherProvider) && !isLimited(otherProvider)) {
    out.push({ provider: otherProvider, model: counterpart(agent.model, vendor) });
  }
  if (!forWork && (mode === 'auto' || mode === 'local') && hasLocal) {
    out.push({ provider: 'local', model: 'local:auto' });
  }
  return out;
}

const VENDOR_LABEL = { claude: 'Claude', openai: 'GPT', local: '사내 AI' };

module.exports = {
  isLimitError, vendorOf, counterpart, fallbacks,
  markLimited, isLimited, minutesLeft, clearLimits, setCooldown, VENDOR_LABEL,
};
