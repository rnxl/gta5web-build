/* Native GPU checks for the exact opt-in published-frame probe. */
'use strict';
const assert=require('node:assert/strict');
const {createProbe,statistics,WIDTH,HEIGHT}=require('./static-runtime/gpu-frame-capture.js');
async function verifyFrameCapture(device){
  const probe=createProbe({device}),checks=[],textures=[];
  device.pushErrorScope('validation');
  for(const format of ['rgba8unorm','bgra8unorm']){
    const width=64,height=36,rgba=new Uint8Array(width*height*4),raw=new Uint8Array(rgba.length);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const at=(y*width+x)*4;rgba.set([x*3,y*5,(x+y)*2,255],at);
      raw.set(format.startsWith('bgra')?[rgba[at+2],rgba[at+1],rgba[at],255]:rgba.subarray(at,at+4),at);
    }
    const texture=device.createTexture({size:[width,height],format,usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});textures.push(texture);
    device.queue.writeTexture({texture},raw,{bytesPerRow:width*4},[width,height]);
    const output=await probe.capture({texture});
    for(let y=0;y<HEIGHT;y++)for(let x=0;x<WIDTH;x++){
      const source=((y*2+1)*width+x*2+1)*4,target=(y*WIDTH+x)*4;
      assert.deepEqual([...output.slice(target,target+4)],[...rgba.slice(source,source+4)],format+' downsample sample '+x+'/'+y);
    }
    checks.push(format+' 32×18 pixel outputs match CPU centre-sample expectation');
  }
  const black=device.createTexture({size:[1,1],format:'rgba8unorm',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});textures.push(black);device.queue.writeTexture({texture:black},new Uint8Array([0,0,0,255]),{bytesPerRow:4},[1,1]);
  const sample=statistics(await probe.capture({texture:black}));assert.equal(sample.brightness,0);assert.equal(sample.maxChannel,0);assert.equal(sample.nearBlackFraction,1);assert.equal(sample.isNearBlack,true);checks.push('Black GPU image measures zero brightness and 100% near-black samples');
  const concurrent=[probe.capture({texture:black}),probe.capture({texture:black}),probe.capture({texture:black})];
  assert.equal(probe.capture({texture:black}),null,'Fourth concurrent readback is dropped instead of allocating another slot');
  const outputs=await Promise.all(concurrent);assert.ok(outputs.every(bytes=>statistics(bytes).isNearBlack));assert.equal(probe.snapshot().slots,3);checks.push('Three real GPU readbacks complete; a fourth simultaneous request is explicitly dropped');
  assert.equal(await device.popErrorScope(),null,'Frame recorder produces no GPU validation errors');
  const memory=probe.snapshot();assert.ok(memory.bytes<=3*WIDTH*HEIGHT*4*2);probe.destroy();textures.forEach(t=>t.destroy());
  return {evidence:'exercised: exact recorder WGSL and asynchronous mapped GPU readback',checks,maxInFlight:memory.maxInFlight,allocatedBytes:memory.bytes};
}
module.exports=verifyFrameCapture;
if(require.main===module){
  const {create,globals}=require(process.env.WEBGPU_MODULE||'./work/gpu-verification/node_modules/webgpu');Object.assign(globalThis,globals);
  const gpu=create(['backend=d3d12']);(async()=>{const adapter=await gpu.requestAdapter();assert(adapter,'WebGPU adapter required');const device=await adapter.requestDevice();try{console.log(JSON.stringify(await verifyFrameCapture(device),null,2))}finally{device.destroy()}})().catch(error=>{console.error(error);process.exitCode=1});
}
