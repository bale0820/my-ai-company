// 🔒 안전한 zip 풀기 테스트: 정상 · 폴더 밖 경로 · 절대 경로 · 심볼릭 링크 · 같은 이름 두 번 · 압축 폭탄 · SUID 비트
const assert = require('assert'), path = require('path'), fs = require('fs'), os = require('os');
const sz = require(path.join(__dirname, '..', 'electron', 'safezip'));
const Z = (n) => path.join(__dirname, 'fixtures', 'zips', n);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sz-'));

assert.equal(sz._safeTarget('/a/b', '../x'), null);
assert.equal(sz._safeTarget('/a/b', 'C:/x'), null);
assert.equal(sz._safeTarget('/a/b', 'x/../../y'), null);
assert(sz._safeTarget('/a/b', 'x/y.txt').endsWith(path.join('b', 'x', 'y.txt')));

// 정상 + SUID 비트는 버리고 실행 권한만
let d = tmp();
let r = sz.extract(Z('ok.zip'), d);
assert.equal(r.files, 2);
assert.equal(fs.readFileSync(path.join(d, 'app', 'readme.txt'), 'utf8'), 'hello');
if (process.platform !== 'win32') {
  const mode = fs.statSync(path.join(d, 'app', 'run.sh')).mode & 0o7777;
  assert.equal(mode & 0o4000, 0, 'SUID 비트 버림'); assert(mode & 0o100, '실행 권한은 유지');
}

// 폴더 밖 · 절대 경로 → 아무것도 안 풂
d = tmp();
assert.throws(() => sz.extract(Z('slip.zip'), path.join(d, 'out')), /폴더 밖/);
assert(!fs.existsSync(path.join(d, 'evil.txt')));
assert.throws(() => sz.extract(Z('abs.zip'), path.join(d, 'out')), /폴더 밖/);

// 심볼릭 링크 항목은 만들지 않음
d = tmp();
r = sz.extract(Z('link.zip'), d);
assert.deepEqual(r.skipped, ['passwd']);
assert(!fs.existsSync(path.join(d, 'passwd')));
// 이미 있는 링크를 따라 덮어쓰지 않음
if (process.platform !== 'win32') {
  d = tmp();
  const victim = path.join(tmp(), 'victim.txt'); fs.writeFileSync(victim, 'original');
  fs.symlinkSync(victim, path.join(d, 'good.txt'));
  sz.extract(Z('link.zip'), d);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'original', '링크 너머 파일은 그대로');
  assert(!fs.lstatSync(path.join(d, 'good.txt')).isSymbolicLink());
}

// 같은 이름 두 번
assert.throws(() => sz.extract(Z('dup.zip'), tmp()), /두 번/);

// 압축 폭탄: 실제로 푼 크기로 막음
assert.throws(() => sz.extract(Z('bomb.zip'), tmp(), { maxFileBytes: 10 * 1024 * 1024 }), /너무 커요/);
assert.throws(() => sz.extract(Z('bomb.zip'), tmp(), { maxTotalBytes: 10 * 1024 * 1024 }), /너무 커요/);
// 항목 수 제한
assert.throws(() => sz.extract(Z('ok.zip'), tmp(), { maxEntries: 1 }), /항목이 너무/);

// 문서 안 파일 읽기 제한
const zip = sz.open(Z('bomb.zip'));
assert.throws(() => sz.readEntry(zip, 'big.bin', 1024), /너무 커요/);
assert.equal(sz.readEntry(zip, 'none.xml'), null);
assert.throws(() => sz.open(Buffer.from('not a zip')), /열지 못했어요/);
console.log('ALL OK safezip');
