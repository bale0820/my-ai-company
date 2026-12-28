// 🔀 PR 엔진 테스트: 합치기 · 3-way · 충돌 · 최신으로 맞추기 · 검사 실패 · 비밀값 (node test/pr-engine.test.js)
const fs=require('fs'),path=require('path'),assert=require('assert');
const R=require('path').join(__dirname,'..','electron')+'/';
const root=require('path').join(require('os').tmpdir(),'myco-pr-test'); fs.rmSync(root,{recursive:true,force:true});
const company=root+'/co', projects=company+'/projects', P=projects+'/shop'; fs.mkdirSync(P+'/src',{recursive:true}); fs.mkdirSync(P+'/node_modules/x',{recursive:true});
fs.writeFileSync(P+'/src/a.js','line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\n');
fs.writeFileSync(P+'/src/b.js','b1\n'); fs.writeFileSync(P+'/node_modules/x/i.js','x');
fs.writeFileSync(P+'/package.json',JSON.stringify({name:'shop',scripts:{test:'node -e "process.exit(require(\'fs\').existsSync(\'src/fail\')?1:0)"'}}));
const versions=require(R+'versions'); versions.init(company);
const pr=require(R+'pr'); const evs=[];
pr.init({companyDir:company,projectsDir:()=>projects,versions,bus:{emit:(e)=>evs.push(e)},secretRules:require(R+'secscan').SECRET_RULES,npmRunner:()=>({cmd:'npm',args:[]}),buildEnv:()=>process.env});
(async()=>{
 const p=await pr.start('shop',{agentId:'dev',title:'결제 추가'});
 assert(fs.lstatSync(p.dir+'/node_modules').isSymbolicLink(),'junction');
 // PR edits
 fs.writeFileSync(p.dir+'/src/a.js','line1 PR\nline2\nline3\nline4\nline5\nline6\nline7\nline8\n');
 fs.writeFileSync(p.dir+'/src/pay.js','pay\n'); fs.rmSync(p.dir+'/src/b.js');
 let s=await pr.afterWork(p.id); assert.equal(s.files.length,3); console.log('files',s.files.map(f=>f.kind+f.path).join(' '));
 const d=await pr.diff(p.id); assert(d.files.find(f=>f.path==='src/a.js').patch.includes('+line1 PR'));
 // main changes elsewhere meanwhile (non-overlapping)
 fs.writeFileSync(P+'/src/a.js','line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8 MAIN\n');
 let c=await pr.runChecks(p.id); console.log('checks',c.checks.state,c.checks.items.map(i=>i.id+':'+i.ok).join(' ')); assert.equal(c.checks.state,'pass');
 let m=await pr.merge(p.id); assert(m.ok,JSON.stringify(m));
 const a=fs.readFileSync(P+'/src/a.js','utf8'); assert(a.includes('line1 PR')&&a.includes('line8 MAIN'),a);
 assert(!fs.existsSync(P+'/src/b.js')&&fs.existsSync(P+'/src/pay.js')&&fs.existsSync(P+'/node_modules/x/i.js'),'files/node_modules kept');
 assert(!fs.existsSync(p.dir),'branch removed'); console.log('merge1 ok');
 // conflict case
 const p2=await pr.start('shop',{agentId:'dev',title:'수정2'});
 fs.writeFileSync(p2.dir+'/src/a.js',a.replace('line4','line4 PR2'));
 fs.writeFileSync(p2.dir+'/src/fail','x'); // makes test fail
 await pr.afterWork(p2.id);
 fs.writeFileSync(P+'/src/a.js',a.replace('line4','line4 MAIN2'));
 c=await pr.runChecks(p2.id); assert.equal(c.checks.state,'fail');
 m=await pr.merge(p2.id); assert.equal(m.code,'CHECKS');
 m=await pr.merge(p2.id,{force:true}); assert.equal(m.code,'CONFLICT'); assert.deepEqual(m.conflicts,['src/a.js']);
 assert(fs.readFileSync(P+'/src/a.js','utf8').includes('MAIN2'),'main untouched');
 const u=await pr.updateFromMain(p2.id); assert.deepEqual(u.conflicts,['src/a.js']);
 m=await pr.merge(p2.id,{force:true}); assert.equal(m.code,'MARKERS');
 // agent resolves
 fs.writeFileSync(p2.dir+'/src/a.js',a.replace('line4','line4 BOTH')); fs.rmSync(p2.dir+'/src/fail');
 await pr.afterWork(p2.id); c=await pr.runChecks(p2.id); assert.equal(c.checks.state,'pass');
 m=await pr.merge(p2.id); assert(m.ok,JSON.stringify(m)); assert(fs.readFileSync(P+'/src/a.js','utf8').includes('line4 BOTH'));
 console.log('conflict flow ok');
 // secret
 const p3=await pr.start('shop',{agentId:'qa'}); fs.writeFileSync(p3.dir+'/k.js','const k="sk-ant-'+'a'.repeat(30)+'"'); await pr.afterWork(p3.id);
 c=await pr.runChecks(p3.id); assert.equal(c.checks.items[0].ok,false); await pr.close(p3.id); assert(!fs.existsSync(p3.dir));
 assert(pr.byBranchName('shop#PR3')===null); console.log('list',pr.list('shop').map(x=>x.n+x.status).join(','));
 console.log('ALL OK');
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
