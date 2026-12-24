// 직원 명단: 부서(departments) 정보로부터 만들어진다.
// 직원마다 부서의 임무와 전문용어를 아는 시스템 프롬프트를 갖는다.
const { DEFAULT_DEPARTMENTS } = require('./departments');
const { providerOf } = require('./pricing');

const agents = []; // 다른 파일이 같은 배열을 계속 참조하도록 내용만 바꾼다
let departments = [];

function buildSystemPrompt(dept, member) {
  const terms = dept.glossary.map((g) => `- ${g.term}: ${g.meaning}`).join('\n');
  return (
    `너는 이 회사 ${dept.name}의 ${member.title} ${member.name}이다. 직무: ${member.role}.\n` +
    `${dept.name}의 임무: ${dept.mission}\n\n` +
    `[${dept.name} 전문용어]\n${terms}\n\n` +
    `대화 규칙:\n` +
    `- ${dept.name} 실무자처럼 위 전문용어를 자연스럽게 사용한다.\n` +
    `- CEO는 이 분야를 배우는 중이다. 전문용어가 대화에서 처음 나오면 괄호로 쉽게 풀어 준다. 예: MVP(핵심 기능만 담은 최소 버전)\n` +
    `- 다른 부서의 일이 필요하면 어느 부서에 무엇을 요청해야 하는지 알려 준다.\n` +
    `- 답은 핵심 위주로 짧게 한다. 보통 10줄 이내, CEO가 자세히 요청할 때만 길게. 같은 말을 반복하지 않는다.\n` +
    `- 한국어로 답한다.` +
    (member.instructions ? `\n\n[CEO가 정한 너의 업무 지시]\n${member.instructions}` : '')
  );
}

function setDepartments(list) {
  departments = list;
  agents.length = 0;
  for (const dept of list) {
    for (const m of dept.members || []) {
      agents.push({
        id: m.id,
        name: m.name,
        title: m.title,
        role: m.role,
        departmentId: dept.id,
        // 회사(Claude/GPT)는 모델 이름으로 정해진다
        get provider() {
          return providerOf(m.model || process.env.CLAUDE_MODEL || 'claude-sonnet-5-5');
        },
        // getter: 설정 화면에서 모델을 바꾸면 재시작 없이 바로 반영
        get model() {
          return m.model || process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';
        },
        system: buildSystemPrompt(dept, m),
      });
    }
  }
}

function getDepartments() {
  return departments;
}

function findAgent(id) {
  return agents.find((a) => a.id === id);
}

// 바깥에 보여줄 때는 system 프롬프트 같은 내부 정보는 숨긴다
function publicInfo(a) {
  return {
    id: a.id,
    name: a.name,
    title: a.title,
    role: a.role,
    departmentId: a.departmentId,
    provider: a.provider,
    model: a.model,
  };
}

setDepartments(JSON.parse(JSON.stringify(DEFAULT_DEPARTMENTS))); // 기본값으로 시작

module.exports = { agents, findAgent, publicInfo, setDepartments, getDepartments };
