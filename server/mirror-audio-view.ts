import { MIRROR_AUDIO_FRAMES, MIRROR_AUDIO_MAX_BLOCKS, MIRROR_AUDIO_RATE } from '../shared/mirror-audio.ts';

// Runs only in the trusted outer viewer. reset() silences scheduled buffers
// immediately on navigation without discarding a user's already unlocked context.
export const MIRROR_AUDIO_PLAYER = String.raw`function() {
  const rate=${MIRROR_AUDIO_RATE},frames=${MIRROR_AUDIO_FRAMES},capacity=${MIRROR_AUDIO_MAX_BLOCKS},playing=new Set();
  let context,next=0;
  function reset(){
    for(const node of playing){node.onended=null;node.stop();node.disconnect();}
    playing.clear();next=0;
  }
  async function enable(){
    if(!context)context=new AudioContext();
    await context.resume();
    if(context.state!=='running')throw new Error('当前浏览器未允许播放声音');
  }
  function push(chunks){
    if(!Array.isArray(chunks)||chunks.length>capacity)throw new Error('镜像音频块数量无效');
    if(!context||context.state!=='running')throw new Error('当前浏览器的音频播放已暂停');
    if(next>context.currentTime+frames/rate*capacity)reset();
    for(const chunk of chunks){
      if(typeof chunk!=='string'||chunk.length!==Math.ceil(frames*2/3)*4)throw new Error('镜像音频块长度无效');
      const binary=atob(chunk);
      if(binary.length!==frames*2)throw new Error('镜像音频采样数无效');
      const buffer=context.createBuffer(1,frames,rate),samples=buffer.getChannelData(0);
      for(let i=0;i<frames;i++){
        const bits=binary.charCodeAt(i*2)|(binary.charCodeAt(i*2+1)<<8);
        samples[i]=(bits>=32768?bits-65536:bits)/32768;
      }
      const node=context.createBufferSource();node.buffer=buffer;node.connect(context.destination);
      node.onended=()=>{playing.delete(node);node.disconnect();};playing.add(node);
      next=Math.max(context.currentTime+0.02,next);node.start(next);next+=buffer.duration;
    }
  }
  function close(){reset();if(context){const old=context;context=null;return old.close();}}
  return {enable,push,reset,close};
}`;
