import React, { useEffect, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const ST = {
  todo: { label: '할 일', icon: '⬜', color: '#64748b' },
  doing: { label: '진행 중', icon: '🔵', color: '#3b82f6' },
  done: { label: '완료', icon: '✅', color: '#22c55e' },
  hold: { label: '보류', icon: '⏸', color: '#f59e0b' },
};
const day = (t) => (t ? new Date(t).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' }) : '');

function EditBox({ item, areas, onSave, onCancel }) {
  const [f, setF] = useState({ title: item?.title || '', area: item?.area || '📌 기타', when: item?.when || '', how: item?.how || '' });
  return (
    <div className="pl-edit">
      <input placeholder="할 일 (예: ISA 계좌 만들기)" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} autoFocus />
      <div className="row" style={{ gap: 6 }}>
        <select value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })}>{areas.map((a) => <option key={a}>{a}</option>)}</select>
        <input style={{ width: 130 }} placeholder="언제 (예: 2월)" value={f.when} onChange={(e) => setF({ ...f, when: e.target.value })} />
      </div>
      <textarea rows={2} placeholder="어떻게 · 참고 (선택)" value={f.how} onChange={(e) => setF({ ...f, how: e.target.value })} />
      <div className="row" style={{ gap: 6 }}>
        <button disabled={!f.title.trim()} onClick={() => onSave(f)}>💾 저장</button>
        <button className="link" onClick={onCancel}>취소</button>
      </div>
    </div>
  );
}

// 📋 내 계획: 지금 할 일 하나에 집중하고, 끝나면 다음으로
export default function Plan({ flash }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [area, setArea] = useState('');
  const [showDone, setShowDone] = useState(true);
  const [open, setOpen] = useState('');
  const [editing, setEditing] = useState('');
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState('');

  async function load() { try { setD(await api.plan.list()); } catch (e) { setErr(cleanError(e)); } }
  useEffect(() => { load(); const off = api.on('plans-changed', load); return () => off?.(); }, []);
  useEffect(() => { setNote(d?.current?.note || ''); }, [d?.current?.id]);
  async function act(fn, msg) {
    setErr('');
    try { const r = await fn(); if (r?.items) setD(r); if (msg) flash?.(typeof msg === 'function' ? msg(r) : msg); return r; } catch (e) { setErr(cleanError(e)); }
  }
  if (!d) return <div className="card small">⏳ 불러오는 중...</div>;
  const cur = d.current;
  const pct = d.total ? Math.round((d.done / d.total) * 100) : 0;
  const shown = d.items.filter((x) => (!area || x.area === area) && (showDone || x.status !== 'done'));
  const usedAreas = [...new Set(d.items.map((x) => x.area))];
  const areaStat = (a) => { const xs = d.items.filter((x) => x.area === a); return `${xs.filter((x) => x.status === 'done').length}/${xs.length}`; };

  return (
    <div className="pl-wrap">
      {err && <div className="sync-error small" style={{ marginBottom: 8 }}>⚠️ {err}</div>}

      <div className="card pl-now">
        <div className="spread">
          <span className="muted small">🎯 지금 할 일</span>
          <span className="muted small">완료 {d.done}/{d.total} · {pct}%</span>
        </div>
        <div className="pl-bar"><div style={{ width: `${pct}%` }} /></div>
        {cur ? (
          <>
            <div className="pl-now-title">{cur.title}</div>
            <div className="muted small">{cur.area}{cur.when ? ` · ${cur.when}` : ''}{cur.status === 'doing' && cur.startedAt ? ` · ${day(cur.startedAt)} 시작` : ''}</div>
            {cur.how && <div className="pl-how">💡 {cur.how}</div>}
            <textarea className="pl-note" rows={2} placeholder="📝 메모 (진행 상황, 막힌 점…)" value={note} onChange={(e) => setNote(e.target.value)}
              onBlur={() => { if (note !== (cur.note || '')) act(() => api.plan.edit(cur.id, { note })); }} />
            <div className="row" style={{ gap: 6, marginTop: 8 }}>
              {cur.status !== 'doing'
                ? <button onClick={() => act(() => api.plan.status(cur.id, 'doing'), '▶ 시작했어요')}>▶ 시작</button>
                : <button className="pl-done-btn" onClick={() => act(() => api.plan.complete(), (r) => `✅ 「${r.finished}」 완료! ${r.current ? '다음: ' + r.current.title : '모든 계획을 끝냈어요 🎉'}`)}>✅ 완료하고 다음으로</button>}
              <button className="ghost" onClick={() => act(() => api.plan.status(cur.id, 'hold'), '⏸ 보류했어요')}>⏸ 보류</button>
            </div>
            {d.next && <div className="muted small" style={{ marginTop: 8 }}>다음: {d.next.title}</div>}
          </>
        ) : (
          <div className="pl-now-title">🎉 남은 할 일이 없어요. ➕로 새 계획을 추가하세요</div>
        )}
      </div>

      <div className="card small" style={{ marginTop: 10 }}>
        <div className="row pl-filters" style={{ gap: 4, flexWrap: 'wrap' }}>
          <button className={!area ? 'on' : ''} onClick={() => setArea('')}>전체</button>
          {usedAreas.map((a) => <button key={a} className={area === a ? 'on' : ''} onClick={() => setArea(a)}>{a} <span className="muted">{areaStat(a)}</span></button>)}
          <label className="row small" style={{ gap: 4, marginLeft: 'auto' }}><input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> 완료 보이기</label>
        </div>

        <div className="pl-list">
          {shown.map((x) => {
            const n = d.items.indexOf(x) + 1;
            const isCur = cur && cur.id === x.id;
            return (
              <div key={x.id} className={`pl-item ${x.status} ${isCur ? 'cur' : ''}`}>
                {editing === x.id ? (
                  <EditBox item={x} areas={d.areas} onCancel={() => setEditing('')} onSave={async (f) => { await act(() => api.plan.edit(x.id, f)); setEditing(''); }} />
                ) : (
                  <>
                    <div className="pl-row" onClick={() => setOpen(open === x.id ? '' : x.id)}>
                      <span className="pl-num">{n}</span>
                      <select className="pl-st" value={x.status} style={{ color: ST[x.status].color }} onClick={(e) => e.stopPropagation()} onChange={(e) => act(() => api.plan.status(x.id, e.target.value))}>
                        {Object.entries(ST).map(([k, v]) => <option key={k} value={k}>{v.icon} {v.label}</option>)}
                      </select>
                      <span className="pl-title">{x.title}</span>
                      <span className="pl-meta">{x.area.split(' ')[0]} {x.when}</span>
                    </div>
                    {open === x.id && (
                      <div className="pl-detail">
                        {x.how && <div>💡 {x.how}</div>}
                        {x.note && <div className="muted">📝 {x.note}</div>}
                        {x.doneAt && <div className="muted">✅ {day(x.doneAt)} 완료</div>}
                        <div className="row" style={{ gap: 4, marginTop: 6, flexWrap: 'wrap' }}>
                          <button className="ghost small" onClick={() => setEditing(x.id)}>✏️ 고치기</button>
                          <button className="ghost small" onClick={() => act(() => api.plan.move(x.id, 'up'))}>↑</button>
                          <button className="ghost small" onClick={() => act(() => api.plan.move(x.id, 'down'))}>↓</button>
                          <button className="link small" onClick={() => { if (confirm(`「${x.title}」을(를) 지울까요?`)) act(() => api.plan.remove(x.id)); }}>지우기</button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>

        {adding
          ? <EditBox areas={d.areas} item={{ area: area || '📌 기타' }} onCancel={() => setAdding(false)} onSave={async (f) => { await act(() => api.plan.add(f), '➕ 추가했어요'); setAdding(false); }} />
          : <button className="ghost" style={{ marginTop: 8 }} onClick={() => setAdding(true)}>➕ 계획 추가</button>}
        <p className="hint">상태 칸을 눌러 바꾸고, 줄을 누르면 방법·메모·순서 바꾸기가 나와요. 비서실장에게 "다음에 뭐 해?"라고 물어봐도 돼요.</p>
      </div>
    </div>
  );
}
