import { MIRROR_AUDIO_FRAMES, MIRROR_AUDIO_MAX_BLOCKS, MIRROR_AUDIO_RATE } from '../../shared/mirror-audio.ts';

// Executed in the selected document. Capture only existing DOM media output.
// A MediaElementAudioSourceNode would permanently reroute the site's player.
export const MIRROR_AUDIO_CAPTURE = String.raw`function() {
  const rate=${MIRROR_AUDIO_RATE}, frames=${MIRROR_AUDIO_FRAMES}, capacity=${MIRROR_AUDIO_MAX_BLOCKS};
  const sources=new Map(), blocks=[];
  let context, processor, lastRead=0, expiry, failure='';
  function detach(entry) {
    entry.source?.disconnect();entry.gain?.disconnect();
    for(const track of entry.stream.getTracks())track.stop();
  }
  function close() {
    clearTimeout(expiry);
    for(const entry of sources.values())detach(entry);
    sources.clear();blocks.length=0;
    if(processor){processor.onaudioprocess=null;processor.disconnect();processor=null;}
    if(context){const old=context;context=null;if(old.state!=='closed')void old.close().catch(error=>{failure=error.message;});}
  }
  function start() {
    context=new AudioContext({sampleRate:rate});
    // Source pages may forbid worker/blob scripts through their CSP. This tap
    // emits silence into the graph so the original sound is never duplicated.
    processor=context.createScriptProcessor(frames,1,1);
    processor.onaudioprocess=event=>{
      if(!sources.size)return;
      const samples=event.inputBuffer.getChannelData(0), bytes=new Uint8Array(frames*2), view=new DataView(bytes.buffer);
      for(let i=0;i<frames;i++)view.setInt16(i*2,Math.round(Math.max(-1,Math.min(1,samples[i]))*32767),true);
      if(blocks.length===capacity)blocks.shift();
      blocks.push(btoa(String.fromCharCode(...bytes)));
    };
    processor.connect(context.destination);
    if(context.state==='suspended'){const current=context;void current.resume().catch(error=>{if(current===context)failure=error.message;});}
  }
  function read() {
    clearTimeout(expiry);expiry=setTimeout(close,3000);
    if(failure)throw new Error(failure);
    const now=performance.now();
    if(now-lastRead>750)blocks.length=0;
    lastRead=now;
    let warning='';
    const live=new Set(Array.from(document.querySelectorAll('audio,video')).filter(el=>!el.paused&&!el.ended&&!el.muted&&el.volume>0));
    for(const [el,entry] of sources)if(!live.has(el)||el.currentSrc!==entry.url||el.srcObject||el.mediaKeys){
      detach(entry);sources.delete(el);blocks.length=0;
    }
    for(const el of live) {
      let entry=sources.get(el);
      if(!entry){
        // Live streams may contain microphone or screen capture. They can also
        // return application-owned tracks whose stop() would affect the call.
        if(el.srcObject||el.mediaKeys){warning='实时流或受保护媒体的声音不支持镜像';continue;}
        if(!el.currentSrc||el.readyState<2)continue;
        if(sources.size>=16){warning='最多同时镜像 16 个媒体元素的声音';break;}
        try{
          const stream=el.captureStream();
          for(const track of stream.getVideoTracks())track.stop();
          entry={stream,url:el.currentSrc,track:null,source:null,gain:null};sources.set(el,entry);
        }catch(error){warning='无法读取页面媒体音轨：'+error.message;continue;}
      }
      const track=entry.stream.getAudioTracks().find(track=>track.readyState==='live'&&track.enabled);
      if(entry.track!==track){
        entry.source?.disconnect();entry.gain?.disconnect();entry.source=null;entry.gain=null;entry.track=track;
        if(track){
          if(!context)start();
          entry.source=context.createMediaStreamSource(new MediaStream([track]));entry.gain=context.createGain();
          entry.source.connect(entry.gain);entry.gain.connect(processor);
        }
      }
      if(entry.gain)entry.gain.gain.value=el.volume;
    }
    if(!sources.size&&context)close();
    if(context?.state==='suspended')warning='源页面需要交互才能启用音频';
    return {chunks:blocks.splice(0),...(warning?{warning}:{})};
  }
  return {read,close};
}`;
