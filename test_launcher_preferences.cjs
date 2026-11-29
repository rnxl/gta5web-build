const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const performancePolicy=require('./static-runtime/game-performance.js');
const page=fs.readFileSync('static-runtime/index.html','utf8');
const launch=page.slice(page.indexOf('function launch(){'),page.indexOf('prepare().catch'));
function execute(search,saved={},memory=8){let next;const context={URLSearchParams,navigator:{deviceMemory:memory},StandalonePerformance:performancePolicy,localStorage:{getItem:k=>saved[k]??null},location:{search,replace:url=>next=url}};vm.runInNewContext(launch+'\nlaunch();',context);return new URL(next,'http://localhost:8080');}
test('actual launcher preserves silence and upgrades an old undersized Smooth URL',()=>{
  const next=execute('?profile=smooth&rscmb=384&muted=1&mode=sandbox&unknown=discard');
  assert.equal(next.pathname,'/play.html');assert.equal(next.searchParams.get('muted'),'1');assert.equal(next.searchParams.get('rscmb'),'512');assert.equal(next.searchParams.get('mode'),'sandbox');assert.equal(next.searchParams.has('unknown'),false);
});
test('fresh memory-constrained devices choose Smooth while explicit and saved presets remain authoritative',()=>{
  const automatic=execute('',{},4).searchParams;assert.equal(automatic.get('profile'),'smooth');assert.equal(automatic.get('res'),'960x540');assert.equal(automatic.get('fps'),'30');assert.equal(automatic.get('rscmb'),'512');
  assert.equal(execute('',{'gta5web-profile':'quality'},4).searchParams.get('rscmb'),'768');
  assert.equal(execute('?profile=balanced',{},4).searchParams.get('profile'),'balanced');
  assert.equal(execute('',{'gta5web-profile':'unknown'},4).searchParams.get('profile'),'smooth');
});
