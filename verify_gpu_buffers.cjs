/* Native GPU execution of the exact generated worker upload/copy functions. */
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const health=require('./static-runtime/gpu-health.js');
async function verifyBuffers(device){
  const source=fs.readFileSync(require('node:path').join(__dirname,'standalone/runtime/wgpu_worker.js'),'utf8');
  function extract(start,end){const a=source.indexOf(start),b=source.indexOf(end,a);assert(a>=0&&b>a,'Generated GPU adapter is required');return source.slice(a,b)}
  let encoder=null;
  const retired=[],used=new Set(),objects=new Map();
  const context={device,StandaloneGPUHealth:health,GPUBufferUsage,Uint8Array,Uint32Array,Math,Number,RangeError,
    objs:objects,u8:new Uint8Array(64),debugDraw:false,usedInEncoder:used,relocOld:retired,
    hangCur:{bufB:0},gpuWrites:0,endPass(){},getEncoder(){return encoder||=device.createCommandEncoder()},
    flush(){if(encoder){device.queue.submit([encoder.finish()]);encoder=null}for(const b of retired.splice(0))b.destroy();used.clear()}};
  vm.createContext(context);
  vm.runInContext(extract('let standaloneBytePatchPipeline=','function uploadTexture(')+
    extract('let standaloneByteCopyPipeline=','function copyRegion(')+
    '\nglobalThis.bufferVerification={uploadBuffer,copyBufferBytes};',context);
  async function read(buffer,size){
    context.flush();const rb=device.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
    const e=device.createCommandEncoder();e.copyBufferToBuffer(buffer,0,rb,0,size);device.queue.submit([e.finish()]);
    await rb.mapAsync(GPUMapMode.READ);const bytes=new Uint8Array(rb.getMappedRange()).slice();rb.unmap();rb.destroy();return bytes;
  }
  function buffer(size){return device.createBuffer({size,usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST})}
  function equal(actual,expected,label){assert.equal(Buffer.compare(Buffer.from(actual),Buffer.from(expected)),0,label)}
  device.pushErrorScope('validation');
  const target=buffer(64),initial=Uint8Array.from({length:64},(_,i)=>i+30);
  const object={gpu:target,base:16,size:32};objects.set(1,object);
  let uploads=0,copies=0;
  for(let offset=0;offset<8;offset++)for(let count=1;count<=12;count++){
    device.queue.writeBuffer(target,0,initial);context.u8=Uint8Array.from({length:64},(_,i)=>190-i);
    const expected=initial.slice();expected.set(context.u8.subarray(0,count),16+offset);
    context.bufferVerification.uploadBuffer(1,offset,count,0,false);
    equal(await read(target,64),expected,'Partial upload preserves adjacent bytes: '+offset+'/'+count);uploads++;
  }
  const other=buffer(64),src={gpu:other,base:8,size:40};
  for(let sourceOffset=0;sourceOffset<4;sourceOffset++)for(let destinationOffset=0;destinationOffset<4;destinationOffset++)for(const count of [1,3,4,7,12]){
    const from=Uint8Array.from({length:64},(_,i)=>255-i);device.queue.writeBuffer(other,0,from);device.queue.writeBuffer(target,0,initial);
    const expected=initial.slice();expected.set(from.subarray(8+sourceOffset,8+sourceOffset+count),16+destinationOffset);
    context.bufferVerification.copyBufferBytes(src,sourceOffset,object,destinationOffset,count);
    equal(await read(target,64),expected,'Unaligned copy preserves destination neighbors');copies++;
  }
  for(const [sourceOffset,destinationOffset,count] of [[0,1,25],[1,0,25],[2,5,21],[5,2,21],[3,3,17]]){
    device.queue.writeBuffer(target,0,initial);const expected=initial.slice();expected.copyWithin(16+destinationOffset,16+sourceOffset,16+sourceOffset+count);
    context.bufferVerification.copyBufferBytes(object,sourceOffset,object,destinationOffset,count);
    equal(await read(target,64),expected,'Overlapping copy follows memmove ordering');copies++;
  }
  // Exercise both chunk directions across the bounded 1 MiB temporary path.
  const bytes=1048640,large=buffer(bytes),big={gpu:large,base:0,size:bytes};
  const original=Uint8Array.from({length:bytes},(_,i)=>(i*17+3)%256);
  for(const [from,to] of [[0,3],[3,0]]){
    device.queue.writeBuffer(large,0,original);const expected=original.slice();expected.copyWithin(to,from,from+1048601);
    context.bufferVerification.copyBufferBytes(big,from,big,to,1048601);
    equal(await read(large,bytes),expected,'Chunked overlapping copy preserves original source bytes');copies++;
  }
  assert.equal(await device.popErrorScope(),null,'Generated buffer paths produce no GPU validation errors');
  target.destroy();other.destroy();large.destroy();
  return {uploads,copies,checks:['Generated partial uploads preserve adjacent GPU bytes','Generated unaligned and overlapping copies preserve GPU bytes','Copies larger than 1 MiB keep correct chunk ordering']};
}
module.exports=verifyBuffers;
