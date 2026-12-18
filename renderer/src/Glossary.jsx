import React, { useState } from 'react';

const api = window.company;

// 부서 용어집: 용어를 누르면 "그게 뭐야?" 질문이 입력창에 들어간다
export default function Glossary({ department, onAsk, onChanged }) {
  const [term, setTerm] = useState('');
  const [meaning, setMeaning] = useState('');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');

  async function add(e) {
    e.preventDefault();
    setError('');
    try {
      const glossary = await api.departments.addTerm(department.id, term, meaning);
      onChanged(department.id, glossary);
      setTerm('');
      setMeaning('');
      setAdding(false);
    } catch (err) {
      setError(String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  }

  async function remove(t) {
    const glossary = await api.departments.removeTerm(department.id, t);
    onChanged(department.id, glossary);
  }

  return (
    <div className="glossary">
      <div className="glossary-head">
        <b>📖 {department.name} 용어집</b>
        <span className="muted">{department.glossary.length}개 · 용어를 누르면 질문해요</span>
      </div>
      <div className="terms">
        {department.glossary.map((g) => (
          <div key={g.term} className="term-row">
            <button className="term-chip" onClick={() => onAsk(g.term)} title="이 용어에 대해 질문하기">
              {g.term}
            </button>
            <span className="term-meaning">{g.meaning}</span>
            <button className="term-del" onClick={() => remove(g.term)} title="삭제">✕</button>
          </div>
        ))}
      </div>
      {adding ? (
        <form onSubmit={add} className="term-form">
          <input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="용어" autoFocus />
          <input value={meaning} onChange={(e) => setMeaning(e.target.value)} placeholder="쉬운 뜻" />
          <button>추가</button>
        </form>
      ) : (
        <button className="term-add" onClick={() => setAdding(true)}>＋ 용어 추가</button>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

// 메시지 속 전문용어에 밑줄 + 뜻 말풍선
export function Highlight({ text, glossary, onAsk }) {
  if (!glossary?.length || !text) return text;
  const escaped = [...glossary]
    .sort((a, b) => b.term.length - a.term.length) // 긴 용어부터 (예: "E2E 테스트"가 "테스트"보다 먼저)
    .map((g) => g.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`(${escaped.join('|')})`, 'g');
  const byTerm = Object.fromEntries(glossary.map((g) => [g.term, g.meaning]));
  return String(text)
    .split(re)
    .map((part, i) =>
      byTerm[part] ? (
        <span key={i} className="term" title={byTerm[part]} onClick={() => onAsk(part)}>
          {part}
        </span>
      ) : (
        part
      )
    );
}
