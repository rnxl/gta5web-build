// Node-only integration witness for actual generated loader error handlers.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const workers=[],messages=[],listeners={};
class Worker{constructor(url){this.url=url;workers.push(this)}postMessage(){}terminate(){}}
const self={Worker,location:{origin:'http://localhost',href:'http://localhost/runtime/loader.js'},addEventListener:(type,fn)=>listeners[type]=fn,postMessage:()=>{}};
vm.runInNewContext(fs.readFileSync(process.argv[2],'utf8'),{
  self,Worker,navigator:{hardwareConcurrency:2},URLSearchParams,URL,console:{log(){},warn(){},error(){}},
  BroadcastChannel:class{constructor(name){this.name=name}postMessage(data){messages.push({name:this.name,data})}},
  MessageChannel:class{},importScripts:()=>{throw Error('Engine must not be started by this error-handler test')},setTimeout,clearTimeout
});
self.onmessage({data:{session:'fixture',diagnostics:true}});
assert.match(workers[0].url,/diagnostics=1/);workers[0].onerror({message:'GPU startup failed'});workers[1].onerror({message:'IO startup failed'});workers[1].onmessageerror();
listeners.unhandledrejection({reason:Error('loader rejection')});
assert.equal(messages.filter(m=>m.name==='game-health-fixture').length,4);assert.ok(messages.every(m=>m.data.fatal&&m.data.recovery==='reload'));
