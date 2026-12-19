// 모델별 가격표 (USD / 100만 토큰). 가격이 바뀌면 여기만 고치면 된다.
// 출처: Claude 가격 문서 (2026-12 기준). cacheWrite는 5분 캐시 기준 (입력가 × 1.25)
const PRICES = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 }, // 10만 토큰 이하 프롬프트 기준
};

// 화면에서 고를 수 있는 모델
const MODEL_OPTIONS = [
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', tier: '$', desc: '가장 저렴 · 설명, 문서, 상담' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', tier: '$$', desc: '균형 · 기획, 코드' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', tier: '$$$', desc: '최고 성능 · 어려운 설계' },
];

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
  return MODEL_OPTIONS.find((m) => m.id === id)?.label || id;
}

module.exports = { PRICES, MODEL_OPTIONS, estimateCost, modelLabel };
