const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),{spawn}=require('node:child_process');
let dir,child,origin;
before(async()=>{
  dir=fs.mkdtempSync(path.join(os.tmpdir(),'gta5web-static-test-'));
  fs.copyFileSync(__dirname+'/static-runtime/static-server.cjs',path.join(dir,'static-server.cjs'));
  fs.writeFileSync(path.join(dir,'index.html'),'static fixture');
  fs.writeFileSync(path.join(dir,'engine.wasm'),Buffer.from([0,97,115,109,1,0,0,0]));
  fs.writeFileSync(path.join(dir,'game-shell.css'),'body{color:white}');
  fs.mkdirSync(path.join(dir,'b'));fs.mkdirSync(path.join(dir,'b','test'));
  fs.writeFileSync(path.join(dir,'b','test','engine.js'),'const pinned=true;');
  fs.mkdirSync(path.join(dir,'runtime'));fs.writeFileSync(path.join(dir,'runtime','game-'+'a'.repeat(64)+'.wasm'),Buffer.from([0,97,115,109,1,0,0,0]));
  child=spawn(process.execPath,[path.join(dir,'static-server.cjs'),'0'],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  origin=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Server did not start')),5000);
    child.stdout.on('data',data=>{const m=String(data).match(/http:\/\/localhost:(\d+)/);if(m){clearTimeout(timer);resolve('http://127.0.0.1:'+m[1])}});
    child.on('error',reject);
  });
});
after(async()=>{
  if(child){const done=new Promise(resolve=>child.once('exit',resolve));child.kill();await done;}
  if(dir){for(const name of ['static-server.cjs','index.html','engine.wasm','game-shell.css','b/test/engine.js','runtime/game-'+'a'.repeat(64)+'.wasm'])fs.unlinkSync(path.join(dir,name));fs.rmdirSync(path.join(dir,'runtime'));fs.rmdirSync(path.join(dir,'b','test'));fs.rmdirSync(path.join(dir,'b'));fs.rmdirSync(dir)}
});
test('static host returns entry point and isolation headers',async()=>{
  const r=await fetch(origin+'/');assert.equal(r.status,200);assert.equal(await r.text(),'static fixture');
  assert.equal(r.headers.get('Cross-Origin-Opener-Policy'),'same-origin');assert.equal(r.headers.get('Cross-Origin-Embedder-Policy'),'require-corp');
});
test('WASM byte range keeps signature, length and MIME type',async()=>{
  const r=await fetch(origin+'/engine.wasm',{headers:{Range:'bytes=0-3'}});
  assert.equal(r.status,206);assert.equal(r.headers.get('Content-Type'),'application/wasm');assert.equal(r.headers.get('Content-Range'),'bytes 0-3/8');
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())],[0,97,115,109]);
});
test('suffix and unsatisfiable ranges follow HTTP semantics',async()=>{
  const tail=await fetch(origin+'/engine.wasm',{headers:{Range:'bytes=-2'}});assert.equal(tail.status,206);assert.equal((await tail.arrayBuffer()).byteLength,2);
  const bad=await fetch(origin+'/engine.wasm',{headers:{Range:'bytes=99-'}});assert.equal(bad.status,416);assert.equal(bad.headers.get('Content-Range'),'bytes */8');
});
test('HEAD returns metadata without a response body',async()=>{
  const r=await fetch(origin+'/engine.wasm',{method:'HEAD'});assert.equal(r.headers.get('Content-Length'),'8');assert.equal((await r.arrayBuffer()).byteLength,0);
});
test('the static server does not implement a batch API',async()=>{
  const r=await fetch(origin+'/data/batch',{method:'POST',body:'[]'});assert.equal(r.status,405);
});
test('game UI styles use a browser-compatible CSS MIME type',async()=>{
  const r=await fetch(origin+'/game-shell.css');assert.equal(r.headers.get('Content-Type'),'text/css');assert.equal(await r.text(),'body{color:white}');
});
test('encoded Windows traversal cannot escape the static root',async()=>{
  const r=await fetch(origin+'/%2e%2e%5cprivate');assert.ok(r.status===403||r.status===404);
});
test('pinned engine assets are cacheable while the edited UI revalidates',async()=>{
  const asset=await fetch(origin+'/b/test/engine.js');assert.match(asset.headers.get('Cache-Control'),/immutable/);
  const adapted=await fetch(origin+'/runtime/game-'+'a'.repeat(64)+'.wasm');assert.match(adapted.headers.get('Cache-Control'),/immutable/);assert.equal(adapted.headers.get('Content-Type'),'application/wasm');
  const page=await fetch(origin+'/');assert.equal(page.headers.get('Cache-Control'),'no-cache');
});
