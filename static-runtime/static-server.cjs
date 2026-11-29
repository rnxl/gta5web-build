// Optional local static file host. No upstream requests, proxy, or game API.
const http=require('node:http'), fs=require('node:fs'), path=require('node:path');
const root=path.resolve(__dirname), port=Number(process.argv.slice(2).find(arg=>/^\d+$/.test(arg))??8080);
const plain=process.argv.includes('--plain');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.json':'application/json','.woff':'font/woff','.png':'image/png','.webp':'image/webp'};
const server=http.createServer(async(req,res)=>{
  const headers=plain?{'Accept-Ranges':'bytes'}:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cross-Origin-Resource-Policy':'same-origin','Accept-Ranges':'bytes'};
  try{
    const url=new URL(req.url,'http://localhost'), decoded=decodeURIComponent(url.pathname);
    const file=path.resolve(root,'.'+(decoded==='/'?'/index.html':decoded));
    const relative=path.relative(root,file);
    if(relative.startsWith('..')||path.isAbsolute(relative)||decoded.includes('\0')){res.writeHead(403,headers);res.end();return;}
    if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405,headers);res.end();return;}
    const info=await fs.promises.stat(file);
    if(!info.isFile()) throw new Error('Not a file');
    let start=0,end=info.size-1,status=200;
    if(req.headers.range){
      const match=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if(!match||!match[1]&&!match[2]){res.writeHead(416,{...headers,'Content-Range':`bytes */${info.size}`});res.end();return;}
      start=match[1]?Number(match[1]):Math.max(0,info.size-Number(match[2]));
      end=match[1]&&match[2]?Math.min(end,Number(match[2])):end;
      if(start>end||start>=info.size){res.writeHead(416,{...headers,'Content-Range':`bytes */${info.size}`});res.end();return;}
      status=206;headers['Content-Range']=`bytes ${start}-${end}/${info.size}`;
    }
    headers['Content-Type']=types[path.extname(file)]||'application/octet-stream';
    headers['Content-Length']=String(Math.max(0,end-start+1));
    // Versioned source engine assets can reuse the browser's compiled-code cache.
    // Adapted runtime scripts and UI remain revalidated after local updates.
    if(/^\/b\/[a-zA-Z0-9]+\//.test(url.pathname)||/^\/runtime\/game-[0-9a-f]{64}\.wasm$/.test(url.pathname))headers['Cache-Control']='public, max-age=31536000, immutable';
    else if(url.pathname==='/'||/\.(?:html|js|css)$/.test(url.pathname))headers['Cache-Control']='no-cache';
    if(url.pathname.endsWith('standalone-sw.js')||url.pathname.endsWith('package-state.json'))headers['Cache-Control']='no-store';
    res.writeHead(status,headers);
    if(req.method==='HEAD'||!info.size){res.end();return;}
    const stream=fs.createReadStream(file,{start,end});
    res.on('close',()=>stream.destroy());stream.on('error',()=>res.destroy());stream.pipe(res);
  }catch{if(!res.headersSent)res.writeHead(404,headers);res.end();}
});
server.on('error',error=>{console.error('Static host could not start: '+error.message+'\nUse Start-Static.cmd 8081 to choose a different port.');process.exitCode=1});
server.listen(port,'127.0.0.1',()=>{
  const address=`http://localhost:${server.address().port}/`;
  console.log(`Static WASM package: ${address} (Ctrl+C to stop)`);
  if(process.argv.includes('--open')){
    const {spawn}=require('node:child_process');
    const [command,args]=process.platform==='win32'?['rundll32.exe',['url.dll,FileProtocolHandler',address]]:process.platform==='darwin'?['open',[address]]:['xdg-open',[address]];
    const child=spawn(command,args,{windowsHide:true,detached:true,stdio:'ignore'});child.on('error',()=>console.log('Open '+address+' in your browser.'));child.unref();
  }
});
