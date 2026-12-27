// ✨ 프롬프트 다듬기: 대충 쓴 요청을 AI가 빠진 부분(목표·규칙·수치·조건·완성 기준)을 채워 자세하게 바꿔 준다.
// 원래 뜻은 바꾸지 않고, 내가 말하지 않은 건 합리적인 기본값으로 채운 뒤 [가정]으로 표시한다 → 내가 확인·수정.
// 🧩 코드 부분 수정: 고른 코드 조각만 고쳐서 그 조각만 돌려받는다 (파일 전체를 보내지 않아 싸다).
const { askLLM } = require('../src/llm');

let company = null;
let usage = null;
function init({ companyApi, usageApi }) {
  company = companyApi;
  usage = usageApi;
}

const GUIDES = {
  game: `너는 게임 기획 편집자다. CEO가 대충 쓴 게임 아이디어를 Unity로 바로 만들 수 있는 자세한 제작 프롬프트로 다듬는다.
구성 (마크다운 제목 그대로):
## 목표 (한두 줄: 어떤 게임, 플레이어가 무엇을 하고 언제 끝나는지)
## 핵심 규칙 (구체적인 수치·확률·시간 포함, 시뮬레이션이면 공식)
## 등장하는 것 (오브젝트·개체와 각각의 행동)
## 화면 (2D/3D, 카메라 위치, 색, 크기)
## UI (OnGUI 패널에 보여 줄 숫자·그래프·버튼, 속도 조절과 초기화)
## 조작 (마우스·버튼)
## 🎛️ 조정 가능한 값 (나중에 직접 바꿀 값: 이름 = 기본값 (범위))
## 완성 기준 (체크리스트 5개)
## 하지 말 것 (추가 패키지, 너무 많은 개체 등)`,
  work: `너는 개발 요청 편집자다. CEO가 대충 쓴 개발 지시를 개발자가 헷갈리지 않게 자세한 작업 지시로 다듬는다.
구성: ## 목표 / ## 범위 (건드릴 곳·건드리지 말 곳) / ## 요구사항 (번호) / ## 입력·출력 예시 / ## 예외 처리 / ## 완료 기준 (확인 방법, 테스트) / ## 하지 말 것`,
  chat: `너는 질문 편집자다. CEO의 질문을 AI가 정확히 답할 수 있게 다듬는다. 배경·원하는 답의 형태(길이·표·예시)·조건을 분명히 한다. 짧게 유지한다 (10줄 이내).`,
  loop: `너는 반복 작업 지시 편집자다. 매번 같은 품질로 실행되도록 다듬는다. 구성: ## 할 일 / ## 결과 형식 / ## 완료 기준 (검사 가능한 문장) / ## 하지 말 것. 짧게.`,
};

const RULES = `규칙:
- CEO의 원래 뜻·아이디어를 바꾸지 않는다. 더 자세하게 만들 뿐이다.
- CEO가 말하지 않은 내용은 합리적인 기본값으로 채우고 문장 끝에 [가정]을 붙인다 (CEO가 확인·수정할 수 있게).
- 한국어로 쓴다. 다듬은 프롬프트만 쓰고, 맨 끝에 아래 형식으로 덧붙인다:
### 바뀐 점
- (추가하거나 구체화한 것 3~6개, 한 줄씩)`;

function pickAgent(agentId) {
  const agents = company.listAgents();
  return agents.find((a) => a.id === agentId) || agents.find((a) => a.departmentId === 'planning') || agents[0];
}

// 사내 AI가 있으면 무료로, 아니면(또는 직접 고르면) 그 직원의 모델로
async function callModel({ agentId, useLocal, system, prompt, maxTokens }) {
  const local = useLocal !== false && !!process.env.MYCO_LOCAL_MODEL && !agentId;
  const agent = pickAgent(agentId);
  const r = await askLLM({
    provider: local ? 'local' : agent.provider,
    model: local ? 'local:auto' : agent.model,
    system,
    messages: [{ role: 'user', content: prompt }],
    maxTokens,
  });
  const rec = usage?.record({ agentId: local ? 'lab' : agent.id, model: r.model, provider: r.provider, usage: r.usage });
  return { text: String(r.text || '').trim(), by: local ? '🏠 사내 AI (0원)' : `${agent.name} · ${agent.modelLabel || agent.model}`, cost: rec?.costUsd || 0 };
}

async function enhance({ text, kind = 'chat', context = '', request = '', agentId = null, useLocal = true }) {
  const src = String(text || '').trim();
  if (!src) throw new Error('다듬을 내용을 먼저 적어 주세요');
  const k = GUIDES[kind] ? kind : 'chat';
  const prompt =
    (context ? `[참고 상황]\n${String(context).slice(0, 4000)}\n\n` : '') +
    `[CEO가 쓴 원래 프롬프트]\n${src.slice(0, 8000)}` +
    (request ? `\n\n[다듬을 때 요청]\n${String(request).slice(0, 500)}` : '');
  const r = await callModel({ agentId, useLocal, system: `${GUIDES[k]}\n\n${RULES}`, prompt, maxTokens: k === 'chat' ? 700 : 1800 });
  const [body, notes = ''] = r.text.split(/\n#{2,3}\s*바뀐 점\s*\n/);
  return {
    text: body.replace(/^```\w*\n?|\n?```$/g, '').trim(),
    changes: notes.split('\n').map((l) => l.replace(/^[-*•]\s*/, '').trim()).filter(Boolean).slice(0, 8),
    assumptions: (body.match(/[^\n]*\[가정\][^\n]*/g) || []).length,
    by: r.by,
  };
}

// 🧩 코드 조각만 고치기
async function editSnippet({ code, selection, instruction, file = '', agentId = null, useLocal = false }) {
  const all = String(code || '');
  const { start = 0, end = all.length } = selection || {};
  if (end <= start) throw new Error('고칠 부분을 드래그해서 골라 주세요');
  const piece = all.slice(start, end);
  if (piece.length > 12000) throw new Error('고른 부분이 너무 길어요 (1만 2천 자 이하로)');
  if (!String(instruction || '').trim()) throw new Error('어떻게 고칠지 적어 주세요');
  const before = all.slice(Math.max(0, start - 1500), start);
  const after = all.slice(end, end + 800);
  const r = await callModel({
    agentId,
    useLocal,
    system: '너는 코드 편집기다. [고칠 부분]만 요청대로 고쳐서, 고친 그 부분만 코드 블록 하나로 돌려준다. 앞뒤 코드는 다시 쓰지 않는다. 들여쓰기와 스타일을 유지하고, 바꾼 줄에는 짧은 한국어 주석을 단다. 코드 블록 뒤에 한 줄로 무엇을 바꿨는지 쓴다.',
    prompt: `파일: ${file}\n[앞부분 (참고용)]\n${before}\n[고칠 부분]\n${piece}\n[뒷부분 (참고용)]\n${after}\n\n[요청]\n${instruction}`,
    maxTokens: 2500,
  });
  const m = r.text.match(/```[\w#+-]*\n([\s\S]*?)```/);
  if (!m) throw new Error('AI가 코드를 돌려주지 않았어요. 다시 시도해 주세요.');
  const summary = r.text.slice(r.text.indexOf(m[0]) + m[0].length).trim().split('\n')[0] || '';
  return { replacement: m[1].replace(/\n$/, ''), original: piece, start, end, summary, by: r.by };
}

module.exports = { init, enhance, editSnippet, GUIDES };
