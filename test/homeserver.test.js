// 🏠 집 PC 서버 버튼 설치 테스트: WSL 명령을 이 리눅스에서 대신 실행해서 흐름 확인
const assert = require('assert'), path = require('path'), fs = require('fs'), os = require('os');
const { spawnSync } = require('child_process');
const hs = require(path.join(__dirname, '..', 'electron', 'homeserver'));

// 도우미
assert.equal(hs._wslPath('C:\\Program Files\\My AI Company\\resources\\app.asar.unpacked\\portal'), '/mnt/c/Program Files/My AI Company/resources/app.asar.unpacked/portal');
assert.equal(hs._pickDistro(['docker-desktop', 'Debian', 'Ubuntu-24.04']), 'Ubuntu-24.04');
assert.equal(hs._pickDistro(['docker-desktop']), '');
assert.equal(hs._parseCode('\x1b[1m🔗 연결 코드\x1b[0m\n  MYCO1-eyJ2IjoxLCJ1Ijo_x-y\n'), 'MYCO1-eyJ2IjoxLCJ1Ijo_x-y');
assert.equal(hs._parsePowerIndex('    Current AC Power Setting Index: 0x00000000\n    Current DC Power Setting Index: 0x00000384'), 0);
assert.equal(hs._parsePowerIndex('    현재 AC 전원 설정 인덱스: 0x00000708'), 1800);
assert.equal(hs._decodeOut(Buffer.from('Ubuntu\r\n', 'utf16le')), 'Ubuntu\r\n');

// 설치 흐름: wsl.exe 를 흉내 (bash 스크립트는 진짜로 실행, portal.sh 는 가짜)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-'));
const portalDir = path.join(tmp, 'app', 'portal');
fs.mkdirSync(path.join(portalDir, 'public'), { recursive: true });
fs.mkdirSync(path.join(portalDir, 'node_modules', 'x'), { recursive: true });
fs.writeFileSync(path.join(portalDir, 'server.js'), '// server');
fs.writeFileSync(path.join(portalDir, 'public', 'index.html'), 'hi');
fs.writeFileSync(path.join(portalDir, '.env'), 'ADMIN_TOKEN=secret-dev');
const code = 'MYCO1-' + Buffer.from(JSON.stringify({ v: 1, u: 'http://192.168.0.7:8080', t: 'T'.repeat(48), n: '효진 포털' })).toString('base64url');
// 가짜 portal.sh (윈도우 줄바꿈으로 저장 → 복사 때 고쳐지는지 확인)
fs.writeFileSync(path.join(portalDir, 'portal.sh'), `#!/usr/bin/env bash\r\necho "args=$*" name="$PORTAL_NAME"\r\ncase "$1" in install) printf 'ADMIN_TOKEN=x\\n' > .env; echo "🔗 연결 코드"; echo "  ${code}";; connect|tunnel) echo "  ${code}";; esac\r\n`);
const installDir = path.join(tmp, 'opt', 'myco-portal');
const calls = [];
let dockerOk = true, systemd = true;
const runner = async (cmd, args, { onData }) => {
  calls.push([cmd, ...args].join(' '));
  if (cmd === 'wsl.exe' && args[0] === '-l') return { code: 0, out: 'docker-desktop\nUbuntu\n' };
  if (cmd === 'wsl.exe' && args[0] === '--terminate') { systemd = true; return { code: 0, out: '' }; }
  if (cmd === 'wsl.exe') {
    let script = args[args.length - 1].replaceAll(hs._wslPath(portalDir), portalDir);
    if (/docker info/.test(script) && !/portal\.sh/.test(script)) {
      const r = spawnSync('bash', ['-c', script.replace(/^ps -p 1[^;]*;/, '').replace(/docker info >\/dev\/null 2>&1/g, dockerOk ? 'true' : 'false').replace(/curl -fsS[^;]*api\/health[^;]*;/, (fs.existsSync(path.join(installDir, '.env')) ? 'echo RUNNING;' : ''))], { encoding: 'utf8' });
      return { code: r.status, out: (systemd ? 'systemd\n' : 'init\n') + r.stdout };
    }
    if (/^ps -p 1/.test(script)) return { code: 0, out: systemd ? 'systemd\n' : 'init\n' };
    const r = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
    onData?.(r.stdout + r.stderr);
    return { code: r.status, out: r.stdout + r.stderr };
  }
  if (cmd === 'powercfg') return { code: 0, out: '    Current AC Power Setting Index: 0x00000708\n' };
  return { code: 0, out: '' };
};
const settings = {};
let applied = null, loginOn = false;
hs.init({
  platform: 'win32', portalDir, installDir, runner, waitMs: 1,
  getSettings: () => settings, setSettings: (p) => Object.assign(settings, p),
  applyCode: async (c, url) => (applied = { c, url, ok: true }),
  app: { getLoginItemSettings: () => ({ openAtLogin: loginOn }), setLoginItemSettings: ({ openAtLogin }) => { loginOn = openAtLogin; } },
  bus: { emit() {} },
});

(async () => {
  let c = await hs.check();
  assert.equal(c.distro, 'Ubuntu'); assert.equal(c.docker, 'ok'); assert.equal(c.installed, false); assert.equal(c.sleepOff, false);

  // Docker 없음 + systemd 꺼짐 → systemd 켜고 설치
  dockerOk = false; systemd = false;
  const r = await hs.install({ name: "효진's 포털" });
  assert.equal(r.code, code);
  assert.deepEqual(applied, { c: code, url: 'http://localhost:8080', ok: true }, '이 PC는 localhost로 자동 연결');
  assert(calls.some((x) => x.startsWith('wsl.exe --terminate Ubuntu')), 'systemd 켠 뒤 WSL 재시작');
  assert(fs.existsSync(path.join(installDir, 'server.js')) && fs.existsSync(path.join(installDir, 'public', 'index.html')), '서버 파일 복사');
  assert(!fs.existsSync(path.join(installDir, 'node_modules')), 'node_modules 는 복사 안 함');
  assert(!fs.readFileSync(path.join(installDir, '.env'), 'utf8').includes('secret-dev'), '개발용 .env 는 복사 안 함');
  assert(!fs.readFileSync(path.join(installDir, 'portal.sh'), 'utf8').includes('\r'), 'CRLF 고침');
  assert(hs.logs().some((l) => l.includes("name=효진's 포털")), '이름(따옴표 포함) 전달');
  assert.equal(settings.homeDistro, 'Ubuntu');
  hs.stopAll();

  // 다시 확인: 설치됨 · 켜짐
  dockerOk = true;
  c = await hs.check();
  assert.equal(c.installed, true); assert.equal(c.running, true);

  // 업데이트: 설정(.env)은 그대로
  fs.writeFileSync(path.join(portalDir, 'server.js'), '// v2');
  await hs.update();
  assert.equal(fs.readFileSync(path.join(installDir, 'server.js'), 'utf8'), '// v2');
  assert.equal(fs.readFileSync(path.join(installDir, '.env'), 'utf8'), 'ADMIN_TOKEN=x\n', '업데이트해도 설정 유지');

  // 인터넷 공개 / 코드 다시 보기
  assert.equal((await hs.tunnel()).code, code);
  assert.equal((await hs.connectCode()).code, code);

  // 부수 설정
  await hs.setSleepOff(true);
  assert(calls.includes('powercfg /change standby-timeout-ac 0') && calls.includes('powercfg /change hibernate-timeout-ac 0'));
  hs.setAutoStart(true); assert.equal(loginOn, true);

  // 동시에 두 번 누르면 막기
  const p1 = hs.connectCode();
  await assert.rejects(hs.connectCode(), /끝난 뒤에/);
  await p1;

  // Windows가 아니면 설치 안 함
  hs.init({ platform: 'linux', getSettings: () => ({}), runner });
  await assert.rejects(hs.install(), /Windows에서만/);
  console.log('ALL OK homeserver');
})().catch((e) => { console.error(e); process.exit(1); });
