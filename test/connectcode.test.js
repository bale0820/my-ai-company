// 🔗 연결 코드 테스트: 서버(portal.sh)가 만든 코드를 프로그램이 읽는지 · 잘못된 코드 막기
const assert = require('assert'), path = require('path'), fs = require('fs'), os = require('os');
const { execFileSync } = require('child_process');
const cc = require(path.join(__dirname, '..', 'electron', 'connectcode'));
const rt = cc.decode(cc.encode({ url: 'https://portal.example.com/', token: 'x'.repeat(40), name: '테스트 "포털"' }));
assert.equal(rt.url, 'https://portal.example.com'); assert.equal(rt.token, 'x'.repeat(40)); assert.equal(rt.name, '테스트 "포털"');
assert(cc.decode('  복사한 앞뒤 글자  ' + cc.encode({ url: 'http://192.168.0.5:8080', token: 't'.repeat(20) }) + '\n').url === 'http://192.168.0.5:8080', '앞뒤 공백·글자 무시');
assert.equal(cc.decode(cc.encode({ url: 'http://1.2.3.4:8080', token: 't'.repeat(20) })).insecure, true, '인터넷 http는 경고');
assert.throws(() => cc.decode('hello'), /연결 코드가 아니에요/);
assert.throws(() => cc.decode('MYCO1-abc'), /잘렸거나/);
assert.throws(() => cc.decode(cc.encode({ url: 'ftp://x', token: 't'.repeat(20) })), /http/);
assert.throws(() => cc.decode(cc.encode({ url: 'https://x.com', token: 'short' })), /토큰/);
// 서버 portal.sh가 만든 코드와 호환 (myco-portal 저장소가 옆에 있으면)
const ps = path.join(__dirname, '..', '..', 'myco-portal', 'portal.sh');
if (fs.existsSync(ps) && process.platform !== 'win32') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-')); fs.copyFileSync(ps, path.join(d, 'portal.sh')); fs.chmodSync(path.join(d, 'portal.sh'), 0o755);
  fs.writeFileSync(path.join(d, '.env'), 'ADMIN_TOKEN=Ab-_9'.padEnd(52, 'z') + '\nPORTAL_NAME=효진 소프트\nPUBLIC_URL=https://p.example.com\n');
  const out = execFileSync(path.join(d, 'portal.sh'), ['connect'], { encoding: 'utf8' });
  const c = cc.decode(out);
  assert.equal(c.url, 'https://p.example.com'); assert.equal(c.name, '효진 소프트'); assert(c.token.startsWith('Ab-_9'));
  console.log('portal.sh 코드 호환 ok');
}
console.log('ALL OK');
