(function(){
  'use strict';
  const groups={
    Player:[['Health & armour','TURTLE'],['Invincibility (5 minutes)','PAINKILLER'],['Fast run','CATCHME'],['Fast swim','GOTGILLS'],['Super jump','HOPTOIT'],['Recharge special ability','POWERUP'],['Parachute','SKYDIVE']],
    Weapons:[['Weapons & ammo','TOOLUP'],['Explosive ammo','HIGHEX'],['Flaming ammo','INCENDIARY'],['Explosive melee','HOTHANDS'],['Slow-motion aiming','DEADEYE']],
    Vehicles:[['Spawn Comet','COMET'],['Spawn Rapid GT','RAPIDGT'],['Spawn Sanchez','OFFROAD'],['Spawn PCJ-600','ROCKET'],['Spawn BMX','BANDIT'],['Spawn Buzzard','BUZZOFF'],['Spawn stunt plane','BARNSTORM'],['Low-grip driving','SNOWDAY']],
    World:[['Lower wanted level','LAWYERUP'],['Raise wanted level','FUGITIVE'],['Change weather','MAKEITRAIN'],['Moon gravity','FLOATER'],['Slow motion','SLOWMO']]
  };
  // Classic game cheat strings remain available, but direct mods are primary.
  for(const name of Object.keys(groups)){groups['Classic '+name]=groups[name];delete groups[name]}
  function mount(){
    const bar=document.getElementById('game-mode-bar');if(!bar)return;
    const toggle=document.createElement('button');toggle.id='trainer-toggle';toggle.textContent='Mod menu';toggle.title='Insert opens the mod menu';bar.append(toggle);
    const skip=document.createElement('button');skip.textContent='Skip intro · Free Roam';skip.id='skip-opening';bar.append(skip);
    const panel=document.createElement('section');panel.id='trainer-panel';panel.hidden=true;panel.setAttribute('role','dialog');panel.setAttribute('aria-label','Browser Trainer');
    panel.innerHTML='<header><div><strong>Browser Trainer</strong><small>Single-player controls</small></div><button id="trainer-close" aria-label="Close mod menu">×</button></header><nav aria-label="Mod categories" id="trainer-tabs"></nav><div id="trainer-content"></div><p id="trainer-status" role="status">Direct mods wait for an engine acknowledgement.</p><footer>Insert opens or closes this menu.</footer>';
    document.body.append(panel);
    const content=panel.querySelector('#trainer-content'),tabs=panel.querySelector('#trainer-tabs'),status=panel.querySelector('#trainer-status');
    let selected='Money',busy=false;
    const catalog=fetch('/models.json').then(r=>{if(!r.ok)throw Error('Model catalog is missing');return r.json()});
    catalog.catch(()=>{});
    async function native(op,arg,value,label){
      if(busy)return;busy=true;status.textContent='Engine request: '+label+'…';
      try{const result=await StandaloneNative.run(op,arg,value);status.textContent=label+'.';panel.dataset.lastNativeResult=String(result)}
      catch(e){status.textContent=e.message}finally{busy=false}
    }
    function appendNote(text){const p=document.createElement('p');p.textContent=text;content.append(p)}
    async function models(kind){
      appendNote(kind==='vehicles'?'Spawn any vehicle model available in this build. Each selection is checked by the engine.':'Changing a character model can disrupt missions. Human and animal models are checked before loading.');
      const input=document.createElement('input');input.placeholder='Search model or type a model name';input.setAttribute('aria-label','Model name');content.append(input);
      const custom=button(kind==='vehicles'?'Spawn typed model and enter':'Morph into typed model',()=>native(kind==='vehicles'?2:4,StandaloneNative.hash(input.value.trim()),kind==='vehicles'?1:0,input.value.trim()),true);content.append(custom);
      if(kind==='vehicles'){content.append(button('Clear trainer-spawned vehicles',()=>native(12,0,0,'Trainer vehicles cleared'),true));appendNote('A maximum of 12 trainer vehicles can remain spawned. Clear them to release their entities and make room for more.');}
      if(kind==='morphs')for(const [label,model]of [['Michael','player_zero'],['Franklin','player_one'],['Trevor','player_two']])content.append(button('Restore '+label,()=>native(4,StandaloneNative.hash(model),0,label),true));
      const list=document.createElement('div');list.className='model-results';content.append(list);
      try{
        const data=await catalog;if(selected!==(kind==='vehicles'?'Vehicles':'Morphs'))return;
        const entries=data[kind];
        const draw=()=>{list.replaceChildren();const q=input.value.toLowerCase();const found=entries.filter(e=>(e.model+' '+e.label+' '+e.category).toLowerCase().includes(q));
          const p=document.createElement('p');p.textContent=found.length+' models · showing '+Math.min(found.length,60);list.append(p);
          for(const entry of found.slice(0,60))list.append(button(entry.model,()=>native(kind==='vehicles'?2:4,StandaloneNative.hash(entry.model),kind==='vehicles'?1:0,entry.model),true));
        };input.oninput=draw;draw();
      }catch(e){appendNote(e.message)}
    }
    function button(label,action,needsReady=false){const b=document.createElement('button');b.textContent=label;b.addEventListener('click',action);if(needsReady){b.dataset.gameAction='true';b.disabled=!document.body.classList.contains('game-ready')}return b}
    function setOpen(open){panel.hidden=!open;window.StandaloneInput?.controller?.setMenuOpen(open);document.body.classList.toggle('trainer-open',open);if(open)panel.querySelector('#trainer-close').focus()}
    toggle.onclick=()=>setOpen(panel.hidden);panel.querySelector('#trainer-close').onclick=()=>setOpen(false);
    window.addEventListener('keydown',e=>{if(e.code==='Insert'||e.code==='Escape'&&!panel.hidden){e.preventDefault();e.stopImmediatePropagation();setOpen(panel.hidden&&e.code==='Insert')}},{capture:true});
    function reload(mode){const q=new URLSearchParams(location.search);if(mode)q.set('mode',mode);q.delete('newgame');location.replace('/index.html?'+q)}
    function skipMission(){reload('sandbox')}
    skip.onclick=skipMission;
    async function cheat(code){
      if(busy)return;busy=true;
      try{setOpen(false);await StandaloneInput.controller.sendCheat(code);status.textContent='Submitted '+code+'. The game reports whether it was accepted.'}
      catch(e){status.textContent=e.message;setOpen(true)}finally{busy=false}
    }
    function show(name){
      selected=name;bridge.hidden=name!=='Performance';for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.textContent===name));content.replaceChildren();
      if(name==='Money'){
        content.append(button('Set all three wallets to $2 billion',()=>native(1,0,0,'Story wallets updated'),true),button('Lock wallets at $2 billion',()=>native(1,0,1,'Money lock enabled'),true),button('Stop money lock',()=>native(1,0,0,'Money lock disabled'),true));
        appendNote('Direct Story Mode stat writes with readback. Money lock refills the wallets every second while enabled.');
      }else if(name==='Properties'){
        content.append(button('Unlock Story businesses and storage',()=>native(10,0,1,'Story property ownership assigned'),true),button('Read property ownership',()=>native(11,0,0,'Property ownership sampled'),true),button('Undo property changes',()=>native(10,0,0,'Property changes restored'),true));
        appendNote('Unlocks 16 businesses plus the 12 character hangar, marina, helipad and car-garage ownership slots. Keeps existing business owners and assigns eligible characters. Residential safehouses and mission availability follow Story progression. Map markers update over the next few seconds; Read property ownership refreshes their count.');
        const p=document.createElement('p');p.id='property-state';content.append(p);
        const list=document.createElement('div');list.id='property-owners';list.className='model-results';content.append(list);
      }else if(name==='Vehicles'||name==='Morphs'){
        models(name==='Vehicles'?'vehicles':'morphs');
      }else if(name==='Toys'){
        content.append(button('Enable pigeon gun',()=>native(5,0,1,'Pigeon gun enabled'),true),button('Disable pigeon gun',()=>native(5,0,0,'Pigeon gun disabled'),true),button('Launch one pigeon',()=>native(6,0,1,'Pigeon launched'),true));
        content.append(button('Equip carbine · 2000 rounds',()=>native(7,StandaloneNative.hash('WEAPON_CARBINERIFLE'),0,'Carbine equipped'),true),button('Test weapon shot',()=>native(9,0,0,'Native weapon shot'),true));
        appendNote('Firing a weapon launches pigeons. A maximum of 12 birds live for eight seconds; disabling the mod removes its birds. Normal bullets still fire.');
      }else if(groups[name]){
        for(const [label,code]of groups[name])content.append(button(label,()=>cheat(code),true));
      }else if(name==='Game'){
        content.append(button('Skip opening mission · enter Free Roam',skipMission),button('Return to Story Mode',()=>reload('story')));
        const note=document.createElement('p');note.textContent='Free Roam loads the city without Prologue or other missions. Story Mode keeps its normal mission progression; this does not mark Prologue completed in a Story save.';content.append(note);
      }else{
        const current=new URLSearchParams(location.search).get('profile')||'balanced';
        for(const [value,p]of Object.entries(StandalonePerformance.profiles)){
          const b=button(p.label+(value===current?' · selected':'')+' · '+p.res+' / '+p.fps+' FPS',()=>{
            try{localStorage.setItem('gta5web-profile',value)}catch{}
            const q=StandalonePerformance.select(new URLSearchParams(location.search),value);location.replace('/index.html?'+q);
          });content.append(b);
        }
        const note=document.createElement('p');note.textContent='Changing a profile reloads the game. Smooth reduces resolution and targets 30 FPS. Incomplete shader frames keep the previous image.';content.append(note);
        const metrics=document.createElement('p');metrics.id='trainer-frame-stats';metrics.textContent='Incomplete shader frames held: '+(panel.dataset.framesHeld||'0');content.append(metrics);
        content.append(button('Release idle file cache',()=>StandaloneMemoryMonitor.trim()));
        content.append(button('Sample WASM allocator',()=>native(8,0,0,'Allocator sampled'),true));
        const memory=document.createElement('p');memory.id='trainer-memory';content.append(memory);
        appendNote('Cache reads expire after 30 seconds. Empty GPU arenas retire after five idle seconds. WASM linear memory keeps its high-water size; freed engine allocations can be reused.');
      }
    }
    for(const name of ['Money','Vehicles','Morphs','Toys','Properties','Game','Performance',...Object.keys(groups)])tabs.append(button(name,()=>show(name)));
    const bridge=document.createElement('p');bridge.id='native-state';panel.append(bridge);
    setInterval(()=>{
      const s=StandaloneNative.status();bridge.textContent=s?'Direct engine bridge · updates '+s.ticks+' · money lock '+s.moneyLocked+' · pigeon gun '+s.pigeonGun+' · birds '+s.pigeons+' · wallets '+s.wallets.join(', '):'Direct engine bridge loading';
      const ps=document.getElementById('property-state'),pl=document.getElementById('property-owners');
      if(ps){const p=s?.properties;ps.textContent=p?'Owned businesses '+p.owned+'/16 · controller owned blips '+p.controllerOwned+'/15 · purchase stats '+p.stats+'/16 · personal storage '+p.storageOwned+'/12':'Ownership not sampled';
        if(p&&pl){pl.replaceChildren();StandaloneStoryProperties.rows.forEach((row,i)=>{const line=document.createElement('p');line.textContent=row[0]+' · '+(['Michael','Franklin','Trevor'][p.owners[i]]||'Unowned');pl.append(line)})}
      }
      const m=StandaloneMemoryMonitor.snapshot(),el=document.getElementById('trainer-memory');
      panel.dataset.framesHeld=String(m.framesHeld);const frames=document.getElementById('trainer-frame-stats');if(frames)frames.textContent='Incomplete shader frames held: '+m.framesHeld;
      if(el)el.textContent='WASM linear '+m.linearMiB+' MiB · malloc arena '+(m.arenaMiB??'pending')+' MiB / in use '+(m.inUseMiB??'pending')+' MiB · file cache '+Math.round(m.ioBytes/1048576)+' / '+Math.round(m.ioBudget/1048576)+' MiB · GPU arenas '+Math.round(m.gpuArenaBytes/1048576)+' MiB · retired '+Math.round(m.gpuRetiredBytes/1048576)+' MiB · FPS '+Math.round(m.fps)+(m.lastError?' · last error: '+m.lastError:'');
    },1000);
    window.addEventListener('standalone:controls',e=>{for(const b of panel.querySelectorAll('[data-game-action]'))b.disabled=!e.detail.ready});
    show(selected);
    panel.dataset.commandCount=Object.values(groups).reduce((n,g)=>n+g.length,0);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
})();
