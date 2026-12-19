import React, { useEffect, useState } from 'react';

const api = window.company;
const usd = (n) => `$${(n || 0).toFixed(n >= 1 ? 2 : 4)}`;
const num = (n) => (n || 0).toLocaleString();

// 💰 인건비 현황판: 이번 달 비용, 캐시로 아낀 금액, 직원별 사용량, 월 예산
export default function UsageModal({ onClose, models, onChangeModel }) {
  const [s, setS] = useState(null);
  const [budget, setBudget] = useState('');
  const [saved, setSaved] = useState(false);

  async function load() {
    const data = await api.usage.summary();
    setS(data);
    setBudget(data.budgetUsd ? String(data.budgetUsd) : '');
  }
  useEffect(() => {
    load();
  }, []);

  async function saveBudget() {
    await api.settings.set({ monthlyBudgetUsd: Number(budget) || 0 });
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
    load();
  }

  async function changeModel(agentId, model) {
    await onChangeModel(agentId, model);
    load();
  }

  if (!s) return null;
  const pct = s.budgetUsd ? Math.min(100, (s.apiCostUsd / s.budgetUsd) * 100) : 0;
  const nameOf = (id) => s.agents.find((a) => a.id === id)?.name || id;

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>💰 인건비 현황 · {s.month}</h2>
          <button className="ghost" onClick={onClose}>✕</button>
        </div>

        <div className="stats">
          <div className="stat">
            <span>이번 달 API 비용</span>
            <b>{usd(s.apiCostUsd)}</b>
            <small>오늘 {usd(s.todayApiCostUsd)}</small>
          </div>
          <div className="stat good">
            <span>💾 캐시로 아낀 금액</span>
            <b>{usd(s.savedUsd)}</b>
            <small>캐시 읽기 {num(s.tokens.cacheRead)} 토큰</small>
          </div>
          <div className="stat">
            <span>구독(계정) 사용분</span>
            <b>{usd(s.accountEstUsd)}</b>
            <small>API였다면 낼 금액 · 실제 청구 없음</small>
          </div>
          <div className="stat">
            <span>요청 수</span>
            <b>{num(s.requests)}</b>
            <small>입력 {num(s.tokens.input)} · 출력 {num(s.tokens.output)}</small>
          </div>
        </div>

        <section>
          <h3>월 예산 (API 키 사용분)</h3>
          <div className="card">
            <div className="row">
              <span className="prefix">$</span>
              <input type="number" min="0" step="1" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="0 = 한도 없음" />
              <button onClick={saveBudget}>{saved ? '저장됨' : '저장'}</button>
            </div>
            {s.budgetUsd > 0 && (
              <>
                <div className="bar"><div className={'fill' + (pct >= 80 ? ' warn' : '')} style={{ width: pct + '%' }} /></div>
                <p className="hint">
                  {usd(s.apiCostUsd)} / ${s.budgetUsd} 사용 ({pct.toFixed(0)}%). 예산을 다 쓰면 API 키 방식 직원은 일을 멈춰요.
                </p>
              </>
            )}
          </div>
        </section>

        <section>
          <h3>직원별 사용량 · 모델</h3>
          <table className="usage-table">
            <thead>
              <tr><th>직원</th><th>모델</th><th>요청</th><th>입력</th><th>출력</th><th>💾 캐시</th><th>비용</th></tr>
            </thead>
            <tbody>
              {s.agents.map((a) => {
                const row = s.byAgent.find((r) => r.agentId === a.id) || {};
                return (
                  <tr key={a.id}>
                    <td>{nameOf(a.id)}</td>
                    <td>
                      <select value={a.model} onChange={(e) => changeModel(a.id, e.target.value)}>
                        {models.map((m) => <option key={m.id} value={m.id}>{m.label} {m.tier}</option>)}
                      </select>
                    </td>
                    <td>{num(row.requests)}</td>
                    <td>{num(row.input)}</td>
                    <td>{num(row.output)}</td>
                    <td>{num(row.cacheRead)}</td>
                    <td>
                      {usd(row.apiCostUsd)}
                      {row.accountEstUsd > 0 && <small className="muted"> (+구독 {usd(row.accountEstUsd)})</small>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="hint">
            💡 설명·문서·상담은 Haiku(가장 저렴), 기획·코드는 Sonnet, 정말 어려운 설계만 Opus. 비용은 가격표로 계산한 예상치예요.
          </p>
        </section>
      </div>
    </div>
  );
}
