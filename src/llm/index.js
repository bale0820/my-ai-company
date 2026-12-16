// LLM 어댑터: 어떤 회사 모델이든 같은 방식(askLLM)으로 부른다.
// 새 모델 회사를 추가하려면 providers에 함수 하나만 추가하면 된다.

const providers = {
  // Claude (Anthropic)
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
      text: `[mock:${model}] "${last}" 지시 잘 받았습니다. (API 키를 넣으면 진짜 AI가 답해요)`,
      usage: { input: 0, output: 0 },
    };
  },
};

// API 키가 없으면 자동으로 mock으로 바꿔서 서버가 죽지 않게 한다
function resolveProvider(provider) {
  if (provider === 'claude' && !process.env.ANTHROPIC_API_KEY) return 'mock';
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

module.exports = { askLLM };
