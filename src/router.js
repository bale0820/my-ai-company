// 🔀 자동 분배: 질문이 쉬우면 사내 AI(무료)가 대신 답하고, 어려우면 원래 모델(Claude·GPT)이 답한다.
// 1단계 규칙으로 확실한 것은 바로 정하고, 애매하면 2단계로 사내 AI에게 짧게 물어본다 (둘 다 0원).

const HARD = [
  /```/, // 코드 블록
  /(만들어|구현|작성해|짜줘|짜 줘|코딩|리팩터|리팩토링|최적화|설계|아키텍처|디버그|디버깅|고쳐|수정해|버그|에러|오류|예외|스택|트레이스)/,
  /(비교.*(장단점|추천)|전략|계획.*(세워|짜)|분석해|검토해|리뷰해)/,
  /(function|class|import|const |SELECT |docker|kubectl|npm |git )/i,
];
const EASY = [
  /(뭐야|뭔가요|뭐예요|무엇인가요|뜻이|뜻은|의미가|의미는|약자|줄임말)/,
  /(쉽게 설명|간단히 설명|한 줄로|요약해|정리해|번역해|맞춤법|다듬어)/,
  /^(안녕|고마워|감사|ㅎㅇ|하이|좋아|ㅇㅋ|오케이)/,
];

// 규칙으로 판단: 'easy' | 'hard' | null(애매)
function ruleCheck(text) {
  const t = String(text || '').trim();
  if (t.length > 400) return 'hard'; // 긴 질문은 보통 복잡하다
  if (HARD.some((r) => r.test(t))) return 'hard';
  if (EASY.some((r) => r.test(t)) && t.length <= 120) return 'easy';
  if (t.length <= 15) return 'easy'; // 짧은 인사·맞장구
  return null;
}

const CLASSIFY_SYSTEM =
  '너는 질문 난이도 분류기다. 질문을 읽고 한 단어로만 답한다.\n' +
  '- 쉬움: 용어 뜻, 개념 설명, 요약, 일상 대화, 짧은 사실 질문, 사용법 안내\n' +
  '- 어려움: 코드 작성·수정, 버그 원인 분석, 설계, 여러 조건을 따지는 판단, 긴 문서 작성\n' +
  '출력은 "쉬움" 또는 "어려움" 하나만.';

/**
 * @param askLocal ({system, messages, maxTokens}) => Promise<{text}>  사내 AI 호출 함수
 * @returns { level: 'easy'|'hard', by: 'rule'|'ai'|'fallback' }
 */
async function classify(text, askLocal) {
  const rule = ruleCheck(text);
  if (rule) return { level: rule, by: 'rule' };
  try {
    const r = await askLocal({
      system: CLASSIFY_SYSTEM,
      messages: [{ role: 'user', content: `질문: ${String(text).slice(0, 600)}\n\n쉬움 또는 어려움? /no_think` }],
      maxTokens: 300,
    });
    const out = String(r.text || '');
    if (/어려움/.test(out)) return { level: 'hard', by: 'ai' };
    if (/쉬움/.test(out)) return { level: 'easy', by: 'ai' };
  } catch {}
  return { level: 'hard', by: 'fallback' }; // 판단이 안 되면 안전하게 원래 모델
}

module.exports = { classify, ruleCheck };
