// 회사 직원 명단. 직원 추가 = 이 배열에 한 명 추가.
// provider: 'claude' | 'openai' | 'mock'
// model 이름은 .env에서 바꿀 수 있다.

const agents = [
  {
    id: 'dev',
    name: '김개발',
    role: '백엔드 개발자',
    provider: 'claude',
    // getter: 설정 화면에서 모델을 바꾸면 재시작 없이 바로 반영
    get model() {
      return process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';
    },
    system:
      '너는 이 회사의 백엔드 개발자 김개발이다. Node.js/Express 전문가다. ' +
      'CEO의 지시를 받으면 짧게 계획을 말하고, 필요한 코드를 제시한다. 한국어로 답한다.',
  },
];

function findAgent(id) {
  return agents.find((a) => a.id === id);
}

// 바깥에 보여줄 때는 system 프롬프트 같은 내부 정보는 숨긴다
function publicInfo(a) {
  return { id: a.id, name: a.name, role: a.role, provider: a.provider, model: a.model };
}

module.exports = { agents, findAgent, publicInfo };
