// 모델별 가격표 (USD / 100만 토큰). 가격이 바뀌면 여기만 고치면 된다.
// 출처: Claude 가격 문서 (2026-12 기준). cacheWrite는 5분 캐시 기준 (입력가 × 1.25)
const PRICES = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 }, // 10만 토큰 이하 프롬프트 기준
  // OpenAI (2026-12 가격표, 27.2만 토큰 이하 Standard 기준. cacheWrite는 30분 캐시)
  'gpt-6.3-astra': { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
  'gpt-6.2-sol': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'gpt-6.1-terra': { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
  'gpt-6-luna': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};

// 화면에서 고를 수 있는 모델
const MODEL_OPTIONS = [
  { id: 'claude-haiku-5-5', provider: 'claude', label: 'Claude Haiku 5.5', tier: '$', desc: '가장 저렴 · 설명, 문서, 상담' },
  { id: 'claude-sonnet-5-5', provider: 'claude', label: 'Claude Sonnet 5.5', tier: '$$', desc: '균형 · 기획, 코드' },
  { id: 'claude-opus-5-5', provider: 'claude', label: 'Claude Opus 5.5', tier: '$$$', desc: '최고 성능 · 어려운 설계' },
  { id: 'gpt-6-luna', provider: 'openai', label: 'GPT-6 Luna', tier: '$', desc: '가장 저렴 · 간단한 질문' },
  { id: 'gpt-6.1-terra', provider: 'openai', label: 'GPT-6.1 Terra', tier: '$', desc: '저렴 · 일상 업무' },
  { id: 'gpt-6.2-sol', provider: 'openai', label: 'GPT-6.2 Sol', tier: '$$', desc: '균형 · 코드, 리뷰' },
  { id: 'gpt-6.3-astra', provider: 'openai', label: 'GPT-6.3 Astra', tier: '$$$$', desc: 'OpenAI 최고 성능 · 어려운 작업' },
  // 🏠 사내 AI: 내 PC의 Ollama가 돌리는 모델 (토큰 비용 0원). local:auto = 설정의 기본 모델
  { id: 'local:auto', provider: 'local', label: '🏠 사내 AI (기본 모델)', tier: '무료', desc: '내 PC에서 실행 · 대화·요약·설명' },
];

// 내 PC에 받아 둔 Ollama 모델 목록 (사내 AI 모듈이 채운다)
let localModels = [];
function setLocalModels(names) {
  localModels = [...new Set(names)].filter(Boolean);
}
function allModels() {
  return [
    ...MODEL_OPTIONS,
    ...localModels.map((n) => ({ id: 'local:' + n, provider: 'local', label: '🏠 ' + n, tier: '무료', desc: '내 PC에서 실행 (Ollama)' })),
  ];
}
// local: 로 시작하는 모델은 목록에 없어도 허용 (다른 PC의 Ollama를 쓰거나, 아직 받기 전일 수 있다)
function isKnownModel(id) {
  return MODEL_OPTIONS.some((m) => m.id === id) || /^local:[\w.:\-/]+$/.test(String(id || ''));
}

// 모델 이름으로 어느 회사 모델인지 판단
function providerOf(model) {
  const m = String(model || '');
  if (m.startsWith('local:')) return 'local';
  return m.startsWith('gpt') ? 'openai' : 'claude';
}

/**
 * 사용량으로 비용 계산
 * @param usage { input, output, cacheRead, cacheWrite } (input = 캐시 안 된 입력)
 * @returns { costUsd, savedUsd } savedUsd = 캐시 덕분에 아낀 금액
 */
function estimateCost(model, usage = {}) {
  const p = PRICES[model];
  if (!p) return { costUsd: 0, savedUsd: 0, known: false };
  const M = 1_000_000;
  const input = usage.input || 0;
  const output = usage.output || 0;
  const cacheRead = usage.cacheRead || 0;
  const cacheWrite = usage.cacheWrite || 0;
  const costUsd = (input * p.input + output * p.output + cacheRead * p.cacheRead + cacheWrite * p.cacheWrite) / M;
  const savedUsd = (cacheRead * (p.input - p.cacheRead)) / M;
  return { costUsd, savedUsd, known: true };
}

function modelLabel(id) {
  return allModels().find((m) => m.id === id)?.label || (String(id).startsWith('local:') ? '🏠 ' + String(id).slice(6) : id);
}

module.exports = { PRICES, MODEL_OPTIONS, estimateCost, modelLabel, providerOf, allModels, setLocalModels, isKnownModel };
