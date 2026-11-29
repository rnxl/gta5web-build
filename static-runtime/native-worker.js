/* Direct typed calls into the pinned engine, serviced on engine update hooks. */
if(typeof importScripts==='function')importScripts('/script-globals.js','/story-properties.js');
(function(root){
  'use strict';
  let state=null,inPump=false;
  const propertyStats=['TRAF','CSCR','WEED','TAXI','CMSH','SOCO','TOWI','GOLF','CINV','CIND','CINM','BARTE','BARPI','BARHE','BARHO','STRIP'].map(x=>'PROP_BOUGHT_'+x);
  function hash(text){let h=0;for(const c of text.toLowerCase()){h=(h+c.charCodeAt(0))>>>0;h=(h+(h<<10))>>>0;h^=h>>>6}h=(h+(h<<3))>>>0;h^=h>>>11;return(h+(h<<15))|0}
  function initialize(ex,memory,isPthread=false,block){
    block=block===undefined?Number(ex.trainer_alloc(4096n)):Number(block);
    if(!Number.isSafeInteger(block)||block<=0)throw Error('Native bridge allocation failed');
    state={ex,memory,block,main:!isPthread,pigeons:[],vehicles:[],lastMoney:0,lastShot:0,lastPump:-Infinity};
    if(!isPthread){
      new Int32Array(memory.buffer,block,64).fill(0);
      root.postMessage({nativeBridge:{memory,block,version:1}});
      if(typeof PThread!=='undefined')for(const worker of PThread.unusedWorkers)worker.postMessage({trainerBootstrap:block});
    }
    return block;
  }
  function bootstrap(block,ex,memory){initialize(ex,memory,true,block)}
  function pump(ex){
    // Native entity/model commands require an active script context. Both hooks
    // may run on multiple workers; only the engine's main worker owns the queue.
    if(!state||!state.main||inPump)return;
    const now=performance.now();
    if(now-state.lastPump<8)return;
    state.lastPump=now;
    if(!ex.trainer_active_script())return;
    inPump=true;
    const {memory,block}=state,w=new Int32Array(memory.buffer,block,64),view=new DataView(memory.buffer);
    const ptr=BigInt(block+256),forwardPtr=ptr+32n,velocityPtr=ptr+64n,intPtr=ptr+96n;
    const vector=(p)=>[0,8,16].map(n=>view.getFloat32(Number(p)+n,true));
    const setVector=(p,v)=>{for(let i=0;i<3;i++)view.setFloat32(Number(p)+8*i,v[i],true)};
    const finish=(result)=>{Atomics.store(w,5,result|0);Atomics.store(w,0,3)};
    const fail=(error)=>{Atomics.store(w,5,0);Atomics.store(w,0,-1);try{root.postMessage({nativeError:String(error?.message||error)})}catch{}};
    const player=()=>ex.trainer_player_ped();
    const cash=()=>{
      let verified=0;
      for(let i=0;i<3;i++){
        const stat=hash('SP'+i+'_TOTAL_CASH');
        const existing=ex.trainer_stat_get_int(stat,intPtr,-1)&&view.getInt32(Number(intPtr),true);
        if(existing!==2000000000)ex.trainer_stat_int(stat,2000000000,1);
        if(ex.trainer_stat_get_int(stat,intPtr,-1)){const value=view.getInt32(Number(intPtr),true);Atomics.store(w,16+i,value);if(value===2000000000)verified++}
      }
      return verified;
    };
    const deleteEntity=(handle)=>{if(handle){view.setInt32(Number(intPtr),handle,true);ex.trainer_delete(intPtr)}};
    const spawnBird=()=>{
      const ped=player();if(!ped)throw Error('The player is not ready yet.');
      ex.trainer_coords(ptr,ped,1);ex.trainer_forward(forwardPtr,ped);
      const pos=vector(ptr),dir=vector(forwardPtr);
      setVector(ptr,[pos[0]+dir[0]*2,pos[1]+dir[1]*2,pos[2]+1]);
      const bird=ex.trainer_create_ped(28,hash('a_c_pigeon'),ptr,ex.trainer_heading(ped),0,0);
      if(!bird)throw Error('The engine could not create a pigeon.');
      setVector(velocityPtr,[dir[0]*35,dir[1]*35,3]);ex.trainer_velocity(bird,velocityPtr);
      state.pigeons.push({handle:bird,born:now});return bird;
    };
    try{
      Atomics.add(w,6,1);
      if(Atomics.compareExchange(w,0,1,2)===1){
        const op=Atomics.load(w,1),arg=Atomics.load(w,2),value=Atomics.load(w,3);
        if(op===1){ // Offline story wallets; native stat readback confirms writes.
          const n=cash();if(n!==3)throw Error('Story money stats are not ready.');
          if(value)Atomics.or(w,7,1);else Atomics.and(w,7,~1);finish(n);
        }else if(op===14){
          // Opt-in diagnostic AI driving. This schedules the engine's real
          // vehicle task/pathfinding; it does not teleport or replace physics.
          const ped=player();if(!ped)throw Error('The player is not ready yet.');
          if(typeof ex.trainer_vehicle_ped_is_in!=='function'||typeof ex.trainer_drive_long_range!=='function')throw Error('Diagnostic driving natives are unavailable in this engine build.');
          const vehicle=ex.trainer_vehicle_ped_is_in(ped,0);
          if(!vehicle)throw Error('Enter a vehicle before starting a diagnostic route.');
          const target=[0,8,16].map(n=>view.getFloat64(block+1152+n,true));
          const speed=view.getFloat64(block+1176,true);
          if(!target.every(n=>Number.isFinite(n)&&Math.abs(n)<=100000)||!Number.isFinite(speed)||speed<=0||speed>50)throw Error('Invalid diagnostic route target or speed.');
          // Separate padded native scratch from the f64 command payload and
          // position telemetry (+1024), road node (+768) and stats mailboxes.
          const targetPtr=BigInt(block+1216);setVector(targetPtr,target);
          ex.trainer_drive_long_range(ped,vehicle,targetPtr,speed,786603,20);
          finish(vehicle);
        }else if(op===15){
          const ped=player();if(!ped)throw Error('The player is not ready yet.');
          if(typeof ex.trainer_clear_ped_tasks!=='function')throw Error('Diagnostic task cancellation is unavailable in this engine build.');
          ex.trainer_clear_ped_tasks(ped);finish(ped);
        }else if(op===16){
          const ped=player();if(!ped)throw Error('The player is not ready yet.');
          if(typeof ex.trainer_set_heading!=='function'||typeof ex.trainer_vehicle_ped_is_in!=='function')throw Error('Diagnostic heading natives are unavailable in this engine build.');
          const heading=view.getFloat64(block+1184,true);
          if(!Number.isFinite(heading))throw Error('Invalid diagnostic heading.');
          const entity=ex.trainer_vehicle_ped_is_in(ped,0)||ped;
          ex.trainer_set_heading(entity,((heading%360)+360)%360);finish(entity);
        }else if(op===13){
          const ped=player();if(!ped)throw Error('The player is not ready yet.');
          ex.trainer_coords(ptr,ped,1);const position=vector(ptr);
          if(!position.every(Number.isFinite))throw Error('Player position is unavailable.');
          for(let i=0;i<3;i++)view.setFloat64(block+1024+i*8,position[i],true);
          Atomics.store(w,49,ped);Atomics.add(w,48,1);finish(ped);
        }else if(op===12){
          for(const vehicle of state.vehicles)deleteEntity(vehicle);state.vehicles=[];finish(0);
        }else if(op===7){
          ex.trainer_give_weapon(player(),arg,2000,0,1);finish(arg);
        }else if(op===8){
          // This pinned dlmallinfo zeroes an 80-byte result and uses ten i64
          // fields. arena is at 0, uordblks at 56 (verified in its own body).
          const info=BigInt(block+512);ex.trainer_mallinfo(info);
          Atomics.store(w,22,Math.round(Number(view.getBigUint64(Number(info),true))/1048576));
          Atomics.store(w,23,Math.round(Number(view.getBigUint64(Number(info)+56,true))/1048576));
          Atomics.store(w,24,1);finish(1);
        }else if(op===9){
          const ped=player();ex.trainer_coords(ptr,ped,1);ex.trainer_forward(forwardPtr,ped);
          const pos=vector(ptr),dir=vector(forwardPtr);setVector(ptr,[pos[0]+dir[0]*30,pos[1]+dir[1]*30,pos[2]+1]);
          ex.trainer_fire(ped,ptr,1);finish(1);
        }else if(op===3){
          let n=0;for(const name of propertyStats){
            const stat=hash(name);ex.trainer_stat_bool(stat,1,1);
            view.setInt32(Number(intPtr),0,true);
            if(ex.trainer_stat_get_bool(stat,intPtr,-1)&&view.getUint8(Number(intPtr)))n++;
          }finish(n);
        }else if(op===10||op===11){
          state.properties??=root.StandaloneStoryProperties.create({globals:root.StandaloneScriptGlobals.create(memory),ex,memory,intPtr,hash});
          const result=op===11?state.properties.inspect():value?state.properties.grant():state.properties.undo();
          Atomics.store(w,26,result.owned);Atomics.store(w,27,result.controllerOwned);Atomics.store(w,28,result.stats);
          Atomics.store(w,29,1);Atomics.store(w,30,result.canUndo?1:0);
          Atomics.store(w,31,result.storageOwned);
          result.owners.forEach((owner,i)=>Atomics.store(w,32+i,owner));finish(result.owned);
        }else if(op===2||op===4||op===5||op===6){
          if(op===5&&!value){Atomics.and(w,7,~2);for(const p of state.pigeons)deleteEntity(p.handle);state.pigeons=[];ex.trainer_release_model(hash('a_c_pigeon'));finish(0)}
          else{
            const model=op===5||op===6?hash('a_c_pigeon'):arg;
            if(op===2&&state.vehicles.length>=12)throw Error('Clear trainer-spawned vehicles before adding more (12 vehicle limit).');
            if(!ex.trainer_model_exists(model))throw Error('This model is not available in the installed game data.');
            if(op===2&&!ex.trainer_model_vehicle(model))throw Error('The selected model is not a vehicle.');
            if(!Atomics.load(w,13)){ex.trainer_request_model(model);Atomics.store(w,13,1);Atomics.store(w,14,Math.floor(now))}
            if(!ex.trainer_model_loaded(model)){
              if(now-Atomics.load(w,14)>20000){ex.trainer_release_model(model);throw Error('The model did not finish loading within 20 seconds.');}
              Atomics.store(w,0,1);
            }else{
              const ped=player();if(!ped)throw Error('The player is not ready yet.');
              if(op===4){
                ex.trainer_player_model(ex.trainer_player_id(),model);
                const actual=ex.trainer_entity_model(player());ex.trainer_release_model(model);
                if(actual!==model)throw Error('The engine kept the previous player model.');finish(actual);
              }
              else if(op===5){Atomics.or(w,7,2);finish(model)}
              else if(op===6){finish(spawnBird())}
              else{
                ex.trainer_coords(ptr,ped,1);ex.trainer_forward(forwardPtr,ped);
                const pos=vector(ptr),dir=vector(forwardPtr);if(!pos.every(Number.isFinite))throw Error('Player position is unavailable.');
                setVector(ptr,[pos[0]+dir[0]*5,pos[1]+dir[1]*5,pos[2]+0.5]);
                const vehicle=ex.trainer_create_vehicle(model,ptr,ex.trainer_heading(ped),0,0,0);
                if(!vehicle)throw Error('The engine could not create the selected vehicle.');
                state.vehicles.push(vehicle);
                if(value)ex.trainer_enter_vehicle(ped,vehicle,-1);
                finish(vehicle);ex.trainer_release_model(model);
              }
            }
          }
        }else throw Error('Unsupported direct mod command.');
      }
      if(state.main&&Atomics.load(w,0)!==2){
        const flags=Atomics.load(w,7);
        if((flags&1)&&now-state.lastMoney>=1000){state.lastMoney=now;cash()}
        if(flags&2){
          const ped=player();
          if(ped&&now-state.lastShot>=250&&ex.trainer_shooting(ped)){
            state.lastShot=now;
            spawnBird();
          }
        }
        while(state.pigeons.length&&(state.pigeons.length>12||now-state.pigeons[0].born>8000))deleteEntity(state.pigeons.shift().handle);
        Atomics.store(w,20,state.pigeons.length);
      }
    }catch(error){fail(error)}finally{Atomics.store(w,21,state.vehicles.length);inPump=false}
  }
  function wrap(imports,getExports){
    const original=imports.emscripten_get_now;
    imports.emscripten_get_now=function(){const ex=getExports();if(ex?.__trainer_hook_flag?.value===1)pump(ex);return original()};
  }
  root.StandaloneNativeWorker={initialize,bootstrap,wrap,hash};
  if(typeof module!=='undefined')module.exports={hash};
})(globalThis);
