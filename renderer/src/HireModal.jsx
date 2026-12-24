import React, { useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;

// 🧑‍💼 직원 채용: 부서, 이름, 직함, 역할, 모델, 업무 지시
export default function HireModal({ departments, models, initialDept, onClose, onHired }) {
  const [form, setForm] = useState({
    departmentId: initialDept || departments[0]?.id || '',
    name: '',
    title: '',
    role: '',
    model: 'claude-haiku-5-5',
    instructions: '',
  });
  const [error, setError] = useState('');
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const dept = departments.find((d) => d.id === form.departmentId);

  async function submit(e) {
    e.preventDefault();
    setError('');
    try {
      const m = await api.agents.hire(form);
      onHired(m);
      onClose();
    } catch (err) {
      setError(cleanError(err));
    }
  }

  return (
    <div className="overlay" onClick={onClose}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="modal-head">
          <h2>🧑‍💼 직원 채용</h2>
          <button type="button" className="ghost" onClick={onClose}>✕</button>
        </div>

        <section>
          <h3>부서</h3>
          <div className="dept-pick">
            {departments.map((d) => (
              <button type="button" key={d.id} className={form.departmentId === d.id ? 'on' : ''} onClick={() => setForm((f) => ({ ...f, departmentId: d.id }))}>
                {d.icon} {d.name}
              </button>
            ))}
          </div>
          {dept && <p className="hint">{dept.mission} · 이 부서 용어집({dept.glossary.length}개)을 자동으로 익혀요.</p>}
        </section>

        <section className="form-grid">
          <label>이름<input value={form.name} onChange={set('name')} placeholder="예: 이리뷰" autoFocus /></label>
          <label>직함<input value={form.title} onChange={set('title')} placeholder={`예: ${dept?.name || ''} 시니어`} /></label>
          <label className="full">역할<input value={form.role} onChange={set('role')} placeholder="예: 프론트엔드 개발자 (React)" /></label>
          <label className="full">
            모델
            <select value={form.model} onChange={set('model')}>
              {models.map((m) => <option key={m.id} value={m.id}>{m.label} {m.tier} · {m.desc}</option>)}
            </select>
          </label>
          <label className="full">
            업무 지시 (선택)
            <textarea rows={3} value={form.instructions} onChange={set('instructions')} placeholder="예: 코드는 TypeScript로 쓰고, 항상 테스트 코드도 함께 작성해" />
          </label>
        </section>

        {error && <p className="error">{error}</p>}
        <div className="row-btns end">
          <button type="button" className="ghost" onClick={onClose}>취소</button>
          <button>채용하기</button>
        </div>
      </form>
    </div>
  );
}
