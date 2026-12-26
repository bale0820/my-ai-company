import React, { useState } from 'react';
import { cleanError } from './util.js';

const api = window.company;
const SEV = { high: ['위험', 'sev-high'], medium: ['주의', 'sev-med'], low: ['참고', 'sev-low'] };

// 👀 화면 점검 + 🛡️ 보안 점검 (▶ 미리보기 탭 아래)
export default function ProjectChecks({ project, fixer, onAskFix, onShowAgent, flash }) {
  const [eye, setEye] = useState(null);
  const [eyeBusy, setEyeBusy] = useState(false);
  const [sec, setSec] = useState(null);
  const [secBusy, setSecBusy] = useState(false);
  const [ai, setAi] = useState(null);
  const [aiBusy, setAiBusy] = useState(false);

  async function look() {
    setEyeBusy(true);
    try {
      setEye(await api.preview.check(project.name));
    } catch (err) {
      setEye({ error: cleanError(err) });
    } finally {
      setEyeBusy(false);
    }
  }
  async function askAboutScreen() {
    try {
      flash('💬 화면을 보여 주고 물어보는 중...');
      onShowAgent(fixer);
      await api.preview.ask(project.name, fixer, '이 화면을 보고 이상한 점(깨진 배치, 오류, 빈 화면, 안 보이는 글자)과 고칠 점을 알려 줘.');
    } catch (err) {
      flash('⚠️ ' + cleanError(err));
    }
  }
  async function scan() {
    setSecBusy(true);
    setAi(null);
    try {
      setSec(await api.sec.scan(project.name));
    } catch (err) {
      setSec({ error: cleanError(err) });
    } finally {
      setSecBusy(false);
    }
  }
  async function deep() {
    setAiBusy(true);
    try {
      setAi(await api.sec.review(project.name, sec?.text || ''));
    } catch (err) {
      setAi({ text: '⚠️ ' + cleanError(err) });
    } finally {
      setAiBusy(false);
    }
  }

  const errs = eye?.console?.filter((c) => c.level === 'error') || [];
  return (
    <div className="checks">
      <div className="row">
        <button className="ghost" disabled={eyeBusy} onClick={look}>{eyeBusy ? '👀 화면 여는 중…' : '👀 화면 점검'}</button>
        <button className="ghost" disabled={secBusy} onClick={scan}>{secBusy ? '🛡️ 점검 중…' : '🛡️ 출시 전 보안 점검'}</button>
      </div>
      <p className="hint">👀 웹은 보이지 않는 브라우저로 열어서 스크린샷·콘솔 오류·실패한 요청을, 창 프로그램(데스크톱 앱·Python GUI)은 새로 뜬 창을 캡처하고 실행 로그의 오류를 봐요. Claude 직원은 작업 중에 이 화면을 <b>직접 보고</b> 스스로 고쳐요. 🛡️ 키 노출·위험한 코드·패키지 취약점을 무료로 훑어요.</p>

      {eye && (
        <div className="check-box">
          <div className="check-head">
            <b>{eye.kind === 'app' ? '🖥️ 앱 화면 점검' : '👀 화면 점검'}</b>
            {eye.kind !== 'app' && eye.loadMs != null && <span className="muted small">로딩 {eye.loadMs}ms · {eye.title || '(제목 없음)'}</span>}
            {eye.kind === 'app' && <span className="muted small">{eye.windowFound ? `🪟 창 "${eye.title}"` : eye.exited ? '❌ 창이 뜨기 전에 꺼짐' : '창 없음'}</span>}
          </div>
          {eye.note && <div className="muted small">💬 {eye.note}</div>}
          {eye.error && <div className="step-fail">{eye.error}</div>}
          {eye.loadError && <div className="step-fail">❌ 열기 실패: {eye.loadError}</div>}
          {eye.blank && <div className="step-fail">⚠️ 화면에 글자가 하나도 없어요 (빈 화면일 수 있어요)</div>}
          {!eye.error && (
            <div className="eye-grid">
              {eye.screenshot && <img className="eye-shot" src={`data:${eye.screenshot.mediaType};base64,${eye.screenshot.base64}`} alt="실행 화면" />}
              {eye.kind === 'app' ? (
                <div className="eye-list">
                  <div className={eye.errors?.length ? 'no' : 'ok'}>{eye.errors?.length ? `❌ 로그 오류 ${eye.errors.length}개` : '✅ 로그에 오류 없음'}</div>
                  {eye.errors?.slice(0, 8).map((e, i) => <div key={i} className="mono small">{e}</div>)}
                  {!eye.errors?.length && eye.logTail?.length > 0 && <div className="mono small muted">{eye.logTail.slice(-5).join('\n')}</div>}
                </div>
              ) : (
              <div className="eye-list">
                <div className={errs.length ? 'no' : 'ok'}>{errs.length ? `❌ 콘솔 오류 ${errs.length}개` : '✅ 콘솔 오류 없음'}</div>
                {errs.slice(0, 6).map((c, i) => <div key={i} className="mono small">{c.text}{c.source ? ` (${c.source}:${c.line})` : ''}</div>)}
                <div className={eye.failed?.length ? 'no' : 'ok'}>{eye.failed?.length ? `❌ 실패한 요청 ${eye.failed.length}개` : '✅ 실패한 요청 없음'}</div>
                {eye.failed?.slice(0, 6).map((f, i) => <div key={i} className="mono small">{f.url} → {f.status || f.error}</div>)}
              </div>
              )}
            </div>
          )}
          {!eye.error && (
            <div className="row">
              {(errs.length > 0 || eye.failed?.length > 0 || eye.blank || eye.loadError || eye.errors?.length > 0 || (eye.kind === 'app' && eye.exited)) && <button onClick={() => onAskFix(fixer, `실행 화면을 점검했더니 문제가 있어. 고친 다음 look_at_preview로 다시 확인해 줘.\n\n${eye.text}`)}>🛠️ 고쳐달라고 하기</button>}
              <button className="ghost" onClick={askAboutScreen}>💬 화면 보여 주고 묻기</button>
            </div>
          )}
        </div>
      )}

      {sec && (
        <div className="check-box">
          {sec.error ? <div className="step-fail">{sec.error}</div> : (
            <>
              <div className="check-head">
                <b>🛡️ 보안 점검</b>
                <span className={'verdict v-' + sec.verdict}>{sec.verdict}</span>
                <span className="muted small">위험 {sec.summary.high} · 주의 {sec.summary.medium} · 참고 {sec.summary.low} · {sec.ms}ms</span>
              </div>
              {sec.audit?.error && <div className="muted small">📦 {sec.audit.error}</div>}
              {sec.audit?.counts && !sec.findings.some((f) => f.id === 'npm-audit') && <div className="muted small">📦 패키지 취약점: 심각·높음 없음</div>}
              {!sec.findings.length && <div className="step-ok">✅ 규칙 점검에서 문제를 못 찾았어요. 더 꼼꼼히 보려면 🤖 정밀 점검을 눌러 보세요.</div>}
              <div className="sec-list">
                {sec.findings.slice(0, 40).map((f, i) => (
                  <div key={i} className={'sec-item ' + SEV[f.sev][1]}>
                    <div><span className="sev">{SEV[f.sev][0]}</span> <b>{f.title}</b></div>
                    <div className="mono small">{f.file}{f.line ? ':' + f.line : ''}{f.evidence ? ` · ${f.evidence}` : ''}</div>
                    <div className="small">👉 {f.fix}</div>
                  </div>
                ))}
              </div>
              <div className="row">
                {sec.findings.length > 0 && <button onClick={() => onAskFix(fixer, `출시 전 보안 점검 결과야. 위험·주의 항목을 고쳐 줘. 키·비밀번호는 코드에서 지우고 환경변수(.env)로 옮기고 .gitignore에 .env를 넣어 줘. 고친 뒤 무엇을 바꿨는지 목록으로 알려 줘.\n\n${sec.text}`)}>🛠️ 고쳐달라고 하기</button>}
                <button className="ghost" disabled={aiBusy} onClick={deep}>{aiBusy ? '🤖 점검 중…' : '🤖 AI 정밀 점검 (토큰 사용)'}</button>
              </div>
              {ai && (
                <div className="guide-answer">
                  <div className="muted small">{ai.reviewer ? `${ai.reviewer} · 판정 ${ai.verdict}` : ''}{ai.meta ? ' · ' + ai.meta : ''}</div>
                  <div className="op-body">{ai.text}</div>
                </div>
              )}
              <p className="hint">⚠️ 규칙 점검은 자주 생기는 실수를 빠르게 찾는 용도예요. "안전"이 완벽하다는 뜻은 아니에요.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
