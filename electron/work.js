// 프로젝트 작업: 직원이 선택한 프로젝트 폴더 안에서 파일을 읽고/쓰고/명령을 실행한다.
// 읽기는 자동 허용, 쓰기·수정·명령 실행은 CEO 결재(승인)를 받아야 한다.
const path = require('path');
const { resolveProvider } = require('../src/llm');

// 직원이 쓸 수 있는 도구
const TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'Bash'];
const READ_ONLY = ['Read', 'Glob', 'Grep']; // 결재 없이 자동 허용

// 경로가 프로젝트 폴더 안인지 확인 (../ 로 빠져나가는 것 차단)
function isInside(projectDir, target) {
  if (!target) return true;
  const abs = path.resolve(projectDir, String(target));
  const rel = path.relative(projectDir, abs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// 결재 카드에 보여줄 요약
function describe(toolName, input, projectDir) {
  const rel = (p) => (p ? path.relative(projectDir, path.resolve(projectDir, String(p))) || '.' : '');
  switch (toolName) {
    case 'Write':
      return {
        title: `파일 만들기: ${rel(input.file_path)}`,
        detail: String(input.content ?? '').slice(0, 4000),
      };
    case 'Edit':
      return {
        title: `파일 수정: ${rel(input.file_path)}`,
        detail: `- 변경 전\n${String(input.old_string ?? '').slice(0, 2000)}\n\n+ 변경 후\n${String(input.new_string ?? '').slice(0, 2000)}`,
      };
    case 'Bash':
      return { title: '명령 실행', detail: String(input.command ?? '') + (input.description ? `\n\n# ${input.description}` : '') };
    default:
      return { title: toolName, detail: JSON.stringify(input, null, 2).slice(0, 2000) };
  }
}

// 진행 상황 한 줄 요약 (채팅에 활동 기록으로 표시)
function activityLine(toolName, input, projectDir) {
  const rel = (p) => path.relative(projectDir, path.resolve(projectDir, String(p || '.'))) || '.';
  switch (toolName) {
    case 'Read': return `📖 읽는 중: ${rel(input.file_path)}`;
    case 'Glob': return `🔎 파일 찾는 중: ${input.pattern}`;
    case 'Grep': return `🔎 내용 검색 중: ${input.pattern}`;
    case 'Write': return `📝 파일 작성: ${rel(input.file_path)}`;
    case 'Edit': return `✏️ 파일 수정: ${rel(input.file_path)}`;
    case 'Bash': return `⌨️ 명령: ${String(input.command).slice(0, 120)}`;
    default: return `🔧 ${toolName}`;
  }
}

/**
 * 직원 한 명이 프로젝트에서 지시를 수행한다.
 * @param onEvent        진행 상황을 화면에 보내는 함수 ({ kind: 'activity' | 'text', text })
 * @param requestApproval 결재 요청 함수 → Promise<{ approved, reason }>
 */
async function runInProject({ agent, project, message, sessionId, onEvent, requestApproval, abortController }) {
  const provider = resolveProvider(agent.provider);

  // 연결이 없으면 mock: 파일 작업 없이 흉내만
  if (provider === 'mock') {
    return {
      text: `[mock] "${project.name}" 프로젝트에서 "${message}" 작업을 하려면 설정에서 Claude 로그인이나 API 키가 필요해요.`,
      usage: { input: 0, output: 0 },
      provider,
      sessionId,
    };
  }
  if (provider !== 'claude' && provider !== 'claude-account') {
    throw new Error('프로젝트 작업은 지금은 Claude 직원만 할 수 있어요');
  }

  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  const env = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: 'my-ai-company' };
  if (provider === 'claude-account') delete env.ANTHROPIC_API_KEY; // 계정 모드는 키 없이

  const projectDir = project.path;
  const systemPrompt =
    `${agent.system}\n\n` +
    `지금 너는 "${project.name}" 프로젝트 폴더(${projectDir})에서 일하고 있다.\n` +
    `- 파일은 반드시 이 폴더 안에서만 만들고 수정한다.\n` +
    `- 파일을 쓰거나 명령을 실행하면 CEO의 결재를 받는다. 반려되면 이유를 반영해서 다른 방법을 찾는다.\n` +
    `- 작업이 끝나면 무엇을 했는지 짧게 보고한다. 한국어로 답한다.`;

  let text = '';
  let usage = { input: 0, output: 0 };
  let newSessionId = sessionId;
  let costUsd = 0;

  const stream = query({
    prompt: message,
    options: {
      cwd: projectDir,
      model: agent.model,
      systemPrompt,
      tools: TOOLS,
      allowedTools: READ_ONLY,
      permissionMode: 'default',
      settingSources: [],
      maxTurns: 40,
      resume: sessionId || undefined, // 같은 프로젝트에서는 이전 대화를 이어간다
      env,
      abortController,
      pathToClaudeCodeExecutable: process.env.MYCO_CLAUDE_EXE || undefined,

      // 결재: 읽기 외의 도구는 여기로 와서 CEO 승인을 기다린다
      canUseTool: async (toolName, input) => {
        const target = input.file_path || input.path;
        if (!isInside(projectDir, target)) {
          onEvent({ kind: 'activity', text: `⛔ 프로젝트 밖 접근 차단: ${target}` });
          return { behavior: 'deny', message: '프로젝트 폴더 밖의 파일은 다룰 수 없습니다.' };
        }
        if (READ_ONLY.includes(toolName)) return { behavior: 'allow', updatedInput: input };

        const { title, detail } = describe(toolName, input, projectDir);
        const decision = await requestApproval({ toolName, title, detail });
        if (decision.approved) return { behavior: 'allow', updatedInput: input };
        return {
          behavior: 'deny',
          message: `CEO가 반려했습니다${decision.reason ? `: ${decision.reason}` : '.'}`,
        };
      },
    },
  });

  for await (const m of stream) {
    if (m.type === 'assistant') {
      for (const block of m.message?.content || []) {
        if (block.type === 'tool_use') onEvent({ kind: 'activity', text: activityLine(block.name, block.input || {}, projectDir) });
        if (block.type === 'text' && block.text?.trim()) onEvent({ kind: 'text', text: block.text });
      }
    }
    if (m.type === 'result') {
      newSessionId = m.session_id || newSessionId;
      usage = { input: m.usage?.input_tokens ?? 0, output: m.usage?.output_tokens ?? 0 };
      costUsd = m.total_cost_usd ?? 0;
      if (m.subtype === 'success' && !m.is_error) text = m.result;
      else throw new Error(m.result || (m.errors || []).join(', ') || m.subtype);
    }
  }

  return { text, usage, provider, sessionId: newSessionId, costUsd };
}

module.exports = { runInProject, isInside };
