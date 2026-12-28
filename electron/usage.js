// 인건비(토큰 사용량) 기록: 문서/MyAICompany/usage.json
const fs = require('fs');
const path = require('path');
const { estimateCost } = require('../src/pricing');

let file = null;
let entries = [];

function init(companyDir) {
  file = path.join(companyDir, 'usage.json');
  try {
    entries = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    entries = [];
  }
}

function save() {
  // 너무 커지지 않게 최근 5000건만 보관
  if (entries.length > 5000) entries = entries.slice(-5000);
  fs.writeFileSync(file, JSON.stringify(entries));
}

const isApi = (provider) => provider === 'claude' || provider === 'openai';
const monthKey = (t = Date.now()) => new Date(t).toISOString().slice(0, 7); // "2026-12"

/**
 * 한 번의 AI 호출 기록
 * API 키 방식은 실제 청구 금액, 계정 방식은 "API였다면 이 정도" 추정 금액
 */
function record({ agentId, model, provider, usage, costUsd }) {
  if (provider === 'mock') return null;
  const est = estimateCost(model, usage);
  const entry = {
    t: Date.now(),
    agentId,
    model,
    provider,
    input: usage.input || 0,
    output: usage.output || 0,
    cacheRead: usage.cacheRead || 0,
    cacheWrite: usage.cacheWrite || 0,
    costUsd: costUsd ?? est.costUsd, // Agent SDK가 알려준 금액이 있으면 그걸 사용
    savedUsd: est.savedUsd,
  };
  entries.push(entry);
  save();
  return entry;
}

// 이번 달 API 키로 실제 쓴 금액 (예산 확인용)
function monthApiSpend() {
  const m = monthKey();
  return entries.filter((e) => isApi(e.provider) && monthKey(e.t) === m).reduce((s, e) => s + e.costUsd, 0);
}

function summary() {
  const m = monthKey();
  const today = new Date().toDateString();
  const month = entries.filter((e) => monthKey(e.t) === m);
  const sum = (list, k) => list.reduce((s, e) => s + (e[k] || 0), 0);
  const api = month.filter((e) => isApi(e.provider));
  const account = month.filter((e) => !isApi(e.provider));

  const byAgent = {};
  for (const e of month) {
    const a = (byAgent[e.agentId] ||= { agentId: e.agentId, requests: 0, input: 0, output: 0, cacheRead: 0, apiCostUsd: 0, accountEstUsd: 0, savedUsd: 0 });
    a.requests += 1;
    a.input += e.input + e.cacheWrite;
    a.output += e.output;
    a.cacheRead += e.cacheRead;
    a.savedUsd += e.savedUsd;
    if (isApi(e.provider)) a.apiCostUsd += e.costUsd;
    else a.accountEstUsd += e.costUsd;
  }

  return {
    month: m,
    apiCostUsd: sum(api, 'costUsd'),
    todayApiCostUsd: sum(api.filter((e) => new Date(e.t).toDateString() === today), 'costUsd'),
    accountEstUsd: sum(account, 'costUsd'),
    savedUsd: sum(month, 'savedUsd'),
    requests: month.length,
    tokens: { input: sum(month, 'input') + sum(month, 'cacheWrite'), output: sum(month, 'output'), cacheRead: sum(month, 'cacheRead') },
    byAgent: Object.values(byAgent).sort((a, b) => b.apiCostUsd + b.accountEstUsd - (a.apiCostUsd + a.accountEstUsd)),
  };
}

// 🤖 자율 모드 예산: 이 시각 이후 쓴 비용 (API 실제 + 계정 방식 예상)
function spendSince(ts) {
  return entries.filter((e) => e.t >= ts).reduce((s, e) => s + (e.costUsd || 0), 0);
}

module.exports = { init, record, monthApiSpend, summary, isApi, spendSince };
