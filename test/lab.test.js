// 🧪 실험실 테스트: 진짜 Docker로 만들고·명령·파일·인터넷 끄기·초기화·삭제 + 직원 도구
// Docker가 없으면 주소 검사만 하고 건너뛴다
const assert = require('assert'), path = require('path'), fs = require('fs'), os = require('os');
const { execFileSync } = require('child_process');
const lab = require(path.join(__dirname, '..', 'electron', 'lab'));
const agent = require(path.join(__dirname, '..', 'electron', 'lab-agent'));

assert.equal(lab._checkRepoUrl('https://github.com/anomalyco/blood/').url, 'https://github.com/anomalyco/blood.git');
assert.equal(lab._checkRepoUrl('https://github.com/a-b/c.d.git').repo, 'c.d');
assert.throws(() => lab._checkRepoUrl('http://github.com/a/b'), /https/);
assert.throws(() => lab._checkRepoUrl('https://github.com/a/b; rm -rf /'), /https/);
assert.throws(() => lab._checkRepoUrl('https://evil.com/a/b'), /https/);
assert(agent._system({ image: 'ubuntu:24.04', network: false }).includes('꺼져 있음'));

let hasDocker = false;
try { execFileSync('docker', ['image', 'inspect', 'ubuntu:24.04'], { stdio: 'ignore' }); hasDocker = true; } catch {}
if (!hasDocker) { console.log('ALL OK lab (Docker 없음: 주소 검사만)'); process.exit(0); }

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-'));
const events = [];
lab.init({ dataDir, getSettings: () => ({}), bus: { emit: (e, d) => events.push([e, d]) } });

(async () => {
  assert.equal((await lab.check()).ok, true);
  const l = await lab.create({ name: '블러드 실험', image: 'ubuntu:24.04', network: false });
  try {
    let all = await lab.list();
    assert.equal(all[0].state, 'running'); assert.equal(all[0].name, '블러드 실험');

    // 명령 · 격리 확인
    let r = await lab.exec(l.id, 'pwd; id -u; echo 안녕 > hello.txt; cat hello.txt');
    assert.equal(r.code, 0); assert(r.out.includes('/work') && r.out.includes('안녕'));
    r = await lab.exec(l.id, `ls ${JSON.stringify(dataDir)} 2>&1; ls /root/.ssh 2>&1; true`);
    assert(!r.out.includes('labs.json'), '내 PC 폴더가 안 보여야 함');
    r = await lab.exec(l.id, 'exit 3');
    assert.equal(r.code, 3);
    // 인터넷 꺼짐: 네트워크 장치가 lo 뿐
    r = await lab.exec(l.id, 'ls /sys/class/net');
    assert.equal(r.out.split('\n').filter((x) => x.trim() && !x.startsWith('$')).join(','), 'lo', '인터넷 끔 = lo만');
    await lab.setNetwork(l.id, true);
    r = await lab.exec(l.id, 'ls /sys/class/net');
    assert(r.out.includes('eth0'), '인터넷 켬 = eth0 생김');
    await lab.setNetwork(l.id, false);
    r = await lab.exec(l.id, 'ls /sys/class/net');
    assert(!r.out.includes('eth0'), '다시 끔');
    await assert.rejects(lab.cloneRepo(l.id, 'https://github.com/anomalyco/blood'), /인터넷이 꺼져/);

    // 파일
    await lab.writeFile(l.id, '/work/src/a.js', 'console.log("hi")\n');
    assert.equal(await lab.readFile(l.id, '/work/src/a.js'), 'console.log("hi")\n');
    assert((await lab.listFiles(l.id)).includes('./src/a.js'));
    const src = path.join(dataDir, 'in.txt'); fs.writeFileSync(src, '넣기');
    assert.equal((await lab.importFile(l.id, src)).path, '/work/in.txt');
    const ex = await lab.exportFile(l.id, '/work/hello.txt');
    assert.equal(fs.readFileSync(ex.path, 'utf8').trim(), '안녕');

    // 끄고 켜도 /work 유지, 명령하면 자동으로 켜짐
    await lab.stop(l.id);
    assert.equal((await lab.list())[0].state, 'exited');
    r = await lab.exec(l.id, 'cat /work/hello.txt');
    assert(r.out.includes('안녕'), '꺼져 있어도 자동으로 켜고 실행');

    // 직원 도구 (사내 AI 흉내)
    let step = 0;
    const fakeChat = async ({ messages }) => {
      step++;
      if (step === 1) return { message: { content: '', tool_calls: [{ id: 'c1', function: { name: 'lab_write', arguments: JSON.stringify({ path: '/work/t.sh', content: 'echo 실험성공' }) } }, { id: 'c2', function: { name: 'lab_run', arguments: JSON.stringify({ command: 'bash t.sh' }) } }] } };
      const last = messages[messages.length - 1].content;
      assert(last.includes('실험성공') && last.includes('종료 코드: 0'));
      return { message: { content: '실험성공을 확인했어요' } };
    };
    const acts = [];
    const res = await agent.runInLab({ agent: { provider: 'local', model: 'local:x', name: 'A' }, labId: l.id, message: '해 봐', resolveProvider: (p) => p, chatTools: fakeChat, onEvent: (e) => acts.push(e.text) });
    assert.equal(res.text, '실험성공을 확인했어요');
    assert(acts.some((a) => a.includes('🧪 $ bash t.sh')));
    await assert.rejects(agent.runInLab({ agent: { provider: 'openai' }, labId: l.id, message: 'x', resolveProvider: (p) => p }), /GPT/);

    // 초기화: 파일 사라짐
    await lab.reset(l.id);
    r = await lab.exec(l.id, 'ls /work');
    assert(!r.out.includes('hello.txt'), '처음 상태로');
    assert(lab.get(l.id).history.length === 1, '기록도 초기화 (방금 명령 1개만)');
  } finally {
    await lab.remove(l.id);
  }
  const left = execFileSync('docker', ['ps', '-a', '--filter', 'label=myco-lab=1', '-q'], { encoding: 'utf8' }).trim();
  const vols = execFileSync('docker', ['volume', 'ls', '--filter', 'label=myco-lab=1', '-q'], { encoding: 'utf8' }).trim();
  assert.equal(left + vols, '', '삭제하면 컨테이너·저장 공간 모두 사라짐');
  assert.equal((await lab.list()).length, 0);
  console.log('ALL OK lab');
})().catch(async (e) => { console.error(e); process.exit(1); });
