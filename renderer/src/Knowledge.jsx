import React, { useEffect, useRef, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;

// 📚 지식 창고: 직원에게 가르친 내용 (저장하면 다음 질문부터 바로 참고)
export default function Knowledge({ onClose }) {
  const [data, setData] = useState({ count: 0, embedded: 0, items: [] });
  const [query, setQuery] = useState('');
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);

  async function load(q = query) {
    setData(await api.knowledge.list(q));
  }
  useEffect(() => {
    load('');
    return api.on('knowledge-changed', () => load());
  }, []);

  function flash(t) {
    setMsg(t);
    setTimeout(() => setMsg(''), 2500);
  }

  async function add(e) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    try {
      await api.knowledge.add(text, '직접 입력');
      setText('');
      flash('📌 저장했어요');
    } catch (err) {
      flash('⚠️ ' + cleanError(err));
    } finally {
      setBusy(false);
    }
  }

  // 텍스트 문서 넣기 (.txt / .md / .csv 등): 문단으로 잘라서 저장
  async function importFile(e) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) return flash('⚠️ 2MB 이하 텍스트 파일만 넣을 수 있어요');
    setBusy(true);
    try {
      const r = await api.knowledge.addDocument(f.name, await f.text());
      flash(`📄 ${f.name}: ${r.added}개 조각 저장`);
    } catch (err) {
      flash('⚠️ ' + cleanError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>📚 지식 창고 <span className="muted small">메모 {data.count}개 · 의미 검색 {data.embedded}개</span></h2>
          <button className="ghost" onClick={onClose}>✕</button>
        </div>
        <p className="hint">
          여기 저장한 내용은 질문할 때 관련 있는 것만 찾아서 직원에게 같이 보여 줘요 (모델을 다시 훈련하지 않아서 <b>저장 즉시 반영</b>).
          대화창에서 <code>기억해: 내용</code>이라고 쓰거나, 답변 옆 <b>📌</b>을 눌러도 저장돼요.
        </p>
        <form onSubmit={add} className="kb-add">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder="예: 우리 회사 서버는 Ubuntu 24.04이고, 배포는 Docker Compose로 한다." />
          <div className="row">
            <button disabled={busy || !text.trim()}>📌 저장</button>
            <button type="button" className="ghost" disabled={busy} onClick={() => fileRef.current?.click()}>📄 문서 넣기 (.txt .md)</button>
            <input ref={fileRef} type="file" accept=".txt,.md,.csv,.json,.log" hidden onChange={importFile} />
            {msg && <span className="muted">{msg}</span>}
          </div>
        </form>
        <input className="kb-search" value={query} onChange={(e) => { setQuery(e.target.value); load(e.target.value); }} placeholder="🔍 메모 찾기" />
        <div className="kb-list">
          {data.items.length === 0 && <p className="tip">{query ? '찾는 메모가 없어요.' : '아직 메모가 없어요. 회사 규칙, 자주 묻는 것, 내가 정한 방식을 가르쳐 보세요.'}</p>}
          {data.items.map((e) => (
            <div key={e.id} className="kb-item">
              <div className="kb-text">{e.text}</div>
              <div className="kb-meta">
                {e.source}{e.embedded ? ' · 🧭 의미 검색' : ''} · {new Date(e.createdAt).toLocaleDateString('ko-KR')}
                <button className="link danger" onClick={() => api.knowledge.remove(e.id)}>삭제</button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
