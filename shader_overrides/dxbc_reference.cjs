/* Small independent executor for the exact D3DDisassemble witness instructions.
 * Test tooling only: no game/runtime dependency on this interpreter. */
'use strict';
const scalar=new ArrayBuffer(4),u=new Uint32Array(scalar),f=new Float32Array(scalar);
const bits=x=>{f[0]=x;return u[0]},float=x=>{u[0]=x;return f[0]};
function splitArgs(text){let depth=0,start=0,result=[];for(let i=0;i<text.length;i++){const c=text[i];if(c==='(')depth++;else if(c===')')depth--;else if(c===','&&!depth){result.push(text.slice(start,i).trim());start=i+1}}result.push(text.slice(start).trim());return result}
function parse(assembly){
  const code=assembly.split(/\r?\n/).flatMap(line=>{const m=/^\s*(\d+):\s*(\S+)(?:\s+(.*))?$/.exec(line);return m?[{at:+m[1],op:m[2],args:m[3]?splitArgs(m[3]):[]}]:[]});
  const stack=[];
  for(let pc=0;pc<code.length;pc++){
    const c=code[pc];if(c.at!==pc)throw Error('Non-contiguous DXBC witness');
    if(c.op==='loop')stack.push({kind:'loop',pc});
    else if(c.op==='if_nz'||c.op==='if_z')stack.push({kind:'if',pc});
    else if(c.op==='else'){const s=stack.at(-1);if(s.kind!=='if')throw Error('Malformed branch');code[s.pc].jump=pc+1;s.other=pc}
    else if(c.op==='endif'){const s=stack.pop();if(s.kind!=='if')throw Error('Malformed branch');code[s.other??s.pc].jump=pc+1}
    else if(c.op==='endloop'){const s=stack.pop();if(s.kind!=='loop')throw Error('Malformed loop');c.jump=s.pc+1;code[s.pc].jump=pc+1;for(let n=s.pc;n<pc;n++)if(code[n].op.startsWith('breakc'))code[n].jump=pc+1}
  }
  const dimensions=/dcl_thread_group (\d+), (\d+), (\d+)/.exec(assembly);if(code.length!==67||!dimensions)throw Error('Unexpected shader instruction inventory');
  return {code,dimensions:dimensions.slice(1).map(Number)};
}
function execute(parsed,{group=[0,0],screen,aa=4,projection=[0,0,2,.125],texture}){
  const memory=new Uint32Array(6144),lanes=[],outputs=[];const [sx,sy,sz]=parsed.dimensions;
  const cb2=new Uint32Array(80),cb10=new Uint32Array(16),cb11=new Uint32Array(72);cb2[76]=aa;cb10.set(screen,12);cb11.set(projection.map(bits),68);
  for(let z=0;z<sz;z++)for(let y=0;y<sy;y++)for(let x=0;x<sx;x++)lanes.push({pc:0,regs:[new Uint32Array(4),new Uint32Array(4),new Uint32Array(4),new Uint32Array(4)],local:[x,y,z,0],done:false});
  function read(lane,operand){
    if(operand.startsWith('-'))return read(lane,operand.slice(1)).map(x=>(x^0x80000000)>>>0);
    if(operand.startsWith('l(')){const values=operand.slice(2,-1).split(',').map(v=>/[.eE]/.test(v)?bits(Number(v)):Number(v)>>>0);return Array.from({length:4},(_,i)=>values[i]??values[0])}
    const match=/^(r\d+|vThreadGroupID|vThreadIDInGroup|cb\d+\[\d+\])(?:\.([xyzw]+))?$/.exec(operand);if(!match)throw Error('Unknown source '+operand);
    const [,base,mask='xyzw']=match;let value;
    if(base[0]==='r')value=lane.regs[+base.slice(1)];else if(base==='vThreadGroupID')value=[...group,0,0];else if(base==='vThreadIDInGroup')value=lane.local;
    else {const [,cb,index]=/cb(\d+)\[(\d+)\]/.exec(base);value=({'2':cb2,'10':cb10,'11':cb11}[cb]).subarray(+index*4,+index*4+4)}
    return Array.from({length:4},(_,i)=>value['xyzw'.indexOf(mask[i]??mask[mask.length-1])]);
  }
  function write(lane,destination,value){if(destination==='null')return;const [,r,mask='xyzw']=/^r(\d+)(?:\.([xyzw]+))?$/.exec(destination);for(const c of mask){const i='xyzw'.indexOf(c);lane.regs[+r][i]=value[i]}}
  function swizzle(value,mask='xyzw'){return Array.from({length:4},(_,i)=>value['xyzw'.indexOf(mask[i]??mask.at(-1))])}
  const binary={ishl:(a,b)=>a<<(b&31),ushr:(a,b)=>a>>>(b&31),iadd:(a,b)=>(a+b)>>>0,umin:Math.min,and:(a,b)=>a&b,ult:(a,b)=>a<b?0xffffffff:0,uge:(a,b)=>a>=b?0xffffffff:0,ieq:(a,b)=>a===b?0xffffffff:0,lt:(a,b)=>float(a)<float(b)?0xffffffff:0,add:(a,b)=>bits(float(a)+float(b)),div:(a,b)=>bits(float(a)/float(b))};
  function run(lane){
    let steps=0;
    while(!lane.done){if(++steps>10000)throw Error('Unbounded witness execution');const ins=parsed.code[lane.pc],a=ins.args,op=ins.op;lane.pc++;
      if(binary[op]){const b=read(lane,a[1]),c=read(lane,a[2]);write(lane,a[0],b.map((v,i)=>binary[op](v,c[i])))}
      else if(op==='mov')write(lane,a[0],read(lane,a[1]));
      else if(op==='imad'){const b=read(lane,a[1]),c=read(lane,a[2]),d=read(lane,a[3]);write(lane,a[0],b.map((v,i)=>(Math.imul(v,c[i])+d[i])>>>0))}
      else if(op==='imul'){const b=read(lane,a[2]),c=read(lane,a[3]);if(a[0]!=='null')throw Error('Unexpected high product');write(lane,a[1],b.map((v,i)=>Math.imul(v,c[i])))}
      else if(op==='movc'){const b=read(lane,a[1]),c=read(lane,a[2]),d=read(lane,a[3]);write(lane,a[0],b.map((v,i)=>v?c[i]:d[i]))}
      else if(op.startsWith('ldms_indexable')){const coord=read(lane,a[1]),sample=read(lane,a[3])[0],[,resource,mask]=/^t(\d+)\.([xyzw]+)$/.exec(a[2]);const result=texture(+resource,coord[0],coord[1],sample).map(bits);write(lane,a[0],swizzle(result,mask))}
      else if(op==='store_structured'){const [,mask]=/^g0\.([xyzw]+)$/.exec(a[0]);const index=read(lane,a[1])[0]*6+(read(lane,a[2])[0]>>>2),value=read(lane,a[3]);for(const c of mask){const i='xyzw'.indexOf(c);memory[index+i]=value[i]}}
      else if(op==='ld_structured'){const index=read(lane,a[1])[0]*6+(read(lane,a[2])[0]>>>2),mask=a[3].split('.')[1];write(lane,a[0],swizzle(memory.subarray(index,index+4),mask))}
      else if(op==='atomic_umin'||op==='atomic_umax'){const addr=read(lane,a[1]),index=addr[0]*6+(addr[1]>>>2),value=read(lane,a[2])[0];memory[index]=(op==='atomic_umin'?Math.min:Math.max)(memory[index],value)}
      else if(op==='if_nz'||op==='if_z'){const condition=read(lane,a[0])[0]!==0;if(condition!==(op==='if_nz'))lane.pc=ins.jump}
      else if(op==='else'||op==='endloop')lane.pc=ins.jump;
      else if(op==='breakc_nz'){if(read(lane,a[0])[0])lane.pc=ins.jump}
      else if(op==='sync_g_t')return ins.at;
      else if(op==='store_uav_typed'){outputs.push(read(lane,a[2]).map(float))}
      else if(op==='ret')lane.done=true;
      else if(!['endif','loop'].includes(op))throw Error('Unsupported witness opcode '+op);
    }
    return -1;
  }
  for(let phase=0;phase<20;phase++){const barrier=lanes.map(run);if(barrier.every(x=>x===-1))return {value:outputs[0],memory,phases:phase};if(barrier.some(x=>x!==barrier[0]))throw Error('Nonuniform original group barrier')}
  throw Error('Witness exceeded barrier budget');
}
module.exports={parse,execute,bits,float};
