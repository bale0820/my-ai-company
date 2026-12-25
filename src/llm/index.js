// LLM 어댑터: 어떤 회사 모델이든 같은 방식(askLLM)으로 부른다.
// 새 모델 회사를 추가하려면 providers에 함수 하나만 추가하면 된다.
//
// Claude 연결 방식 (환경변수 MYCO_CLAUDE_AUTH 로 결정, Electron 설정 화면에서 바꿈)
//   auto         : API 키가 있으면 API 키, 없으면 Claude 계정 로그인, 둘 다 없으면 mock
//   apikey       : API 키만 사용 (종량제 과금)
//   subscription : Claude 계정 로그인만 사용 (구독 사용량에서 차감)

const providers = {
  // Claude (API 키 방식)
  async claude({ model, system, messages, maxTokens }) {
    const Anthropic = require('@anthropic-ai/sdk');
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    const res = await client.messages.create({
      model,
      max_tokens: maxTokens, // 답변 길이 상한 (출력은 입력보다 5배 비싸다)
      // 자동 프롬프트 캐싱: 시스템 프롬프트 + 이전 대화처럼 "앞부분이 같은" 입력은
      // 다음 요청부터 캐시에서 읽어서 입력 비용이 크게 줄어든다 (5분 유지, 쓸 때마다 연장)
      cache_control: { type: 'ephemeral' },
      system,
      messages,
    });
    const u = res.usage;
    return {
      text: res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'),
      usage: {
        input: u.input_tokens,
        output: u.output_tokens,
        cacheRead: u.cache_read_input_tokens || 0,
        cacheWrite: u.cache_creation_input_tokens || 0,
      },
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
      usage = sdkUsage(m.usage);
    }
    return { text, usage }; // 계정 방식은 Agent SDK가 알아서 캐싱한다
  },

  // GPT (OpenAI)
  async openai({ model, system, messages, maxTokens }) {
    const OpenAI = require('openai');
    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const res = await client.chat.completions.create({
      model,
      max_completion_tokens: maxTokens,
      messages: [{ role: 'system', content: system }, ...messages],
    });
    // OpenAI는 자동 캐싱. prompt_tokens 안에 캐시된 토큰이 포함되어 있어서 빼서 계산
    const cached = res.usage.prompt_tokens_details?.cached_tokens || 0;
    return {
      text: res.choices[0].message.content,
      usage: { input: res.usage.prompt_tokens - cached, output: res.usage.completion_tokens, cacheRead: cached, cacheWrite: 0 },
    };
  },

  // GPT (ChatGPT 구독 로그인): Codex 엔진으로 대화
  async 'openai-account'({ model, system, messages }) {
    return require('./codex').chat({ model, system, messages, useApiKey: false });
  },

  // 🏠 사내 AI (Ollama, 내 PC 또는 같은 공유기의 PC): 토큰 비용 0원
  async local({ model, system, messages, maxTokens }) {
    const base = (process.env.MYCO_OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    let tag = String(model).replace(/^local:/, '');
    if (tag === 'auto') tag = process.env.MYCO_LOCAL_MODEL || '';
    if (!tag) throw new Error('사내 AI 기본 모델이 없어요. ⚙️ 설정 → 🏠 사내 AI에서 모델을 받아 주세요.');
    let res;
    try {
      res = await fetch(base + '/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: tag,
          stream: false,
          messages: [{ role: 'system', content: system }, ...messages],
          options: { num_predict: maxTokens, num_ctx: 8192 },
          keep_alive: '15m', // 15분 동안 모델을 메모리에 올려 둬서 다음 질문이 빠르다
        }),
      });
    } catch {
      throw new Error(`사내 AI 엔진(Ollama)에 연결할 수 없어요 (${base}). ⚙️ 설정 → 🏠 사내 AI에서 켜져 있는지 확인하세요.`);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (/not found/i.test(data.error || '')) throw new Error(`사내 AI 모델 "${tag}"을 아직 받지 않았어요. ⚙️ 설정 → 🏠 사내 AI에서 받아 주세요.`);
      throw new Error('사내 AI 오류: ' + (data.error || res.status));
    }
    // 생각하는 모델(Qwen3 등)의 <think> 부분은 빼고 답만
    const text = String(data.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    return { text, usage: { input: data.prompt_eval_count || 0, output: data.eval_count || 0 }, model: 'local:' + tag };
  },

  // 테스트용 가짜 직원: API 키 없이도 흐름을 확인할 수 있다 (비용 0원)
  async mock({ model, messages }) {
    const last = messages[messages.length - 1].content;
    return {
      text: `[mock:${model}] "${last}" 지시 잘 받았습니다. (설정에서 로그인하거나 API 키를 넣으면 진짜 AI가 답해요)`,
      usage: { input: 0, output: 0 },
    };
  },
};

// Agent SDK 결과의 사용량을 공통 형식으로
function sdkUsage(u = {}) {
  return {
    input: u.input_tokens ?? 0,
    output: u.output_tokens ?? 0,
    cacheRead: u.cache_read_input_tokens ?? 0,
    cacheWrite: u.cache_creation_input_tokens ?? 0,
  };
}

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
  if (provider === 'openai') {
    // GPT 연결 방식 (MYCO_OPENAI_AUTH): auto면 ChatGPT 구독 로그인을 먼저, 없으면 API 키
    const mode = process.env.MYCO_OPENAI_AUTH || 'auto';
    const hasKey = !!process.env.OPENAI_API_KEY;
    const loggedIn = process.env.MYCO_OPENAI_LOGGED_IN === '1';
    if (mode === 'apikey') return hasKey ? 'openai' : 'mock';
    if (mode === 'subscription') return loggedIn ? 'openai-account' : 'mock';
    if (loggedIn) return 'openai-account';
    return hasKey ? 'openai' : 'mock';
  }
  return provider;
}

async function askLLM({ provider, model, system, messages, maxTokens = 1024 }) {
  const actual = resolveProvider(provider);
  const fn = providers[actual];
  if (!fn) throw new Error(`지원하지 않는 provider: ${provider}`);
  const result = await fn({ model, system, messages, maxTokens });
  return { ...result, provider: actual, model: result.model || model };
}

// 대화 기록 줄이기: 오래된 메시지는 빼고 최근 것만 보낸다 (요청마다 보내는 입력 토큰 절약)
function trimHistory(messages, keep = 10) {
  if (messages.length <= keep) return messages;
  let recent = messages.slice(-keep);
  if (recent[0].role !== 'user') recent = recent.slice(1); // Claude API는 user 메시지로 시작해야 한다
  return recent;
}

module.exports = { askLLM, resolveProvider, sdkUsage, trimHistory };
