/* Open the local game muted in a separate browser, reusing a running host. */
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const root=path.join(__dirname,'standalone'),work=path.join(__dirname,'work');
const port=Number(process.argv.slice(2).find(x=>/^\d+$/.test(x))||8080);
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Choose a localhost port from 1024 to 65535.');
const url=`http://localhost:${port}/?profile=smooth&muted=1`;
async function status(){try{const r=await fetch(`http://127.0.0.1:${port}/package-state.json`,{signal:AbortSignal.timeout(1500)});if(!r.ok)return null;return await r.json()}catch{return null}}
async function main(){
  const state=JSON.parse(fs.readFileSync(path.join(root,'package-state.json'),'utf8'));
  if(!state.ready)throw Error('Prepare the standalone package before launching the game.');
  let current=await status();
  if(!current){
    if(process.argv.includes('--check'))throw Error('The local server is not running.');
    fs.mkdirSync(work,{recursive:true});
    const out=fs.openSync(path.join(work,'localhost-server.log'),'a'),err=fs.openSync(path.join(work,'localhost-server-error.log'),'a');
    const child=spawn(process.execPath,[path.join(root,'static-server.cjs'),String(port)],{cwd:root,detached:true,windowsHide:true,stdio:['ignore',out,err]});
    await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)});child.unref();fs.closeSync(out);fs.closeSync(err);
    for(let i=0;i<30&&!current;i++){await new Promise(r=>setTimeout(r,200));current=await status()}
  }
  if(!current?.ready||current.build!==state.build)throw Error('The selected port does not serve this prepared GTA5Web build.');
  const candidates=[process.env['ProgramFiles(x86)'],process.env.ProgramFiles,process.env.LOCALAPPDATA].filter(Boolean).map(p=>path.join(p,'Microsoft','Edge','Application','msedge.exe'));
  const edge=candidates.find(p=>fs.existsSync(p));
  if(process.argv.includes('--check')){console.log(JSON.stringify({url,ready:true,build:current.build,browser:edge||'default',opensBrowser:false}));return}
  const child=edge?spawn(edge,['--no-first-run','--app='+url],{detached:true,windowsHide:true,stdio:'ignore'}):spawn('rundll32.exe',['url.dll,FileProtocolHandler',url],{detached:true,windowsHide:true,stdio:'ignore'});
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)});child.unref();console.log('Muted game: '+url);
}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1});
