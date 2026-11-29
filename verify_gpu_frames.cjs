/* Optional native Dawn verification. This exercises GPU textures, not a browser canvas. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {create, globals} = require(process.env.WEBGPU_MODULE || './work/gpu-verification/node_modules/webgpu');
Object.assign(globalThis, globals);
const {createPresenter} = require('./static-runtime/game-presentation.js');
const {createHealth} = require('./static-runtime/gpu-health.js');

async function verify() {
  const gpu = create(['backend=d3d12']);
  const adapter = await gpu.requestAdapter();
  assert(adapter, 'A D3D12 WebGPU adapter is required');
  const device = await adapter.requestDevice();
  const faults = [], notices = [], unexpected = [];
  device.addEventListener('uncapturederror', e => unexpected.push(e.error.message));
  const health = createHealth({report: event => faults.push(event)});
  device.lost.then(info => health.fault('device-lost', info.message || info.reason, {fatal: true}));
  const bufferVerification=await require('./verify_gpu_buffers.cjs')(device);
  const frameCaptureVerification=await require('./verify_frame_capture.cjs')(device);
  const canvas = {width: 8, height: 8};
  let surface = null, configurations = 0, pendingEncoder = null;
  const format = 'rgba8unorm';
  const context = {
    configure() {
      configurations++;
      surface?.destroy();
      surface = device.createTexture({size: [canvas.width, canvas.height], format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC});
    },
    getCurrentTexture() { return surface; }
  };
  function encoder() { return pendingEncoder ||= device.createCommandEncoder(); }
  function flush() {
    if (pendingEncoder) { const e = pendingEncoder; pendingEncoder = null; device.queue.submit([e.finish()]); }
  }
  const presenter = createPresenter({device, canvas, context, format, encoder, flush, health,
    notify: event => notices.push(event)});
  const sources = [];
  function source(color, width=8, height=8) {
    const texture = device.createTexture({size: [width, height], format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
    const pixel = color.concat(255), bytes = Uint8Array.from({length: width*height*4}, (_,i) => pixel[i%4]);
    device.queue.writeTexture({texture}, bytes, {bytesPerRow: width*4}, [width,height]);
    sources.push(texture);
    return {source: texture, width, height, sampleCount: 1, skipped: 0, pendingSkipped: 0, errors: 0};
  }
  async function pixels() {
    const buffer = device.createBuffer({size: 256*canvas.height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
    const e = device.createCommandEncoder();
    e.copyTextureToBuffer({texture: surface}, {buffer, bytesPerRow: 256}, [canvas.width,canvas.height]);
    device.queue.submit([e.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const mapped=new Uint8Array(buffer.getMappedRange()),value=[];
    for(let y=0;y<canvas.height;y++)value.push(...mapped.slice(y*256,y*256+canvas.width*4));
    buffer.unmap();buffer.destroy();return value;
  }
  async function pixel(){return (await pixels()).slice(0,4)}
  const checks = [];
  async function check(name, sample, expected) {
    await presenter.present(sample);
    assert.deepEqual(await pixel(), expected.concat(255), name);
    checks.push(name);
  }
  presenter.beginFrame();
  const asymmetric=source([0,0,0],2,2);
  const pattern=new Uint8Array([255,0,0,255,0,255,0,255,0,0,255,255,250,220,10,255]);
  device.queue.writeTexture({texture:asymmetric.source},pattern,{bytesPerRow:8},[2,2]);
  await presenter.present(asymmetric);
  assert.deepEqual(await pixels(),Array.from(pattern));
  checks.push('Asymmetric image preserves orientation and all four color channels');
  await check('First valid frame publishes', source([210,30,60]), [210,30,60]);
  const firstConfigurations = configurations;
  for (let i=0;i<100;i++) {
    const color = [i%256,(i*3)%256,(i*7)%256];
    await presenter.present(source(color));
  }
  assert.equal(configurations,firstConfigurations,'Stable dimensions never reconfigure or clear the surface');
  assert.deepEqual(await pixel(),[99,41,181,255]);
  checks.push('100 valid frames retain fixed surface configuration');
  presenter.inject('hold-next-frame');
  await check('Withheld candidate retains last published pixels',source([0,0,0]),[99,41,181]);
  await check('Missing render target retains last published pixels',{width:8,height:8},[99,41,181]);
  await check('Intentional complete black frame is accepted',source([0,0,0]),[0,0,0]);
  await check('Normal frame recovers after missing target',source([50,190,80]),[50,190,80]);
  const badBuffer=device.createBuffer({size:16,usage:GPUBufferUsage.COPY_DST});
  device.queue.writeBuffer(badBuffer,1,new Uint8Array(4));
  await check('Actual scoped GPU validation error retains published pixels',source([240,220,10]),[50,190,80]);
  assert(faults.some(e=>e.kind==='validation'),'Real Dawn validation fault was reported');
  badBuffer.destroy();
  await check('Rendering recovers after actual GPU validation error',source([60,70,200]),[60,70,200]);
  await check('A complete resized candidate publishes',source([20,170,200],16,12),[20,170,200]);
  assert.equal(configurations,firstConfigurations+1);
  assert.equal(presenter.snapshot().historyBytes,16*12*4+8*8*4);
  checks.push('History memory is bounded to two frame textures');
  await device.queue.onSubmittedWorkDone();
  assert.deepEqual(unexpected,[],'All injected validation faults stay captured');
  const beforeLoss=presenter.snapshot().published;
  device.destroy();
  await device.lost;
  await presenter.present({source:sources.at(-1),width:16,height:12});
  assert(health.snapshot().fatal);
  assert.equal(presenter.snapshot().published,beforeLoss);
  checks.push('Actual GPU device destruction prevents further frame publication');
  const finalPresentation=presenter.snapshot();
  presenter.destroy();
  for(const texture of sources)texture.destroy();
  const info=adapter.info;
  return {passed:true,evidence:'exercised: native Dawn GPU textures; browser canvas and GTA driving are separate checks',
    inputs:Object.fromEntries(['static-runtime/game-presentation.js','static-runtime/gpu-health.js','standalone/runtime/wgpu_worker.js'].map(file=>
      [file,crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname,file))).digest('hex')])),
    runtime:'webgpu@0.6.2',backend:'d3d12',adapter:{vendor:info.vendor,architecture:info.architecture,device:info.device,description:info.description},
    checks,bufferVerification,frameCaptureVerification,configurations,finalPresentation,faults:faults.map(e=>({kind:e.kind,message:e.message})),
    unexpectedErrors:unexpected};
}
verify().then(report=>{
  const target=path.join(__dirname,'verification','gpu-frame-retention.json');
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.writeFileSync(target,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report,null,2));
}).catch(error=>{console.error(error);process.exitCode=1});
