/* Resource safety and explicit faults for the pinned browser GPU worker. */
(function(root){
  'use strict';
  function createHealth({report=()=>{},now=()=>performance.now()}={}){
    let fatal=false,epoch=0,frameInvalid=false,lastFault=null,lastSignature='',lastSent=-Infinity;
    function snapshot(){return {fatal,epoch,frameInvalid,lastFault:lastFault&&{...lastFault}}}
    function send(kind,severity,message,recovery){report({source:'gpu',kind,severity,message,...(recovery?{recovery}:{}),gpuHealth:snapshot()})}
    return {
      snapshot,
      fault(kind,error,options={}){
        const message=String(error?.message||error||kind).slice(0,900),at=now();
        const signature=kind+'|'+message;
        fatal=fatal||!!options.fatal;frameInvalid=frameInvalid||fatal||options.invalidate!==false;epoch++;lastFault={kind,message,at};
        if(signature!==lastSignature||at-lastSent>=1000||options.fatal){lastSignature=signature;lastSent=at;send(kind,options.severity||'error',message,fatal?'reload':undefined)}
        return snapshot();
      },
      beginFrame(){frameInvalid=false;return snapshot()},
      recovered(){if(!fatal&&lastFault){lastFault=null;lastSignature='';frameInvalid=false;send('frame-recovered','info','Graphics rendering resumed.')}return snapshot()},
      acknowledge(command,message){send('diagnostic-ack','info',message||('Received '+command))},
      assertUsable(){if(fatal)throw Error(lastFault?.message||'The GPU stopped; reload the game.')}
    };
  }
  function freshMemory(memory,requiredEnd=0){
    if(!Number.isSafeInteger(requiredEnd)||requiredEnd<0)throw RangeError('Invalid GPU memory range');
    let buffer=memory.buffer;
    // Shared clones can retain a shorter SAB. Only synchronize when a command
    // needs bytes beyond that view; grow(0) on every draw would churn views.
    if(requiredEnd>buffer.byteLength){
      try{memory.grow(0n)}catch(error){if(error?.name!=='TypeError')throw error;memory.grow(0)}
      buffer=memory.buffer;
    }
    if(requiredEnd>buffer.byteLength)throw RangeError('GPU command refers past the current WASM memory');
    return buffer;
  }
  function createPool({maxBytes=32*1048576,maxPerBucket=4,maxAgeMs=30000,now=()=>performance.now()}={}){
    const entries=new Map(),present=new WeakSet();let bytes=0;
    function drop(entry){present.delete(entry.buffer);bytes-=entry.size;entry.buffer.destroy()}
    function prune(){const at=now();for(const [key,list]of entries){for(let i=list.length-1;i>=0;i--)if(at-list[i].at>=maxAgeMs){drop(list[i]);list.splice(i,1)}if(!list.length)entries.delete(key)}}
    function key(size,usage){return usage+':'+size}
    return {
      get bytes(){return bytes},get buckets(){return entries.size},prune,
      take(size,usage,make){prune();const k=key(size,usage),list=entries.get(k);if(list?.length){const e=list.pop();present.delete(e.buffer);bytes-=e.size;if(!list.length)entries.delete(k);return e.buffer}return make()},
      release(buffer,size,usage){
        if(!buffer||!Number.isSafeInteger(size)||size<=0)throw TypeError('Invalid staging buffer');
        if(present.has(buffer))throw Error('Staging buffer was released twice');
        prune();const k=key(size,usage),list=entries.get(k)||[];
        if(size>maxBytes||bytes+size>maxBytes||list.length>=maxPerBucket){buffer.destroy();return false}
        list.push({buffer,size,at:now()});entries.set(k,list);present.add(buffer);bytes+=size;return true;
      },
      clear(){for(const list of entries.values())for(const e of list)drop(e);entries.clear()}
    };
  }
  function destroyOwned(object){
    // These are private children of a resource. The engine's DESTROY_OBJECT
    // command used to destroy only the parent, leaking proxy textures/counters.
    const resources=new Set();
    for(const key of ['proxy_depth','proxy_stencil','proxy_fdepth']){
      const proxy=object[key];if(proxy?.tex)resources.add(proxy.tex);
      if(proxy){proxy.views?.clear();if(proxy.passes)proxy.passes.length=0;object[key]=null}
    }
    if(object.counter){resources.add(object.counter);object.counter=null}
    for(const resource of resources)resource.destroy();
    return resources.size;
  }
  function planUpload(offset,size,logicalSize){
    if(![offset,size,logicalSize].every(n=>Number.isSafeInteger(n)&&n>=0)||offset+size>Math.ceil(logicalSize/4)*4)throw RangeError('Buffer upload exceeds its resource');
    const result=[];let source=0,remaining=size,at=offset;
    const add=(kind,count)=>{if(count){result.push({kind,offset:at,source,size:count});at+=count;source+=count;remaining-=count}};
    if(at%4)add('edge',Math.min(remaining,4-at%4));
    add('direct',Math.floor(remaining/4)*4);
    if(remaining)add(at+remaining>=logicalSize?'padded':'edge',remaining);
    return result;
  }
  function patchWords(bytes,source,byteOffset,count){
    if(!Number.isInteger(byteOffset)||byteOffset<0||!Number.isInteger(count)||count<1||byteOffset+count>4||source<0||source+count>bytes.length)throw RangeError('Invalid partial GPU word');
    let value=0,mask=0;for(let i=0;i<count;i++){const shift=(byteOffset+i)*8;value|=bytes[source+i]<<shift;mask|=255<<shift}
    return new Uint32Array([value>>>0,mask>>>0]);
  }
  const wordPatchShader=`@group(0) @binding(0) var<storage,read_write> words:array<u32>;
@compute @workgroup_size(1) fn main(){words[0]=(words[0]&~words[2])|(words[1]&words[2]);}`;
  const byteCopyShader=`@group(0) @binding(0) var<storage,read_write> words:array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) gid:vec3u){
 let srcOffset=words[0];let dstOffset=words[1];let count=words[2];let dstBase=words[3];
 let index=gid.x;if(index>=(dstOffset+count+3u)/4u){return;}
 var value=words[dstBase+index];
 for(var byte=0u;byte<4u;byte++){
  let position=index*4u+byte;
  if(position>=dstOffset&&position<dstOffset+count){
   let source=srcOffset+position-dstOffset;let bits=(words[4u+source/4u]>>((source%4u)*8u))&255u;
   let shift=byte*8u;value=(value&~(255u<<shift))|(bits<<shift);
  }
 }
 words[dstBase+index]=value;
}`;
  function validateTexture(desc,limits,features){
    const size=desc.size,dimension=desc.dimension||'2d',samples=desc.sampleCount||1;
    for(const n of [size.width,size.height,size.depthOrArrayLayers,desc.mipLevelCount,samples])if(!Number.isSafeInteger(n)||n<1)throw RangeError('Invalid GPU texture dimensions');
    const max=limits[dimension==='3d'?'maxTextureDimension3D':dimension==='1d'?'maxTextureDimension1D':'maxTextureDimension2D'];
    if(size.width>max||size.height>(dimension==='1d'?1:max)||size.depthOrArrayLayers>(dimension==='3d'?max:limits.maxTextureArrayLayers))throw RangeError('Texture exceeds this GPU device\'s dimensions/layers limit');
    if(desc.mipLevelCount>1+Math.floor(Math.log2(Math.max(size.width,size.height,dimension==='3d'?size.depthOrArrayLayers:1))))throw RangeError('Texture has too many mip levels');
    if(![1,4].includes(samples)||samples>1&&(dimension!=='2d'||size.depthOrArrayLayers!==1||desc.mipLevelCount!==1))throw RangeError('Invalid multisampled GPU texture');
    if(desc.format.startsWith('bc')&&!features.has('texture-compression-bc'))throw Error('This GPU lacks BC texture compression required by the game assets.');
    if(desc.format.startsWith('bc')&&dimension==='3d'&&!features.has('texture-compression-bc-sliced-3d'))throw Error('This GPU cannot load the game\'s sliced 3D BC textures.');
    return desc;
  }
  const api={createHealth,freshMemory,createPool,destroyOwned,planUpload,patchWords,wordPatchShader,byteCopyShader,validateTexture};
  if(typeof module!=='undefined')module.exports=api;else root.StandaloneGPUHealth=api;
})(globalThis);
