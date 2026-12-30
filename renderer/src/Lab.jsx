import React, { useEffect, useRef, useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const STATE = { running: ['🟢 켜짐', 'ok'], exited: ['⚪ 꺼짐', 'meh'], created: ['⚪ 꺼짐', 'meh'], missing: ['⚠️ 컨테이너 없음', 'bad'] };
const QUICK = [
  ['📦 기본 도구 설치', 'apt-get update -qq && apt-get install -y -qq git curl ca-certificates build-essential >/dev/null && echo 설치 완료'],
  ['🟩 Node.js 설치', 'apt-get update -qq && apt-get install -y -qq nodejs npm >/dev/null && node -v'],
  ['📂 파일 보기', 'ls -la /work'],
  ['💾 용량', 'df -h /work; du -sh /work'],
];

// 🧪 실험실: Docker로 격리된 가상 공간 — 마음껏 설치·실행·망가뜨려도 내 PC는 안전
export default function Lab({ agents = [], flash }) {
  const [chk, setChk] = useState(null);
  const [labs, setLabs] = useState([]);
  const [images, setImages] = useState([]);
  const [sel, setSel] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [log, setLog] = useState('');
  const [cmd, setCmd] = useState('');
  const [repo, setRepo] = useState('');
  const [docs, setDocs] = useState([]);
  const [form, setForm] = useState({ name: '', image: 'ubuntu:24.04', network: true });
  const [ask, setAsk] = useState('');
  const [agentId, setAgentId] = useState('');
  const [talk, setTalk] = useState([]);
  const [working, setWorking] = useState(false);
  const logRef = useRef(null);
  const lab = labs.find((l) => l.id === sel);
  const selRef = useRef(sel);
  selRef.current = sel;

  async function load() {
    try {
      const l = await api.lab.list();
      setLabs(l);
      if (!l.find((x) => x.id === selRef.current)) setSel(l[0]?.id || '');
    } catch (e) { setErr(cleanError(e)); }
  }
  useEffect(() => {
    api.lab.check().then(setChk).catch((e) => setChk({ ok: false, error: cleanError(e) }));
    api.lab.images().then(setImages).catch(() => {});
    load();
    const off1 = api.on('lab-changed', load);
    const off2 = api.on('lab-log', ({ id, text }) => { if (!selRef.current || id === selRef.current) setLog((s) => (s + text).slice(-60000)); });
    const off3 = api.on('lab-agent', (ev) => {
      if (ev.labId !== selRef.current) return;
      if (ev.kind === 'activity') setTalk((t) => [...t, { who: 'act', text: ev.text }]);
      else if (ev.kind === 'text') setTalk((t) => [...t, { who: 'ai', text: ev.text }]);
      else if (ev.kind === 'done') { setTalk((t) => [...t, { who: 'done', text: ev.text }]); setWorking(false); }
      else if (ev.kind === 'error') { setTalk((t) => [...t, { who: 'err', text: ev.text }]); setWorking(false); }
    });
    return () => { off1?.(); off2?.(); off3?.(); };
  }, []);
  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [log]);
  useEffect(() => { setLog(''); setTalk([]); setDocs([]); }, [sel]);
  useEffect(() => { if (!agentId && agents.length) setAgentId((agents.find((a) => a.id === 'dev') || agents[0]).id); }, [agents]);

  async function act(label, fn) {
    setBusy(label); setErr('');
    try { const r = await fn(); await load(); return r; } catch (e) { setErr(cleanError(e)); } finally { setBusy(''); }
  }
  const run = (c) => act('exec', () => api.lab.exec(sel, c));

  if (chk && !chk.ok) {
    return (
      <div className="card" style={{ maxWidth: 720 }}>
        <h3 style={{ marginTop: 0 }}>🧪 실험실</h3>
        <p>실험실은 <b>Docker</b>로 만든 격리된 가상 공간이에요. 지금은 Docker를 찾지 못했어요.</p>
        <div className="sync-error small">⚠️ {chk.error}</div>
        <button style={{ marginTop: 10 }} onClick={() => api.lab.check().then(setChk)}>🔄 다시 확인</button>
      </div>
    );
  }

  return (
    <div className="lab-wrap" style={{ display: 'grid', gridTemplateColumns: 'minmax(200px, 240px) minmax(0, 1fr)', gap: 12 }}>
      <div>
        <div className="card small">
          <b>🧪 내 실험실</b>
          {labs.length === 0 && <p className="hint">아직 없어요. 아래에서 만들어요.</p>}
          {labs.map((l) => (
            <button key={l.id} className={`lab-item ${sel === l.id ? 'on' : ''}`} style={{ display: 'block', width: '100%', textAlign: 'left', marginTop: 6 }} onClick={() => setSel(l.id)}>
              <div>{l.name}</div>
              <div className="small muted">{(STATE[l.state] || [l.state])[0]} · {l.image} · {l.network ? '🌐' : '🔒'}</div>
            </button>
          ))}
        </div>
        <div className="card small" style={{ marginTop: 10 }}>
          <b>➕ 새 실험실</b>
          <input style={{ width: '100%', marginTop: 6 }} placeholder="이름 (예: 블러드 실험)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <select style={{ width: '100%', marginTop: 6 }} value={form.image} onChange={(e) => setForm({ ...form, image: e.target.value })}>
            {images.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}
          </select>
          <label className="small lab-check"><input type="checkbox" checked={form.network} onChange={(e) => setForm({ ...form, network: e.target.checked })} /> 🌐 인터넷 켜기 (설치할 때 필요)</label>
          <button style={{ width: '100%', marginTop: 8 }} disabled={!!busy || !chk} onClick={async () => {
            const l = await act('create', () => api.lab.create(form));
            if (l) { setSel(l.id); setForm({ ...form, name: '' }); flash?.('🧪 실험실을 만들었어요'); }
          }}>{busy === 'create' ? '⏳ 만드는 중... (처음엔 1~3분)' : '🧪 만들기'}</button>
          <p className="hint">내 PC 파일·설정·비밀 데이터·토큰은 실험실 안으로 들어가지 않아요. 메모리 4GB·CPU 2개로 제한돼요.</p>
        </div>
      </div>

      <div style={{ minWidth: 0 }}>
        {err && <div className="sync-error small" style={{ marginBottom: 8 }}>⚠️ {err}</div>}
        {!lab ? <div className="card small">왼쪽에서 실험실을 만들거나 고르세요.</div> : (
          <>
            <div className="card small">
              <div className="spread" style={{ flexWrap: 'wrap', gap: 6 }}>
                <b>{lab.name} <span className="muted">· {(STATE[lab.state] || [lab.state])[0]}</span></b>
                <span className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                  <button className="ghost small" disabled={!!busy} onClick={() => act('net', () => api.lab.network(sel, !lab.network))}>{lab.network ? '🌐 인터넷 켜짐 → 끄기' : '🔒 인터넷 꺼짐 → 켜기'}</button>
                  {lab.state === 'running'
                    ? <button className="ghost small" disabled={!!busy} onClick={() => act('stop', () => api.lab.stop(sel))}>⏸ 끄기</button>
                    : <button className="ghost small" disabled={!!busy} onClick={() => act('start', () => api.lab.start(sel))}>▶ 켜기</button>}
                  <button className="ghost small" disabled={!!busy} onClick={() => { if (confirm('실험실 안의 파일을 전부 지우고 처음 상태로 만들까요?')) act('reset', () => api.lab.reset(sel)); }}>🧹 처음 상태로</button>
                  <button className="ghost small danger" disabled={!!busy} onClick={() => { if (confirm(`「${lab.name}」 실험실을 완전히 삭제할까요?`)) act('remove', () => api.lab.remove(sel)); }}>🗑 삭제</button>
                </span>
              </div>
            </div>

            <div className="card small" style={{ marginTop: 10 }}>
              <b>🐙 깃허브 저장소 가져와서 실험</b>
              <div className="row" style={{ gap: 6, marginTop: 6 }}>
                <input style={{ flex: 1 }} placeholder="https://github.com/anomalyco/blood" value={repo} onChange={(e) => setRepo(e.target.value)} />
                <button disabled={!!busy || !repo.trim()} onClick={async () => {
                  const r = await act('clone', () => api.lab.clone(sel, repo.trim()));
                  if (r) { setDocs(r.docs); flash?.(`📥 ${r.dir} 에 가져왔어요`); }
                }}>{busy === 'clone' ? '⏳ 가져오는 중...' : '📥 가져오기'}</button>
              </div>
              {docs.length > 0 && (
                <div className="hint">📄 안내 파일: {docs.map((d) => <button key={d} className="link small" onClick={() => run(`head -c 6000 ${JSON.stringify(d)}`)}>{d.replace('/work/', '')}</button>)}
                  {' '}→ 아래 직원에게 「{docs.find((d) => /SKILL\.md$/i.test(d)) ? 'SKILL.md 읽고 ' : 'README 읽고 '}설치해서 예제 하나 돌려 봐」라고 시켜 보세요</div>
              )}
              <p className="hint">⚠️ 남의 저장소는 실험실 안에서만 돌려요. 가져오면서 신뢰할 수 없는 캐시(.blood/)는 지워요. 다 받았으면 🔒 인터넷을 끄고 실험해도 돼요.</p>
            </div>

            <div className="card small" style={{ marginTop: 10 }}>
              <div className="spread"><b>👩‍💻 직원에게 실험 맡기기</b><span className="muted">결재 없이 실험실 안에서만 일해요</span></div>
              <div className="row" style={{ gap: 6, marginTop: 6 }}>
                <select value={agentId} onChange={(e) => setAgentId(e.target.value)}>
                  {agents.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.title}</option>)}
                </select>
                <input style={{ flex: 1 }} placeholder="예: blood 설치하고 hello world 컴파일해서 실행해 봐" value={ask} onChange={(e) => setAsk(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && ask.trim() && !working) e.currentTarget.nextSibling.click(); }} />
                {working
                  ? <button className="ghost" onClick={() => api.lab.stopAgent(sel)}>⏹ 멈추기</button>
                  : <button disabled={!ask.trim()} onClick={async () => {
                    const m = ask.trim(); setAsk(''); setWorking(true);
                    setTalk((t) => [...t, { who: 'me', text: m }]);
                    try { await api.lab.ask(sel, agentId, m); } catch (e) { setWorking(false); }
                  }}>🧪 맡기기</button>}
              </div>
              {talk.length > 0 && (
                <div style={{ maxHeight: 260, overflow: 'auto', marginTop: 8 }}>
                  {talk.map((t, i) => (
                    <div key={i} className={t.who === 'act' ? 'muted small' : 'small'} style={{ margin: '3px 0', whiteSpace: 'pre-wrap', color: t.who === 'err' ? '#f87171' : undefined }}>
                      {t.who === 'me' ? '🙋 ' : t.who === 'done' ? '✅ ' : t.who === 'ai' ? '💬 ' : t.who === 'err' ? '⚠️ ' : ''}{t.text}
                    </div>
                  ))}
                  {working && <div className="muted small">⏳ 일하는 중...</div>}
                </div>
              )}
            </div>

            <div className="card small" style={{ marginTop: 10 }}>
              <div className="spread">
                <b>⌨️ 터미널 <span className="muted">(/work)</span></b>
                <span className="row" style={{ gap: 4 }}>
                  <button className="ghost small" disabled={!!busy} onClick={() => act('import', () => api.lab.importFile(sel))}>📥 내 PC 파일 넣기</button>
                  <button className="ghost small" disabled={!!busy} onClick={() => { const p = prompt('꺼낼 파일 경로 (예: /work/결과.txt)', '/work/'); if (p) act('export', () => api.lab.exportFile(sel, p)); }}>📤 파일 꺼내기</button>
                  <button className="link small" onClick={() => setLog('')}>지우기</button>
                </span>
              </div>
              <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 6 }}>
                {QUICK.map(([l, c]) => <button key={l} className="ghost small" disabled={!!busy} onClick={() => run(c)}>{l}</button>)}
              </div>
              <pre ref={logRef} style={{ height: 260, overflow: 'auto', background: '#0b0f14', color: '#d1e7d1', padding: 8, borderRadius: 6, whiteSpace: 'pre-wrap', fontSize: 12, marginTop: 6 }}>{log || '명령을 입력하면 여기에 결과가 나와요.'}</pre>
              <div className="row" style={{ gap: 6 }}>
                <span style={{ fontFamily: 'monospace' }}>$</span>
                <input style={{ flex: 1, fontFamily: 'monospace' }} value={cmd} placeholder="예: apt-get install -y git  ·  node -v  ·  ls" onChange={(e) => setCmd(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && cmd.trim() && !busy) { run(cmd); setCmd(''); } }} />
                <button disabled={!!busy || !cmd.trim()} onClick={() => { run(cmd); setCmd(''); }}>{busy === 'exec' ? '⏳' : '실행'}</button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
