require('dotenv').config();
const path = require('path');
const express = require('express');
const { agents, findAgent, publicInfo } = require('./agents');
const { askLLM } = require('./llm');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

// 직원별 대화 기록 (1단계는 메모리에 저장 → 서버 재시작하면 사라짐, 3단계에서 DB로 옮김)
const history = new Map(); // agentId -> [{ role, content }]

// 회사 상태 확인
app.get('/api/health', (req, res) => {
  res.json({ ok: true, company: 'my-ai-company', employees: agents.length });
});

// 직원 목록
app.get('/api/agents', (req, res) => {
  res.json(agents.map(publicInfo));
});

// 직원과의 대화 기록
app.get('/api/agents/:id/history', (req, res) => {
  if (!findAgent(req.params.id)) return res.status(404).json({ error: '없는 직원입니다' });
  res.json(history.get(req.params.id) || []);
});

// 직원에게 지시하기
app.post('/api/agents/:id/chat', async (req, res) => {
  const agent = findAgent(req.params.id);
  if (!agent) return res.status(404).json({ error: '없는 직원입니다' });

  const message = (req.body.message || '').trim();
  if (!message) return res.status(400).json({ error: 'message가 비어 있어요' });

  const log = history.get(agent.id) || [];
  log.push({ role: 'user', content: message });

  try {
    const result = await askLLM({
      provider: agent.provider,
      model: agent.model,
      system: agent.system,
      messages: log.slice(-20), // 최근 20개만 보내서 토큰(인건비) 절약
    });
    log.push({ role: 'assistant', content: result.text });
    history.set(agent.id, log);
    res.json({ reply: result.text, usage: result.usage, provider: result.provider });
  } catch (err) {
    log.pop(); // 실패한 지시는 기록에서 뺀다
    console.error(err);
    res.status(500).json({ error: 'AI 호출 실패', detail: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🏢 my-ai-company 출근 완료 → http://localhost:${PORT}`);
});
