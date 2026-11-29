const {test}=require('node:test'),assert=require('node:assert/strict');
const {configure,select,presentationGuard}=require('./static-runtime/game-performance.js');
test('unfinished shader frames hold the last image until a complete frame is available',()=>{
  const g=presentationGuard();assert.equal(g.accept(0),true);assert.equal(g.accept(8),false);assert.equal(g.accept(12),false);assert.equal(g.accept(12),true);assert.equal(g.held,2);
});
test('complete frames including intentional dark transitions are never filtered by brightness',()=>{
  const g=presentationGuard();for(let i=0;i<100;i++)assert.equal(g.accept(0),true);assert.equal(g.held,0);
});
test('the compatibility guard never accepts an incomplete frame because time elapsed or compilation stopped',()=>{
  const g=presentationGuard();assert.equal(g.accept(1,2,0),false);assert.equal(g.accept(2,2,500),false);assert.equal(g.accept(3,2,750),false);assert.equal(g.accept(4,2,1000),false);
  assert.equal(g.accept(5,0,1100),false);assert.equal(g.accept(5,0,1200),true);
});
test('balanced uses a fixed back buffer, conservative worker pool and bounded streaming heap',()=>{
  const q=configure(new URLSearchParams(),{deviceMemory:8,hardwareConcurrency:12});assert.equal(q.get('cores'),'2');assert.equal(q.get('res'),'1280x720');assert.equal(q.get('rscmb'),'512');assert.equal(q.get('iomb'),'128');assert.equal(q.get('fixed'),'1');
});
test('small-memory devices retain the minimum coherent world working set',()=>{
  const q=configure(new URLSearchParams(),{deviceMemory:4,hardwareConcurrency:8});assert.equal(q.get('cores'),'2');assert.equal(q.get('rscmb'),'512');
});
test('old Smooth URLs and invalid budgets cannot starve streamed map geometry',()=>{
  for(const value of ['384','0','-1','NaN','Infinity','']){
    const q=configure(new URLSearchParams('profile=smooth&rscmb='+value),{deviceMemory:4});assert.equal(q.get('rscmb'),'512');assert.equal(q.get('res'),'960x540');
  }
  assert.equal(configure(new URLSearchParams('profile=quality'),{deviceMemory:4}).get('rscmb'),'768');
  assert.equal(configure(new URLSearchParams('rscmb=1024'),{deviceMemory:8}).get('rscmb'),'1024');
});
test('profile changes remove previous rendering overrides but retain mode',()=>{
  const q=select(new URLSearchParams('mode=story&res=400x300&low=0&fps=0&cores=2'),'smooth');configure(q,{deviceMemory:8});assert.equal(q.get('res'),'960x540');assert.equal(q.get('fps'),'30');assert.equal(q.get('mode'),'story');
});
