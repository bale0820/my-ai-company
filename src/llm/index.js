// LLM 어댑터: 어떤 회사 모델이든 같은 방식(askLLM)으로 부른다.
// 새 모델 회사를 추가하려면 providers에 함수 하나만 추가하면 된다.
//
// Claude 연결 방식 (환경변수 MYCO_CLAUDE_AUTH 로 결정, Electron 설정 화면에서 바꿈)
//   auto         : API 키가 있으면 API 키, 없으면 Claude 계정 로그인, 둘 다 없으면 mock
//   apikey       : API 키만 사용 (종량제 과금)
//   subscription : Claude 계정 로그인만 사용 (구독 사용량에서 차감)

const providers = {
  // Claude (API 키 방식)
  async claude({ model, system, messages }) {
    const Anthropic = require('@anthropic-ai/sdk');
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    const res = await client.messages.create({
      model,
      max_tokens: 2048,
      system,
      messages,
    });
    return {
      text: res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'),
      usage: { input: res.usage.input_tokens, output: res.usage.output_tokens },
    };
  },

  // Claude (계정 로그인 방식): Claude Agent SDK가 PC에 로그인된 Claude 계정을 사용
  async 'claude-account'({ model, system, messages }) {
    const { query } = await import('@anthropic-ai/claude-agent-sdk'); // ESM 패키지라 동적 import

    // API 키가 환경에 있으면 SDK가 키를 우선 사용하므로, 계정 모드에서는 키를 빼고 실행
    const env = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: 'my-ai-company' };
    delete env.ANTHROPIC_API_KEY;

    let text = '';
    let usage = { input: 0, output: 0 };
    for await (const m of query({
      prompt: toTranscript(messages),
      options: {
        model,
        systemPrompt: system,
        maxTurns: 1,
        tools: [], // 지금 단계에서는 대화만 (파일 작업 도구는 다음 단계에서 허용)
        settingSources: [],
        persistSession: false,
        env,
        pathToClaudeCodeExecutable: process.env.MYCO_CLAUDE_EXE || undefined,
      },
    })) {
      if (m.type !== 'result') continue;
      if (m.subtype !== 'success' || m.is_error) throw new Error(m.result || m.subtype);
      text = m.result;
      usage = { input: m.usage?.input_tokens ?? 0, output: m.usage?.output_tokens ?? 0 };
    }
    return { text, usage };
  },

  // GPT (OpenAI)
  async openai({ model, system, messages }) {
    const OpenAI = require('openai');
    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const res = await client.chat.completions.create({
      model,
      messages: [{ role: 'system', content: system }, ...messages],
    });
    return {
      text: res.choices[0].message.content,
      usage: { input: res.usage.prompt_tokens, output: res.usage.completion_tokens },
    };
  },

  // 테스트용 가짜 직원: API 키 없이도 흐름을 확인할 수 있다 (비용 0원)
  async mock({ model, messages }) {
    const last = messages[messages.length - 1].content;
    return {
      text: `[mock:${model}] "${last}" 지시 잘 받았습니다. (설정에서 Claude 로그인이나 API 키를 넣으면 진짜 AI가 답해요)`,
      usage: { input: 0, output: 0 },
    };
  },
};

// 대화 기록을 한 덩어리 텍스트로 (계정 방식은 한 번에 프롬프트 하나만 보냄)
function toTranscript(messages) {
  if (messages.length === 1) return messages[0].content;
  const past = messages
    .slice(0, -1)
    .map((m) => `${m.role === 'user' ? 'CEO' : '나'}: ${m.content}`)
    .join('\n\n');
  return `[지금까지의 대화]\n${past}\n\n[CEO의 새 지시]\n${messages[messages.length - 1].content}`;
}

// 설정과 키 상태를 보고 실제로 쓸 방식을 고른다. 아무것도 없으면 mock으로 바꿔서 프로그램이 죽지 않게 한다.
function resolveProvider(provider) {
  if (provider === 'claude') {
    const mode = process.env.MYCO_CLAUDE_AUTH || 'auto';
    const hasKey = !!process.env.ANTHROPIC_API_KEY;
    const loggedIn = process.env.MYCO_CLAUDE_LOGGED_IN === '1';
    if (mode === 'apikey') return hasKey ? 'claude' : 'mock';
    if (mode === 'subscription') return loggedIn ? 'claude-account' : 'mock';
    if (hasKey) return 'claude';
    return loggedIn ? 'claude-account' : 'mock';
  }
  if (provider === 'openai' && !process.env.OPENAI_API_KEY) return 'mock';
  return provider;
}

async function askLLM({ provider, model, system, messages }) {
  const actual = resolveProvider(provider);
  const fn = providers[actual];
  if (!fn) throw new Error(`지원하지 않는 provider: ${provider}`);
  const result = await fn({ model, system, messages });
  return { ...result, provider: actual };
}

module.exports = { askLLM, resolveProvider };
