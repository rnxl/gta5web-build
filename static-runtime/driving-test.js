/* Opt-in, bounded driving verification using the actual input block and native position readback. */
(function(root){
  'use strict';
  if(new URLSearchParams(root.location.search).get('diagnostics')!=='1')return;
  function install(){
    const doc=root.document,panel=doc.createElement('aside');panel.id='driving-test';
    panel.style.cssText='position:fixed;right:10px;top:52px;z-index:75;background:#17202bef;color:white;border:1px solid #8193a8;padding:10px;max-width:360px;max-height:32vh;overflow:auto;font:12px/1.4 system-ui';
    const title=doc.createElement('strong');title.textContent='Driving verification';const status=doc.createElement('p');status.id='driving-test-status';status.textContent='Wait for the world, then spawn a car. Recording is controlled separately.';
    panel.append(title,status);let busy=false,inFlight=false,timer=null,current=null;
    const report={schema:1,runs:[],observations:[],evidence:'Native engine coordinates and real shared input; rendered frames are recorded separately.'};
    const controller=()=>root.StandaloneInput?.controller;
    function button(label,fn){const b=doc.createElement('button');b.type='button';b.textContent=label;b.style.cssText='margin:3px;padding:5px;font:inherit';b.addEventListener('click',fn);panel.append(b)}
    async function sample(){if(inFlight||!current)return;const run=current;inFlight=true;try{const p=await root.StandaloneNative.position();if(current===run){run.samples.push({at:performance.now(),...p});const a=run.samples[0]?.position;if(a){const distance=Math.hypot(...p.position.map((v,i)=>v-a[i]));status.textContent=run.label+' · samples '+run.samples.length+' · displacement '+distance.toFixed(1)+' m'}}}catch(e){run.errors.push(String(e.message||e))}finally{inFlight=false}}
    async function drive(label,codes,durationMs){
      if(busy)return;busy=true;current={label,started:performance.now(),samples:[],errors:[]};report.runs.push(current);if(report.runs.length>100)report.runs.shift();
      try{await sample();timer=root.setInterval(sample,1000);const result=await controller().testDrive(codes,durationMs);current.result=result;await sample();status.textContent=label+' finished · '+current.samples.length+' native position samples'}catch(e){current.errors.push(String(e.message||e));status.textContent=String(e.message||e)}
      finally{if(timer)root.clearInterval(timer);timer=null;current.ended=performance.now();current=null;busy=false}
    }
    button('Spawn Adder and enter',async()=>{if(busy)return;busy=true;status.textContent='Streaming Adder…';try{const handle=await root.StandaloneNative.run(2,root.StandaloneNative.hash('adder'),1);report.observations.push({kind:'spawned-vehicle',handle,at:performance.now()});status.textContent='Adder created and driver-seat entry requested: '+handle}catch(e){status.textContent=e.message}finally{busy=false}});
    button('Spawn Adder on nearest road',async()=>{if(busy)return;busy=true;status.textContent='Finding a road and streaming Adder…';try{const handle=await root.StandaloneNative.run(2,root.StandaloneNative.hash('adder'),2);report.observations.push({kind:'spawned-road-vehicle',handle,at:performance.now()});status.textContent='Road Adder created and driver-seat entry requested: '+handle}catch(e){status.textContent=e.message}finally{busy=false}});
    button('Sample engine memory',async()=>{if(busy)return;busy=true;try{await root.StandaloneNative.run(8);const memory=root.StandaloneNative.status();report.observations.push({kind:'allocator-sample',at:performance.now(),arenaMiB:memory.arenaMiB,inUseMiB:memory.inUseMiB});status.textContent='Engine allocator: '+memory.arenaMiB+' MiB arena / '+memory.inUseMiB+' MiB in use'}catch(e){status.textContent=e.message}finally{busy=false}});
    button('Drive forward 20 seconds',()=>drive('Forward',['KeyW'],20000));
    button('Drive left 8 seconds',()=>drive('Left turn',['KeyW','KeyA'],8000));
    button('Drive right 8 seconds',()=>drive('Right turn',['KeyW','KeyD'],8000));
    button('Reverse 10 seconds',()=>drive('Reverse',['KeyS'],10000));
    button('Stop driving',()=>{controller()?.stopTestDrive();status.textContent='Stopping diagnostic drive inputs.'});
    button('Download driving report',()=>{const data={...report,runtime:root.StandaloneRuntimeHealth?.snapshot()||null,screenWakeLock:root.StandaloneScreenAwakeController?.snapshot()||null};const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'})),a=doc.createElement('a');a.href=url;a.download='gta5web-driving-report.json';a.click();root.setTimeout(()=>URL.revokeObjectURL(url),1000)});
    doc.body.append(panel);
  }
  if(root.document.readyState==='loading')root.document.addEventListener('DOMContentLoaded',install,{once:true});else install();
})(window);
