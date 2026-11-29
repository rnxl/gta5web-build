const {test}=require('node:test'),assert=require('node:assert/strict');
const {create:access}=require('./static-runtime/script-globals.js');
const {create,rows}=require('./static-runtime/story-properties.js');
test('pinned global lookup validates groups, allocation lengths and 64-bit buffer bounds',()=>{
  const memory={buffer:new SharedArrayBuffer(4096)},v=new DataView(memory.buffer),g=access(memory,{pointerTable:0,lengthTable:512});
  v.setBigUint64(0,1024n,true);v.setUint32(512,4,true);g.write(3,42);assert.equal(g.read(3),42);assert.equal(v.getInt32(1048,true),42);
  assert.throws(()=>g.write(4,1),/not initialized/);assert.throws(()=>g.read(-1),/Invalid/);assert.throws(()=>g.read(16777216),/Invalid/);
  v.setBigUint64(0,2n**60n,true);assert.throws(()=>g.read(0),/not initialized/);
});
function fixture(){
  const values=new Map([[147630,16],[121193,16],[129949,1],[155475,36]]),stats=new Map(),writes=[];
  for(let i=12;i<24;i++)values.set(155476+i,8);
  rows.forEach((r,i)=>{values.set(147631+4*i,145);values.set(147633+4*i,8);values.set(121194+i,0);stats.set('PROP_BOUGHT_'+r[1],false)});
  const memory={buffer:new SharedArrayBuffer(1024)},view=new DataView(memory.buffer);
  const globals={read:i=>{if(!values.has(i))throw Error('Unexpected global read');return values.get(i)},write:(i,n)=>{writes.push(i);values.set(i,n)}};
  const ex={trainer_stat_get_bool:(h,p)=>{view.setInt32(Number(p),stats.get(h)?1:0,true);return 1},trainer_stat_bool:(h,n)=>stats.set(h,!!n)};
  return {api:create({globals,ex,memory,intPtr:0n,hash:s=>s}),values,stats,writes,ex};
}
test('business ownership preserves existing owners, selects valid new owners and keeps unrelated flags',()=>{
  const f=fixture();f.values.set(147631+8*4,2);const r=f.api.grant();assert.equal(r.owned,16);assert.equal(r.stats,16);assert.equal(r.controllerOwned,0);
  assert.equal(f.values.get(147631),1);assert.equal(f.values.get(147631+2*4),2);assert.equal(f.values.get(147631+5*4),0);assert.equal(f.values.get(147631+8*4),2);assert.equal(f.values.get(147631+3*4),1);
  assert.equal(f.values.get(147633),11);assert.equal(f.writes.some(i=>i>=121194&&i<121210),false);assert.equal(r.storageOwned,12);assert.equal(f.values.get(155488),40);
});
test('independent controller blip flags are observed without being manufactured by the trainer',()=>{
  const f=fixture();f.api.grant();rows.forEach((_,i)=>f.values.set(121194+i,32));assert.equal(f.api.inspect().controllerOwned,15);
});
test('undo restores owners, purchase flags and preexisting stat values',()=>{
  const f=fixture();f.stats.set('PROP_BOUGHT_GOLF',true);f.api.grant();f.api.grant();const r=f.api.undo();assert.equal(r.owned,0);assert.equal(r.stats,1);assert.equal(r.storageOwned,0);assert.equal(r.canUndo,false);assert.equal(f.values.get(147633),8);assert.throws(()=>f.api.undo(),/No property changes/);
});
test('uninitialized or unfamiliar property tables fail before mutation',()=>{
  for(const [index,value]of [[147630,15],[121193,0],[147631,999],[129949,145],[155475,23]]){const f=fixture();f.values.set(index,value);assert.throws(()=>f.api.grant());assert.equal(f.writes.length,0)}
});
test('a rejected stat write rolls back the entire property transaction',()=>{
  const f=fixture();let calls=0;f.ex.trainer_stat_bool=(h,n)=>{if(++calls===4)return;f.stats.set(h,!!n)};assert.throws(()=>f.api.grant(),/did not retain/);assert.equal(f.api.inspect().owned,0);assert.equal(f.api.inspect().stats,0);
});
