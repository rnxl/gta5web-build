(function(){
  'use strict';
  const groups={
    Player:[['Health & armour','TURTLE'],['Invincibility (5 minutes)','PAINKILLER'],['Fast run','CATCHME'],['Fast swim','GOTGILLS'],['Super jump','HOPTOIT'],['Recharge special ability','POWERUP'],['Parachute','SKYDIVE']],
    Weapons:[['Weapons & ammo','TOOLUP'],['Explosive ammo','HIGHEX'],['Flaming ammo','INCENDIARY'],['Explosive melee','HOTHANDS'],['Slow-motion aiming','DEADEYE']],
    Vehicles:[['Spawn Comet','COMET'],['Spawn Rapid GT','RAPIDGT'],['Spawn Sanchez','OFFROAD'],['Spawn PCJ-600','ROCKET'],['Spawn BMX','BANDIT'],['Spawn Buzzard','BUZZOFF'],['Spawn stunt plane','BARNSTORM'],['Low-grip driving','SNOWDAY']],
    World:[['Lower wanted level','LAWYERUP'],['Raise wanted level','FUGITIVE'],['Change weather','MAKEITRAIN'],['Moon gravity','FLOATER'],['Slow motion','SLOWMO']]
  };
  function mount(){
    const bar=document.getElementById('game-mode-bar');if(!bar)return;
    const toggle=document.createElement('button');toggle.id='trainer-toggle';toggle.textContent='Mod menu';toggle.title='Insert opens the mod menu';bar.append(toggle);
    const skip=document.createElement('button');skip.textContent='Skip intro · Free Roam';skip.id='skip-opening';bar.append(skip);
    const panel=document.createElement('section');panel.id='trainer-panel';panel.hidden=true;panel.setAttribute('role','dialog');panel.setAttribute('aria-label','Browser Trainer');
    panel.innerHTML='<header><div><strong>Browser Trainer</strong><small>Single-player controls</small></div><button id="trainer-close" aria-label="Close mod menu">×</button></header><nav aria-label="Mod categories" id="trainer-tabs"></nav><div id="trainer-content"></div><p id="trainer-status" role="status">Native cheats can be restricted during missions.</p><footer>Insert opens or closes this menu.</footer>';
    document.body.append(panel);
    const content=panel.querySelector('#trainer-content'),tabs=panel.querySelector('#trainer-tabs'),status=panel.querySelector('#trainer-status');
    let selected='Player',busy=false;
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
      selected=name;for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.textContent===name));content.replaceChildren();
      if(groups[name]){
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
      }
    }
    for(const name of [...Object.keys(groups),'Game','Performance'])tabs.append(button(name,()=>show(name)));
    window.addEventListener('standalone:controls',e=>{for(const b of panel.querySelectorAll('[data-game-action]'))b.disabled=!e.detail.ready});
    new BroadcastChannel('game-fps').onmessage=e=>{panel.dataset.framesHeld=String(e.data.shaderFramesHeld||0);const metrics=document.getElementById('trainer-frame-stats');if(metrics)metrics.textContent='Incomplete shader frames held: '+panel.dataset.framesHeld};
    show(selected);
    panel.dataset.commandCount=Object.values(groups).reduce((n,g)=>n+g.length,0);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
})();
