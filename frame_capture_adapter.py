"""Opt-in GPU evidence adapter. Apply after presentation and MSAA adaptations."""
from runtime_adapters import once


def adapt_frame_capture(gpu):
    gpu = once(gpu, "const RING_DATA = 64;", r"""
let standaloneFrameCapture=null;
function standaloneCaptureCommitted(sample){
  try{standaloneFrameCapture?.committed(sample)}catch{}
}
if(typeof self!=='undefined'&&new URLSearchParams(self.location.search).get('diagnostics')==='1'){
  try{
    importScripts('/gpu-frame-capture.js');
    const channel=new BroadcastChannel('game-capture-'+new URLSearchParams(self.location.search).get('session'));
    standaloneFrameCapture=StandaloneFrameCapture.createRecorder({getDevice:()=>device,notify:event=>channel.postMessage(event)});
    channel.onmessage=event=>{try{standaloneFrameCapture.command(event.data)}catch{}};
  }catch{}
}
const RING_DATA = 64;""")
    gpu = once(gpu, "notify:standalonePresentationNotify,strictSkippedDraws:",
               "onCommit:standaloneCaptureCommitted,notify:standalonePresentationNotify,strictSkippedDraws:")
    return gpu
