// 🔒 안전한 zip 풀기: 인터넷에서 받은 zip·사용자가 넣은 xlsx/docx를 믿지 않는다
//   - 폴더 밖으로 나가는 경로(../, 절대 경로, 드라이브 문자) 거부 (zip slip)
//   - 심볼릭 링크 항목은 만들지 않음 (링크를 따라 다른 파일을 덮어쓰는 공격 차단)
//   - 같은 이름이 두 번 나오면 거부 (검사한 것과 풀리는 것이 달라지는 공격 차단)
//   - 항목 수·한 파일 크기·전체 크기 제한, 선언 크기가 아니라 실제로 푼 크기로 검사 (압축 폭탄)
//   - SUID/SGID 같은 권한 비트는 버리고 실행 권한만 남김
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const DEFAULTS = { maxEntries: 20000, maxFileBytes: 2 * 1024 ** 3, maxTotalBytes: 6 * 1024 ** 3 };
const S_IFMT = 0o170000, S_IFLNK = 0o120000;

function unixMode(e) { return (e.header && typeof e.header.attr === 'number' ? e.header.attr >>> 16 : 0) & 0xffff; }
function isSymlink(e) { return (unixMode(e) & S_IFMT) === S_IFLNK; }

function safeTarget(dir, name) {
  const n = String(name).replace(/\\/g, '/');
  if (!n || n.includes('\0') || n.startsWith('/') || /^[a-zA-Z]:/.test(n) || n.split('/').includes('..')) return null;
  const root = path.resolve(dir);
  const target = path.resolve(root, n);
  return target === root || target.startsWith(root + path.sep) ? target : null;
}

function open(src) {
  try { return new AdmZip(src); } catch (err) { throw new Error('압축 파일을 열지 못했어요: ' + err.message); }
}

// 검사만: 문제 있으면 이유를 던진다
function inspect(zip, dir, opt = {}) {
  const o = { ...DEFAULTS, ...opt };
  let entries;
  try { entries = zip.getEntries(); } catch (err) {
    if (/Duplicate entry/i.test(err.message)) throw new Error('압축 파일에 같은 이름이 두 번 들어 있어요');
    throw new Error('압축 파일이 이상해요: ' + err.message);
  }
  if (entries.length > o.maxEntries) throw new Error(`압축 파일 항목이 너무 많아요 (${entries.length}개)`);
  const seen = new Set();
  for (const e of entries) {
    const target = safeTarget(dir, e.entryName);
    if (!target) throw new Error(`압축 파일에 폴더 밖을 가리키는 경로가 있어요: ${e.entryName}`);
    const key = process.platform === 'win32' ? target.toLowerCase() : target;
    if (seen.has(key)) throw new Error(`압축 파일에 같은 이름이 두 번 들어 있어요: ${e.entryName}`);
    seen.add(key);
  }
  return entries;
}

// 풀기
function extract(src, dir, opt = {}) {
  const o = { ...DEFAULTS, ...opt };
  const zip = open(src);
  const entries = inspect(zip, dir, o);
  fs.mkdirSync(dir, { recursive: true });
  let total = 0;
  const skipped = [];
  for (const e of entries) {
    const target = safeTarget(dir, e.entryName);
    if (e.isDirectory) { fs.mkdirSync(target, { recursive: true }); continue; }
    if (isSymlink(e)) { skipped.push(e.entryName); continue; }
    if (Number(e.header?.size) > o.maxFileBytes) throw new Error(`압축 안 파일이 너무 커요: ${e.entryName}`);
    const data = e.getData(); // 실제로 푼 크기로 다시 검사
    if (data.length > o.maxFileBytes) throw new Error(`압축 안 파일이 너무 커요: ${e.entryName}`);
    total += data.length;
    if (total > o.maxTotalBytes) throw new Error('압축을 풀면 너무 커요 (압축 폭탄일 수 있어요)');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    // 이미 있는 링크를 따라가 덮어쓰지 않게 먼저 지운다
    try { if (fs.lstatSync(target).isSymbolicLink()) fs.unlinkSync(target); } catch {}
    const exec = unixMode(e) & 0o111 ? 0o755 : 0o644; // SUID/SGID/sticky 버림
    fs.writeFileSync(target, data, { mode: exec });
    try { fs.chmodSync(target, exec); } catch {}
  }
  return { files: entries.filter((e) => !e.isDirectory).length - skipped.length, skipped };
}

// xlsx/docx 안의 파일 하나 읽기 (크기 제한)
function readEntry(zip, name, maxBytes = 256 * 1024 * 1024) {
  const e = zip.getEntry(name);
  if (!e) return null;
  if (Number(e.header?.size) > maxBytes) throw new Error(`문서 안 내용이 너무 커요: ${name}`);
  const data = e.getData();
  if (data.length > maxBytes) throw new Error(`문서 안 내용이 너무 커요: ${name}`);
  return data;
}

module.exports = { extract, inspect, open, readEntry, _safeTarget: safeTarget, _isSymlink: isSymlink, DEFAULTS };
