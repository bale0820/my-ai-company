// ⚖️ 법무팀 테스트: 새 설치엔 기본으로, 예전 회사엔 한 번만 추가(고객팀 다음), 지우면 다시 안 생김, 안내 문구
const assert = require('assert'), path = require('path'), fs = require('fs'), os = require('os');
const { DEFAULT_DEPARTMENTS } = require(path.join(__dirname, '..', 'src', 'departments.js'));
const legal = DEFAULT_DEPARTMENTS.find((d) => d.id === 'legal');
assert(legal && legal.members[0].id === 'legal');
assert(/변호사가 아니/.test(legal.mission) && /CEO가 확인/.test(legal.mission) && /위험도/.test(legal.mission));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legal-'));
// 예전 버전 회사: 법무팀 없음
const old = DEFAULT_DEPARTMENTS.filter((d) => d.id !== 'legal');
fs.writeFileSync(path.join(dir, 'departments.json'), JSON.stringify(old));
fs.writeFileSync(path.join(dir, '.mig-devlocal'), '1');
const company = require(path.join(__dirname, '..', 'electron', 'company.js'));
company.init({ companyDir: dir, settingsGetter: () => ({}) });
let ids = company.listDepartments().map((d) => d.id);
assert(ids.includes('legal'), '예전 회사에 법무팀 추가');
assert.equal(ids[ids.indexOf('customer') + 1], 'legal', '고객팀 바로 다음');
assert(company.findAgent('legal'), '법무팀장 직원');
assert(fs.existsSync(path.join(dir, '.mig-legal')));

// CEO가 법무팀을 지우면 다시 안 생김
const saved = JSON.parse(fs.readFileSync(path.join(dir, 'departments.json'), 'utf8')).filter((d) => d.id !== 'legal');
fs.writeFileSync(path.join(dir, 'departments.json'), JSON.stringify(saved));
company.init({ companyDir: dir, settingsGetter: () => ({}) });
ids = company.listDepartments().map((d) => d.id);
assert(!ids.includes('legal'), '지운 건 다시 안 넣음');
console.log('ALL OK legal');
process.exit(0);
