// Run with node_modules/.bin/electron tests/browser-engine/mirror-audio.cjs
// on macOS with ffmpeg and xcrun. All media is generated offline in memory.
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const assert = require('node:assert/strict');
require('tsx/cjs');
const { MIRROR_AUDIO_CAPTURE } = require('../../client/browser/mirror-audio.ts');
const { MIRROR_AUDIO_PLAYER } = require('../../server/mirror-audio-view.ts');
const { MIRROR_AUDIO_RATE: rate, MIRROR_AUDIO_FRAMES: frames } = require('../../shared/mirror-audio.ts');
const folder = mkdtempSync(join(tmpdir(), 'linkdeck-audio-'));
app.setPath('userData', join(folder, 'chromium'));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const checks = [];

function fixture(video) {
  const args = ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2'];
  if (video) args.push('-f', 'lavfi', '-i', 'color=c=red:s=80x60:d=2', '-c:v', 'libvpx', '-c:a', 'libopus', '-f', 'webm');
  else args.push('-c:a', 'pcm_s16le', '-f', 'wav');
  return 'data:' + (video ? 'video/webm' : 'audio/wav') + ';base64,' + execFileSync('ffmpeg', [...args, 'pipe:1']).toString('base64');
}

function tone(chunk) {
  const bytes = Buffer.from(chunk, 'base64');
  assert.equal(bytes.length, frames * 2);
  let crossings = 0, power = 0, previous = 0;
  for (let i = 0; i < frames; i++) {
    const sample = bytes.readInt16LE(i * 2) / 32768;
    if (previous < 0 && sample >= 0) crossings++;
    power += sample * sample;
    previous = sample;
  }
  return { hz: crossings * rate / frames, rms: Math.sqrt(power / frames) };
}

function verifyWebKit(chunk) {
  const cases = join(folder, 'cases.json'), manifest = join(folder, 'stores.txt'), runner = join(folder, 'webkit-audio.swift');
  // The harness has no human tapping its web view. Configure native autoplay
  // explicitly and measure actual rendered samples with WebKit's analyser.
  const swift = readFileSync('tests/browser-engine/webkit.swift', 'utf8')
    .replace('config.websiteDataStore=store!', 'config.websiteDataStore=store!;config.mediaTypesRequiringUserActionForPlayback=[]')
    .replace('window.contentView=web', 'window.contentView=web;window.alphaValue=0.01;window.orderBack(nil)');
  writeFileSync(runner, swift);
  const html = `<!doctype html><script>(async()=>{
    const player=(${MIRROR_AUDIO_PLAYER})();let analyser;
    const connect=AudioNode.prototype.connect;
    AudioNode.prototype.connect=function(to,...args){
      if(this instanceof AudioBufferSourceNode&&to===this.context.destination){
        if(!analyser){analyser=this.context.createAnalyser();analyser.fftSize=2048;}
        connect.call(this,analyser);
      }
      return connect.call(this,to,...args);
    };
    await player.enable();player.push(Array(5).fill(${JSON.stringify(chunk)}));
    const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    let peakHz=0,peakDb=-Infinity;
    for(let i=0;i<15&&peakDb<-50;i++){
      await sleep(20);const db=new Float32Array(analyser.frequencyBinCount);analyser.getFloatFrequencyData(db);
      peakDb=Math.max(...db);peakHz=db.indexOf(peakDb)*analyser.context.sampleRate/analyser.fftSize;
    }
    player.reset();const cursor=analyser.context.currentTime;await sleep(150);
    const tail=new Float32Array(analyser.fftSize);analyser.getFloatTimeDomainData(tail);
    const quiet=tail.every(s=>Math.abs(s)<0.001),running=analyser.context.currentTime>cursor;
    let invalid=false;try{player.push(['bad']);}catch{invalid=true;}
    await player.close();__testReport({pass:Math.abs(peakHz-440)<30&&peakDb>-50&&quiet&&running&&invalid,peakHz,peakDb,quiet,running,invalid});
  })().catch(e=>__testReport({pass:false,error:String(e)}));</script>`;
  writeFileSync(cases, JSON.stringify([{ name:'render source PCM', origin:'https://viewer.test/', html }]));
  try {
    const output = execFileSync('xcrun', ['swift', runner, cases, manifest], { encoding:'utf8', timeout:60000 });
    const [{ result }] = JSON.parse(output);
    assert.equal(result.pass, true, JSON.stringify(result));
    checks.push({ engine:'WKWebView', ...result });
  } finally {
    if (existsSync(manifest)) execFileSync('xcrun', ['swift', runner, '--cleanup', manifest], { timeout:30000 });
  }
}

app.whenReady().then(async () => {
  const source = new BrowserWindow({ show:false, webPreferences:{ sandbox:true, backgroundThrottling:false } });
  await source.loadURL('about:blank');
  const evalSource = expression => source.webContents.executeJavaScript(expression, true);
  await evalSource(`window.capture=(${MIRROR_AUDIO_CAPTURE})();window.captured=[];
    const original=HTMLMediaElement.prototype.captureStream;
    HTMLMediaElement.prototype.captureStream=function(){
      const stream=original.call(this);captured.push(stream);return stream;
    };void 0;`);
  const read = () => evalSource('capture.read()');
  async function sample() {
    const start = Date.now();
    while (Date.now() < start + 5000) {
      const { chunks, warning } = await read(); assert.equal(warning, undefined);
      for (const chunk of chunks) {
        const stats = tone(chunk);
        if (Math.abs(stats.hz - 440) < 15 && stats.rms > 0.02) return { chunk, ...stats };
      }
      await wait(60);
    }
    throw new Error('Timed out waiting for decoded source media samples');
  }
  let audio;
  for (const tag of ['audio', 'video']) {
    await evalSource(`window.media=document.createElement('${tag}');document.body.append(media);media.loop=true;
      media.src=${JSON.stringify(fixture(tag === 'video'))};media.play()`);
    const full = await sample();
    if (tag === 'audio') audio = full.chunk;
    await evalSource('media.volume=0.5');
    // Let the previous gain and partially rendered Web Audio blocks drain.
    await read(); await wait(400); await read();
    const half = await sample();
    assert.ok(Math.abs(half.rms/full.rms - 0.5) < 0.09, 'element volume followed: ' + half.rms/full.rms);
    await evalSource('media.muted=true');
    assert.deepEqual((await read()).chunks, []);
    assert.equal(await evalSource('captured.at(-1).active'), false);
    await evalSource('media.muted=false');
    await sample(); await evalSource('media.pause()');
    assert.deepEqual((await read()).chunks, []);
    await evalSource('media.remove()');
    checks.push({ engine:'Chromium', tag, hz:full.hz, rms:full.rms, volumeRatio:half.rms/full.rms, mutedAndPaused:true });
  }
  await evalSource(`(async()=>{window.live=document.createElement('audio');document.body.append(live);
    window.ctx=new AudioContext();await ctx.resume();const tone=ctx.createOscillator(),dest=ctx.createMediaStreamDestination();
    tone.connect(dest);tone.start();live.srcObject=dest.stream;await live.play();})()`);
  const before = await evalSource('captured.length');
  const skipped = await read();
  assert.match(skipped.warning, /实时流/); assert.deepEqual(skipped.chunks, []);
  assert.equal(await evalSource('captured.length'), before);
  await evalSource('capture.close();live.remove();ctx.close()');
  verifyWebKit(audio);
  console.log(JSON.stringify({ pass:true, checks }));
}).catch(error => { console.error(error);process.exitCode=1; }).finally(() => {
  app.on('quit', () => rmSync(folder,{recursive:true,force:true}));
  app.exit(process.exitCode || 0);
});
