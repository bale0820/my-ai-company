// 🎙️ 녹음 → 16kHz 모노 WAV, 🔊 Windows 음성으로 읽기
// 받아쓰기는 메인 프로세스의 whisper.cpp가 내 PC에서 한다 (음성을 인터넷으로 보내지 않음).

let rec = null; // { recorder, stream, chunks, startedAt }

export async function startRecording() {
  if (rec) return;
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const recorder = new MediaRecorder(stream);
  const chunks = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.start(250);
  rec = { recorder, stream, chunks, startedAt: Date.now() };
}

export function isRecording() {
  return !!rec;
}

export function cancelRecording() {
  if (!rec) return;
  try { rec.recorder.stop(); } catch {}
  rec.stream.getTracks().forEach((t) => t.stop());
  rec = null;
}

// 녹음을 멈추고 WAV(16kHz, 모노, 16비트)로 돌려준다
export async function stopRecording() {
  if (!rec) return null;
  const { recorder, stream, chunks } = rec;
  rec = null;
  await new Promise((resolve) => {
    recorder.onstop = resolve;
    recorder.stop();
  });
  stream.getTracks().forEach((t) => t.stop());
  const blob = new Blob(chunks, { type: recorder.mimeType });
  if (blob.size < 1000) return null; // 너무 짧음
  const ctx = new AudioContext();
  const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
  ctx.close();
  const rate = 16000;
  const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * rate), rate);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  return toWav(rendered.getChannelData(0), rate);
}

function toWav(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

// ── 🔊 읽기 ──
export function koreanVoices() {
  return (window.speechSynthesis?.getVoices() || []).filter((v) => /^ko/i.test(v.lang));
}

export function speak(text, voiceName) {
  const synth = window.speechSynthesis;
  if (!synth) return false;
  // 코드·기호는 빼고 읽기 좋게
  const clean = String(text)
    .replace(/```[\s\S]*?```/g, ' 코드는 화면에서 확인하세요. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/https?:\/\/\S+/g, ' 링크 ')
    .replace(/[#*_>|~\-]{1,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 700);
  if (!clean) return false;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(clean);
  const voices = synth.getVoices();
  u.voice = voices.find((v) => v.name === voiceName) || voices.find((v) => /^ko/i.test(v.lang)) || null;
  u.lang = u.voice?.lang || 'ko-KR';
  u.rate = 1.05;
  synth.speak(u);
  return true;
}

export function stopSpeaking() {
  window.speechSynthesis?.cancel();
}
