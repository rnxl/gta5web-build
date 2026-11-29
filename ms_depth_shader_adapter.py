"""Keep recovered MS depth-reduction shaders on real multisampled depth SRVs."""
from runtime_adapters import once


def adapt_ms_depth_shaders(gpu):
    # Keep the pinned original shader index/packs byte-for-byte intact. The tiny
    # runtime index differs only in the two verified override records.
    gpu = once(gpu, "fetchText(shaderUrl+'/index.json')", "fetchText('/runtime/shaders/index.json')")
    gpu = once(gpu, "const text=await fetchText(shaderDir+'/'+sh.hash+'.wgsl');",
               "const text=await fetchText(rec.override==='dxbc-uniform-depth-reduction-v1'?'/runtime/shaders/'+sh.hash+'.wgsl':shaderDir+'/'+sh.hash+'.wgsl');")
    marker = 'function doDispatch(x, y, z) {'
    helper = r'''
const standaloneMsDepthHashes=new Set(['0930ebb7e92e9acc','14244e342d38c1bc']);
function standaloneMsDepthProgram(cs,prog){
  if(!prog||!standaloneMsDepthHashes.has(cs.hash))return prog;
  const srv=objs.get(S.srv[2][7]),texture=srv&&!srv.isBuf?objs.get(srv.res):null;
  if(!texture||!isDepthTex(texture))return prog;
  // Reading the depth aspect directly preserves each sample. The generic
  // depth-as-float proxy is single-sample and cannot represent this resource.
  if(!prog.msDepthVariant){
    const text=prog.text.replace('var depth: texture_multisampled_2d<f32>;', 'var depth: texture_depth_multisampled_2d;')
      .replace('textureLoad(depth, vec2<i32>(pixel), i32(local.z)).x','textureLoad(depth, vec2<i32>(pixel), i32(local.z))');
    if(text===prog.text)throw Error('Pinned MS depth shader override is missing');
    const info=parseWgsl(text),groupBindings={};
    for(const b of info.bindings)(groupBindings[b.group]||(groupBindings[b.group]=[])).push(b);
    prog.msDepthVariant={...prog,text,info,groupBindings,module:device.createShaderModule({code:text,label:prog.label+' [multisampled depth]'}),
      texBindings:undefined,texSlotMask:undefined,dpScan:undefined,fast:undefined,idSrc:undefined,bgls:[],uid:0};
  }
  return prog.msDepthVariant;
}
'''
    gpu = once(gpu, marker, helper + '\n' + marker)
    gpu = once(gpu, "else if (name.startsWith('depth_')) { b.dim = name.replace('depth_', ''); b.sample = 'depth'; }",
               "else if(name==='depth_multisampled_2d'){b.dim='2d';b.ms=true;b.sample='depth';}\n\t\t\telse if (name.startsWith('depth_')) { b.dim = name.replace('depth_', ''); b.sample = 'depth'; }")
    gpu = once(gpu, '\tconst prog = shaderProgram(cs);', '\tconst prog = standaloneMsDepthProgram(cs,shaderProgram(cs));')
    gpu = once(gpu, "\tconst key = csObj.hash + '|' + subs.join(';');", "\tconst key = csObj.hash + (prog.info.bindings.some(b=>b.ms&&b.sample==='depth')?'|depth-ms':'') + '|' + subs.join(';');")
    return gpu
