'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const reference=require('./shader_overrides/dxbc_reference.cjs'),{bridge}=require('./shader_overrides/worker_bridge.cjs');
function source(hash){const code="from shader_overrides import shader_source;import sys;print(shader_source(sys.argv[1]))";const result=spawnSync(path.join(__dirname,'runtime/python.exe'),['-c',code,hash],{cwd:__dirname,encoding:'utf8',windowsHide:true});assert.equal(result.status,0,result.stderr);return result.stdout}
test('numbered original bytecode interpreter agrees with known foreground/background cases for both workgroups',()=>{
  for(const hash of ['0930ebb7e92e9acc','14244e342d38c1bc']){
    const assembly=fs.readFileSync(path.join(__dirname,'shader_overrides',hash+'.asm'),'utf8'),parsed=reference.parse(assembly);
    assert.equal(parsed.code.length,67);assert.equal(parsed.dimensions.reduce((a,b)=>a*b,1),1024);
    const evaluate=z=>reference.execute(parsed,{screen:[32,32],texture:resource=>resource===7?[z,0,0,1]:[.25,0,0,.75]});
    assert.deepEqual(evaluate(0).value,[Math.fround(2/1.125),Math.fround(2/1.125),-1,0]);
    assert.deepEqual(evaluate(.5).value,[Math.fround(2/.625),Math.fround(2/.625),.25,.75]);
  }
});
test('actual worker reflection and shader variant preserve multisample depth without a float proxy',()=>{
  const runtime=bridge({createShaderModule:desc=>desc}),text=source('0930ebb7e92e9acc');
  const floating=runtime.variant('0930ebb7e92e9acc',text,false),depth=runtime.variant('0930ebb7e92e9acc',text,true);
  const f=floating.info.bindings.find(b=>b.binding===39),d=depth.info.bindings.find(b=>b.binding===39);
  assert.equal(f.ms,true);assert.equal(f.sample,'unfilterable-float');assert.equal(d.ms,true);assert.equal(d.sample,'depth');assert.equal(d.dim,'2d');
  assert.ok(depth.text.includes('texture_depth_multisampled_2d'));assert.ok(!depth.text.includes('textureLoad(depth, vec2<i32>(pixel), i32(local.z)).x'));
  const packed=runtime.pack(depth.text);assert.equal(packed.pack.size,672);assert.deepEqual(Array.from(packed.pack.members,m=>m.binding),[2,10,11]);
  assert.equal(runtime.reflect(packed.text).bindings.filter(b=>b.kind==='uniform').length,1);
  assert.equal(runtime.variant('unrelated',text,true).text,text);
});
test('actual worker compute cache separates float-MS and depth-MS resource layouts and reuses each pipeline',()=>{
  let compiled=0;const device={createShaderModule:desc=>desc,createBindGroupLayout:()=>({}),createPipelineLayout:()=>({}),createComputePipeline:()=>({id:++compiled,getBindGroupLayout:()=>({})})};
  const runtime=bridge(device),hash='14244e342d38c1bc',text=source(hash),float=runtime.variant(hash,text,false),depth=runtime.variant(hash,text,true);
  const p0=runtime.pipeline({hash},float),p1=runtime.pipeline({hash},depth);assert.notEqual(p0.pl,p1.pl);assert.equal(compiled,2);
  assert.equal(runtime.pipeline({hash},float).pl,p0.pl);assert.equal(runtime.pipeline({hash},depth).pl,p1.pl);assert.equal(compiled,2);
});
test('actual generated worker fetches override index and WGSL from runtime while packs and fallback remain pinned',async()=>{
  const runtime=bridge({}),hash='0930ebb7e92e9acc',requested=[],packCode='packed source',packBytes=new TextEncoder().encode(packCode);
  const index={[hash]:{ok:true,override:'dxbc-uniform-depth-reduction-v1'},ordinary:{ok:true},packed:{ok:true,p:[0,0,packBytes.length,0]},fallback:{ok:true,p:[1,0,4,0]},_packs:[{file:'original.bin'},{file:'missing.bin'}]};
  const fetcher=async url=>{requested.push(url);if(url==='/runtime/shaders/index.json')return {ok:true,status:200,text:async()=>JSON.stringify(index)};
    if(url==='/b/pinned/shaders/original.bin')return {ok:true,status:200,arrayBuffer:async()=>packBytes.buffer};
    if(url==='/b/pinned/shaders/missing.bin')return {ok:false,status:404};
    if(url==='/runtime/shaders/'+hash+'.wgsl'||url==='/b/pinned/shaders/ordinary.wgsl'||url==='/b/pinned/shaders/fallback.wgsl')return {ok:true,status:200,text:async()=>url};
    throw Error('Unexpected shader request '+url)};
  const fetched=await runtime.fetchSources(index,fetcher,[hash,'ordinary','packed','fallback']);
  assert.equal(fetched[0].text,'/runtime/shaders/'+hash+'.wgsl');assert.equal(fetched[1].text,'/b/pinned/shaders/ordinary.wgsl');assert.equal(fetched[2].text,packCode);assert.equal(fetched[3].text,'/b/pinned/shaders/fallback.wgsl');
  assert.deepEqual(requested,['/runtime/shaders/index.json','/runtime/shaders/'+hash+'.wgsl','/b/pinned/shaders/ordinary.wgsl','/b/pinned/shaders/original.bin','/b/pinned/shaders/missing.bin','/b/pinned/shaders/fallback.wgsl']);
});
