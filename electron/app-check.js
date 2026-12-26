// 🖥️ 앱 화면 점검: 웹 주소가 없는 프로그램(데스크톱 앱, Python 창 프로그램, Unity 게임 .exe)을 실행해서
// 새로 뜬 창만 골라 캡처하고, 실행 로그(Unity는 Player 로그)에서 오류·예외를 모은다.
// 창 찾는 법: 실행 "전"의 창 목록과 "후"의 창 목록을 비교 → 새로 생긴 창이 그 앱의 창.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { desktopCapturer } = require('electron');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function listWindows() {
  const s = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
  return s.map((w) => ({ id: w.id, name: w.name }));
}

// 실행 전 목록(beforeIds)에 없던 창이 생길 때까지 기다린다
async function waitNewWindow(beforeIds, { timeoutMs = 25000, ignore = [], isAlive = () => true } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const now = await listWindows().catch(() => []);
    const fresh = now.filter((w) => !beforeIds.has(w.id) && w.name && !ignore.some((x) => w.name.includes(x)));
    if (fresh.length) return fresh;
    if (!isAlive()) return [];
    await sleep(700);
  }
  return [];
}

async function captureWindow(id, { width = 1280, height = 800 } = {}) {
  const s = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width, height }, fetchWindowIcons: false });
  const w = s.find((x) => x.id === id);
  if (!w || w.thumbnail.isEmpty()) return null;
  const img = w.thumbnail.getSize().width > 1024 ? w.thumbnail.resize({ width: 1024 }) : w.thumbnail;
  return { mediaType: 'image/jpeg', base64: img.toJPEG(72).toString('base64'), title: w.name };
}

// 로그에서 오류처럼 보이는 줄 (Python Traceback, C# 예외, Unity 오류, 일반 Error)
const ERROR_RE = /(Traceback \(most recent call last\)|\b\w*(Exception|Error)\b[:\s]|NullReferenceException|MissingReferenceException|IndexOutOfRange|Segmentation fault|panic:|FATAL|Unhandled|Crash!!!)/;
const NOISE_RE = /(Fallback handler could not load|d3d11: failed|\[Physics::Module\]|Input System module state|^UnityEngine\.Debug:|Desktop is \d+ x \d+)/;
function logErrors(lines) {
  const out = [];
  for (const l of lines) {
    const s = String(l).trim();
    if (s && ERROR_RE.test(s) && !NOISE_RE.test(s) && !out.includes(s)) out.push(s.slice(0, 400));
  }
  return out.slice(0, 30);
}

/**
 * 프로그램을 실행해서 점검하고(기본: 끝나면 종료) 결과를 돌려준다.
 * @param {object} o  { cmd, args, cwd, env, logFile(Unity -logFile 경로), waitMs, settleMs, keepOpen, label }
 */
async function launchAndInspect(o) {
  const before = new Set((await listWindows().catch(() => [])).map((w) => w.id));
  const out = [];
  let exited = false;
  let exitCode = null;
  const t0 = Date.now();
  const child = spawn(o.cmd, o.args || [], { cwd: o.cwd, env: o.env || process.env, windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] });
  const keep = (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) { out.push(l); if (out.length > 400) out.shift(); } };
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  child.on('exit', (c) => { exited = true; exitCode = c; });
  child.on('error', (e) => { exited = true; out.push('실행 실패: ' + e.message); });
  try {
    const wins = await waitNewWindow(before, { timeoutMs: o.waitMs || 25000, isAlive: () => !exited });
    let shot = null;
    if (wins.length) {
      await sleep(o.settleMs ?? 4000); // 화면이 다 그려질 시간
      // 가장 큰(보통 메인) 창 → 이름이 있는 첫 창
      for (const w of wins) { shot = await captureWindow(w.id); if (shot) break; }
    } else if (!exited) {
      await sleep(1000);
    }
    let logLines = [...out];
    if (o.logFile) {
      await sleep(300);
      try { logLines = logLines.concat(fs.readFileSync(o.logFile, 'utf8').split(/\r?\n/)); } catch {}
    }
    return {
      kind: 'app', label: o.label || path.basename(o.cmd), ms: Date.now() - t0,
      windowFound: !!wins.length, title: shot?.title || wins[0]?.name || '', screenshot: shot ? { mediaType: shot.mediaType, base64: shot.base64 } : null,
      exited, exitCode, errors: logErrors(logLines), logTail: logLines.slice(-25), at: Date.now(),
    };
  } finally {
    if (!o.keepOpen && !exited) { try { child.kill(); } catch {} }
    if (o.logFile && !o.keepLog) setTimeout(() => fs.rmSync(o.logFile, { force: true }), 2000);
  }
}

// 이미 실행기(▶ 미리보기)가 띄운 프로그램: 실행 전 창 목록을 받아서 새 창을 캡처만
async function inspectStarted({ before, isAlive, getLogs, label, waitMs = 20000 }) {
  const t0 = Date.now();
  const wins = await waitNewWindow(before, { timeoutMs: waitMs, isAlive });
  let shot = null;
  if (wins.length) {
    await sleep(3000);
    for (const w of wins) { shot = await captureWindow(w.id); if (shot) break; }
  }
  const lines = getLogs();
  return {
    kind: 'app', label, ms: Date.now() - t0, windowFound: !!wins.length, title: shot?.title || wins[0]?.name || '',
    screenshot: shot ? { mediaType: shot.mediaType, base64: shot.base64 } : null, exited: !isAlive(), exitCode: null,
    errors: logErrors(lines), logTail: lines.slice(-25), at: Date.now(),
  };
}

function reportText(r) {
  const lines = [`🖥️ 앱 화면 점검: ${r.label}`];
  if (r.windowFound) lines.push(`🪟 창 "${r.title}"이(가) 떴어요 (${Math.round(r.ms / 1000)}초)`);
  else if (r.exited) lines.push(`❌ 창이 뜨기 전에 프로그램이 꺼졌어요${r.exitCode != null ? ` (종료 코드 ${r.exitCode})` : ''}`);
  else lines.push('⚠️ 새 창을 찾지 못했어요 (창이 없는 프로그램이거나 너무 느리게 뜸)');
  lines.push(`로그 오류 ${r.errors.length}개`);
  for (const e of r.errors.slice(0, 12)) lines.push(`- ${e}`);
  if (!r.errors.length && r.logTail.length) lines.push('마지막 로그:\n' + r.logTail.slice(-8).join('\n'));
  return lines.join('\n');
}

module.exports = { listWindows, waitNewWindow, captureWindow, launchAndInspect, inspectStarted, reportText, logErrors };
