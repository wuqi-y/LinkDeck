import { MIRROR_AUDIO_PLAYER } from './mirror-audio-view.ts';
import { MIRROR_TOP_LAYER_VIEW } from './mirror-top-layer-view.ts';
import { SITE_URL_RUNTIME } from '../shared/site-resource.ts';
import { MIRROR_DIALOG_VIEW } from './mirror-dialog-view.ts';
import { MIRROR_FILE_CHUNK_BYTES, MIRROR_FILE_MAX_BYTES, MIRROR_FILE_MAX_COUNT, MIRROR_FILE_TOTAL_BYTES } from '../shared/mirror-files.ts';

export function mirrorCsp(control: string) {
  // Only LinkDeck's runtime executes. The nested rrweb frame additionally omits
  // allow-scripts, so recorded markup cannot acquire the outer page's privileges.
  return `default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self' about:; media-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors ${control}`;
}

const runtime = String.raw`(() => {
  const root=document.getElementById('mirror'), stage=document.getElementById('stage'), layers=document.getElementById('surfaces'), interaction=document.getElementById('interaction'), status=document.getElementById('status'), input=document.getElementById('input');
  const urls=${SITE_URL_RUNTIME}, decoder=new TextDecoder('utf-8',{fatal:true}), MAX_EVENT_BYTES=32*1024*1024, WHEEL_LINE_PIXELS=16, TOUCH_SLOP=8, TOUCH_HOLD_MS=400;
  let player, documentId='', sourceUrl='', after=0, inputSequence=0, stopped=false, ready=false, assembly=null, inputQueue=Promise.resolve(), sourceWidth=1, sourceHeight=1, scale=1, composing=false, compositionText='', compositionTime=0, lastKeyTime=-Infinity, lastKey='', lastMove=0;
  const images=new Map(), controller=new AbortController();let touch=null, editor=null, suppressedPointer=null, chooser=null, fileDialog=null, uploadBusy=false, clipboardBusy=false;
  const topLayer=(${MIRROR_TOP_LAYER_VIEW})();
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  ${MIRROR_DIALOG_VIEW}
  const controlOrigin=document.body.dataset.controlOrigin;
  const notifyToolbar=data=>{if(controlOrigin && parent!==window)parent.postMessage({type:'linkdeck-toolbar',...data},controlOrigin);};
  let historyKey='',historyRequest=0;
  function toolbarState() {
    if(!controlOrigin)return;
    const key=ready?documentId+' '+sourceUrl:'';
    if(key===historyKey)return;
    historyKey=key;
    const request=++historyRequest;
    notifyToolbar({ready,back:false,forward:false});
    if(!ready)return;
    json('/__linkdeck/history').then(history=>{
      if(!stopped&&request===historyRequest)notifyToolbar({ready:true,back:history.back,forward:history.forward});
    }).catch(error=>{if(!stopped&&request===historyRequest)notifyToolbar({ready:true,error:error.message});});
  }
  addEventListener('message',async event=>{
    // Only the configured control page may operate the current mirror's input queue.
    if(!controlOrigin||event.source!==parent||event.origin!==controlOrigin||event.data?.type!=='linkdeck-navigate')return;
    const {op,url}=event.data;
    if(!['navigate','back','forward','reload'].includes(op))return;
    if(!ready||stopped){notifyToolbar({ready:false,error:'镜像尚未就绪，请重新连接页面'});return;}
    if(op==='navigate' && (typeof url!=='string'||!/^https?:\/\//i.test(url)))return;
    const result=await send(op==='navigate'?{op,url}:{op});
    if(result?.status==='dialog-open')notifyToolbar({ready:true,error:'请先处理网页对话框'});
    if(result?.status==='no-history'||op==='back'||op==='forward'){historyKey='';if(!stopped)toolbarState();}
  });
  const fail=error=>{if(stopped)return;stopped=true;notifyToolbar({ready:false,error:String(error?.message||error)});controller.abort();status.hidden=false;status.dataset.error='true';status.textContent=String(error?.message||error)+'。请返回控制台重新打开。';};
  const resource=value=>{
    if(!value || String(value).startsWith('#'))return value;
    const url=new URL(String(value),sourceUrl);
    if(url.protocol==='data:' && /^data:(?:image\/|font\/|application\/font)/i.test(url.href))return url.href;
    if(!['http:','https:','blob:'].includes(url.protocol)||url.username||url.password)return 'about:blank';
    return '/__linkdeck/resource?url='+encodeURIComponent(url.href);
  };
  const css=value=>urls.css(String(value),resource);
  function attributes(tag,attributes) {
    const result={};
    for(const [key,value] of Object.entries(attributes||{})) {
      const name=key.toLowerCase();
      if(/^on/.test(name)||['srcdoc','integrity','nonce','ping','autofocus','formaction','action','target','download','autoplay'].includes(name))continue;
      if(['script','noscript','base','object','embed'].includes(tag))continue;
      if(tag==='meta' && ['http-equiv','content'].includes(name))continue;
      if(tag==='iframe' && ['src','rr_src','sandbox'].includes(name))continue;
      if(['audio','video','source','track'].includes(tag)&&['src','srcset','poster'].includes(name))continue;
      if(name==='style'||name==='_csstext'){result[key]=value===null?null:css(value);continue;}
      if(name==='srcset'){result[key]=value===null?null:urls.srcset(String(value),resource);continue;}
      if(['src','href','xlink:href','poster','background'].includes(name)) {
        result[key]=value===null?null:(tag==='a'||tag==='area'?'#':resource(value));continue;
      }
      result[key]=value;
    }
    return result;
  }
  function sanitizeNode(node,parentTag='') {
    if(!node||typeof node!=='object')throw new Error('收到无效页面节点');
    if(node.type===2) {
      const tag=String(node.tagName).toLowerCase();
      node.attributes=attributes(tag,node.attributes);
      if(['script','object','embed','base'].includes(tag)){node.tagName='noscript';node.childNodes=[];return;}
      for(const child of node.childNodes||[])sanitizeNode(child,tag);
    } else if(node.type===3&&parentTag==='style')node.textContent=css(node.textContent);
    else for(const child of node.childNodes||[])sanitizeNode(child,parentTag);
  }
  function sanitize(event) {
    if(event.type===2)sanitizeNode(event.data.node);
    if(event.type!==3)return event;
    const data=event.data;
    // Canvas/media execute only at the source; their visible output arrives as images.
    if([7,9].includes(data.source))return null;
    if(data.source===0) {
      for(const item of data.adds||[])sanitizeNode(item.node,player?.getMirror().getNode(item.parentId)?.localName||'');
      for(const item of data.attributes||[])item.attributes=attributes(player?.getMirror().getNode(item.id)?.localName||'',item.attributes);
      for(const item of data.texts||[])if(player?.getMirror().getNode(item.id)?.parentElement?.localName==='style')item.value=css(item.value);
    }
    if(data.source===8){for(const item of data.adds||[])item.rule=css(item.rule);if(data.replace!==undefined)data.replace=css(data.replace);if(data.replaceSync!==undefined)data.replaceSync=css(data.replaceSync);}
    if(data.source===13&&data.set)data.set.value=css(data.set.value);
    if(data.source===15)for(const sheet of data.styles||[])for(const rule of sheet.rules||[])rule.rule=css(rule.rule);
    if(data.source===10&&!data.buffer)data.fontSource=css(data.fontSource);
    return event;
  }
  const tools=document.getElementById('clipboard-tools'), clipboardMessage=document.getElementById('clipboard-message');
  let clipboardTimer;
  function availableHeight(){return Math.max(1,innerHeight-tools.offsetHeight);}
  function resize() {
    // The console toolbar reduces the iframe height. Fitting only its width
    // clips source controls anchored to the bottom, and wheel goes to the source.
    scale=Math.min(1,root.clientWidth/sourceWidth,availableHeight()/sourceHeight);stage.style.width=sourceWidth+'px';stage.style.height=sourceHeight+'px';stage.style.transform='scale('+scale+')';root.style.height=(sourceHeight*scale)+'px';
  }
  function clearClipboardMessage(){
    clearTimeout(clipboardTimer);
    clipboardMessage.textContent='';
  }
  function showClipboardMessage(message){
    clearClipboardMessage();
    clipboardMessage.textContent=message;
    resize();
    clipboardTimer=setTimeout(()=>{clearClipboardMessage();resize();},3000);
  }
  function clearImages(){for(const row of images.values()){if(row.url)URL.revokeObjectURL(row.url);row.element.remove();}images.clear();}
  function clearTouch(){if(touch)clearTimeout(touch.timer);touch=null;}
  function closeEditor(){editor?.close();editor?.remove();editor=null;suppressedPointer=null;}
  const audioPlayer=(${MIRROR_AUDIO_PLAYER})(), soundButton=document.getElementById('mirror-sound');
  const audioMessage=document.getElementById('audio-message');
  let soundEnabled=false, soundGeneration=0;
  function setSound(enabled) {
    soundEnabled=enabled;soundGeneration++;audioPlayer.reset();
    soundButton?.setAttribute('aria-pressed',String(enabled));
    if(soundButton)soundButton.textContent=enabled?'关闭声音':'开启声音';
    if(audioMessage)audioMessage.textContent='';
  }
  async function streamAudio(generation) {
    while(!stopped && soundEnabled && generation===soundGeneration){
      const current=documentId;
      if(!current || !ready){await sleep(100);continue;}
      const response=await fetch('/__linkdeck/audio?documentId='+encodeURIComponent(current),{cache:'no-store',signal:controller.signal});
      if(current!==documentId || generation!==soundGeneration)continue;
      if(response.status===409){await sleep(100);continue;}
      if(!response.ok)throw new Error('页面声音读取失败（'+response.status+'）');
      const block=await response.json();
      if(current!==documentId || generation!==soundGeneration || block.documentId!==current)continue;
      if(!block.pending){audioPlayer.push(block.chunks);audioMessage.textContent=block.warning||'';}
      await sleep(100);
    }
  }
  soundButton?.addEventListener('click',async()=>{
    const enabled=!soundEnabled;
    setSound(enabled);const generation=soundGeneration;
    try {
      if(!enabled){if(documentId)await json('/__linkdeck/audio?documentId='+encodeURIComponent(documentId),{method:'DELETE'});return;}
      await audioPlayer.enable();await streamAudio(generation);
    } catch(error){
      if(!stopped && generation===soundGeneration){setSound(false);audioMessage.textContent=error.message;}
    }
  });
  function reset(info) {
    // Navigation invalidates an unfinished event from the old document. Its IDs
    // cannot be combined with the new recorder's independently numbered stream.
    clearClipboardMessage();audioPlayer.reset();assembly=null;clearTouch();closeEditor();fileDialog?.close();fileDialog?.remove();fileDialog=null;chooser=null;
    player?.destroy();player=undefined;ready=false;topLayer.reset();clearImages();documentId=info.documentId;after=0;sourceUrl=info.url;sourceWidth=Math.max(1,info.width);sourceHeight=Math.max(1,info.height);toolbarState();
    status.hidden=false;status.textContent='正在连接本机网页…';
    if(info.width<1||info.height<1)return;
    // Live mode is not rrweb's "playing" state. Let CSS entry animations finish
    // or slide-in menus stay outside the viewport at their first keyframe.
    player=new rrwebReplay.Replayer([], {root:stage,liveMode:true,useVirtualDom:false,pauseAnimation:false,UNSAFE_replayCanvas:false,triggerFocus:false,mouseTail:false,showWarning:true});
    player.iframe.title='本机网页';player.disableInteract();player.startLive(Date.now());resize();
  }
  async function json(url,options={}) {
    const response=await fetch(url,{...options,signal:controller.signal,cache:'no-store'});
    if(!response.ok)throw new Error('连接失败（'+response.status+'）：'+(await response.text()).slice(0,300));
    return response.json();
  }
  function showSourceNotice(message) {
    const toast=document.createElement('output');toast.className='source-notice';toast.setAttribute('role','status');
    toast.textContent=message;document.querySelector('.source-notice')?.remove();document.body.append(toast);
    setTimeout(()=>toast.remove(),6000);
  }
  let queuedWheel=null;
  function send(action,point={}) {
    if(stopped||!documentId||!ready)return;
    // Merge only adjacent, unsent deltas. A click, a direction change or a different
    // target starts a new queue entry, preserving the order of discrete inputs.
    const wheel=action.kind==='mouseWheel', previous=queuedWheel?.action;
    if(wheel && previous && queuedWheel.documentId===documentId && queuedWheel.nodeId===point.nodeId && previous.modifiers===action.modifiers &&
       ['deltaX','deltaY'].every(key=>previous[key]*action[key]>=0 && Math.abs(previous[key]+action[key])<=4000)) {
      previous.deltaX+=action.deltaX;previous.deltaY+=action.deltaY;
      return inputQueue;
    }
    const message={documentId,sequence:++inputSequence,action,...point};
    queuedWheel=wheel?message:null;
    // A timed out write has an unknown outcome: never replay it or let later input overtake it.
    inputQueue=inputQueue.then(async()=>{
      if(queuedWheel===message)queuedWheel=null;
      if(stopped)return;
      const result=await json('/__linkdeck/input',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(message)});
      // The source consumes the sequence even when navigation invalidates an
      // operation before dispatch. This explicit ACK is safe to discard, not retry.
      if(result.status==='stale-target' && (action.kind==='mousePressed'||action.kind==='mouseReleased') && message.documentId===documentId)
        showSourceNotice('页面已更新，请重新点击。');
      if(result.status==='stale-document') {
        if(result.sequence!==message.sequence||typeof result.documentId!=='string'||!result.documentId)throw new Error('旧页面操作确认无效');
        if(result.documentId!==documentId)ready=false;
        const notice='页面已切换，上一页的操作未执行。';status.hidden=false;status.textContent=notice;
        setTimeout(()=>{if(!stopped&&ready&&status.textContent===notice)status.hidden=true;},2500);
      }
      return result;
    }).catch(fail);
    return inputQueue;
  }
  const modifiers=e=>(e.altKey?1:0)|(e.ctrlKey?2:0)|(e.metaKey?4:0)|(e.shiftKey?8:0);
  const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
  function point(event) {
    const stageRect=stage.getBoundingClientRect(), x=clamp((event.clientX-stageRect.left)/scale,0,16384), y=clamp((event.clientY-stageRect.top)/scale,0,16384);
    let localX=x,localY=y,doc=player.iframe.contentDocument,node=doc?.elementFromPoint(localX,localY),depth=0;
    while(node&&depth++<16) {
      if(node.localName==='iframe'&&node.contentDocument&&player.getMirror().getId(node.contentDocument)>0){const rect=node.getBoundingClientRect();localX-=rect.left+node.clientLeft;localY-=rect.top+node.clientTop;doc=node.contentDocument;node=doc.elementFromPoint(localX,localY);continue;}
      const inside=node.shadowRoot?.elementFromPoint(localX,localY);if(inside&&inside!==node){node=inside;continue;}break;
    }
    const rect=node?.getBoundingClientRect?.(),id=player.getMirror().getId(node);
    return {x,y,node,...(id>0?{nodeId:id,offsetX:rect?.width?clamp((localX-rect.left)/rect.width,0,1):0.5,offsetY:rect?.height?clamp((localY-rect.top)/rect.height,0,1):0.5}:{})};
  }
  function panel(title,id) {
    const dialog=document.createElement('dialog');dialog.id=id;dialog.className='native-dialog';
    const form=document.createElement('form'),label=document.createElement('h2'),body=document.createElement('div'),buttons=document.createElement('div'),cancel=document.createElement('button'),save=document.createElement('button'),error=document.createElement('p');
    label.textContent=title;error.className='native-error';error.setAttribute('role','alert');cancel.type='button';cancel.textContent='取消';cancel.dataset.cancel='';save.type='submit';save.textContent='确认';save.autofocus=true;buttons.className='native-buttons';buttons.append(cancel,save);form.append(label,body,error,buttons);dialog.append(form);document.body.append(dialog);
    return {dialog,form,body,cancel,save,error};
  }
  function nativeControl(node,nodeId) {
    if(!nodeId||!node||node.disabled||node.readOnly)return false;
    const select=node.localName==='select',kind=node.localName==='input'?node.type:'';
    if(!select&&!['date','time','month','week','datetime-local','color'].includes(kind))return false;
    closeEditor();const ui=panel(select?'选择选项':'设置内容','native-editor'),documentAtOpen=documentId;
    editor=ui.dialog;
    const control=document.createElement(select?'select':'input');control.setAttribute('aria-label',select?'选项':'内容');
    let original;
    if(select){
      control.multiple=node.multiple;control.size=node.multiple?Math.min(8,Math.max(3,node.options.length)):1;
      for(const option of node.options){const item=document.createElement('option');item.textContent=option.label;item.value=String(option.index);item.selected=option.selected;item.disabled=option.disabled||option.parentElement?.disabled===true;control.append(item);}
      original=Array.from(control.options).flatMap((option,index)=>option.selected?[index]:[]);
    }else{
      control.type=kind;control.value=node.value;original=node.value;
      for(const attr of ['min','max','step','required'])if(node.hasAttribute(attr))control.setAttribute(attr,node.getAttribute(attr));
    }
    ui.body.append(control);ui.cancel.addEventListener('click',closeEditor);ui.dialog.addEventListener('cancel',event=>{event.preventDefault();closeEditor();});
    ui.form.addEventListener('submit',event=>{
      event.preventDefault();if(documentAtOpen!==documentId){closeEditor();return;}if(!control.reportValidity())return;
      const value=select?Array.from(control.options).flatMap((option,index)=>option.selected?[index]:[]):control.value;
      if(JSON.stringify(value)!==JSON.stringify(original))send(select?{op:'form',nodeId,kind:'select',indices:value}:{op:'form',nodeId,kind:'input',value});
      // The mirror remains source-owned. Only the next rrweb input event updates it.
      closeEditor();input.focus({preventScroll:true});
    });
    // Date/color focus can summon a platform picker. Keep opening the dialog
    // separate from that explicit user activation (also essential in WebKit).
    ui.dialog.showModal();ui.save.focus();return true;
  }
  async function copySelection(cut) {
    if(clipboardBusy||!ready||stopped)return;clipboardBusy=true;
    const originalDocument=documentId;
    try{
      const result=await send({op:'clipboard',kind:'read'});
      if(!result||documentId!==originalDocument||stopped)return;
      if(result.status){showClipboardMessage(result.message||'页面已改变，请重新选择文字');return;}
      if(typeof result.text!=='string'||typeof result.selectionId!=='string'||typeof result.canCut!=='boolean')throw new Error('源选区响应无效');
      closeEditor();const ui=panel(cut?'剪切选中文字':'复制选中文字','clipboard-editor');editor=ui.dialog;
      const text=document.createElement('textarea');text.value=result.text;text.readOnly=true;text.setAttribute('aria-label','待复制文字');text.rows=5;ui.body.append(text);
      ui.save.textContent=cut?'复制并剪切':'复制';ui.save.disabled=cut&&!result.canCut;
      if(cut&&!result.canCut)ui.error.textContent='当前选区不可编辑，可以取消后使用复制';
      ui.cancel.addEventListener('click',closeEditor);ui.dialog.addEventListener('cancel',event=>{event.preventDefault();closeEditor();});
      ui.form.addEventListener('submit',async event=>{
        event.preventDefault();if(documentId!==originalDocument||stopped){closeEditor();return;}
        // The explicit button gives WebKit fresh user activation even on HTTP.
        // Copy must succeed locally before any destructive source operation.
        text.focus();text.select();let copied=false;
        try{copied=document.execCommand('copy');}catch(error){ui.error.textContent='浏览器拒绝复制：'+String(error.message||error);}
        if(!copied){ui.error.textContent='浏览器未允许写入剪贴板，源文字未删除。可手动复制上方文字。';return;}
        ui.save.disabled=true;
        if(cut){
          const outcome=await send({op:'clipboard',kind:'cut',selectionId:result.selectionId});
          if(!outcome||outcome.status||outcome.changed!==true){ui.error.textContent=outcome?.message||'已复制，未确认源文字删除；请检查源页面。';return;}
        }
        closeEditor();showClipboardMessage(cut?'文字已复制并从源页面剪切':'文字已复制');
      });
      ui.dialog.showModal();ui.save.focus();
    }catch(error){fail(error);}finally{clipboardBusy=false;}
  }
  function mouse(event,kind,delta) {
    event.preventDefault();event.stopPropagation();if(!player||stopped)return;
    if(kind==='mouseReleased'&&suppressedPointer===event.pointerId){suppressedPointer=null;return;}
    const p=point(event),{x,y,node,...target}=p;if(!target.nodeId){if(kind==='mouseReleased')send({op:'reset-input'});return;}
    const control=node?.closest?.('select,input')||node,controlId=player.getMirror().getId(control);
    if(kind==='mousePressed'&&nativeControl(control,controlId)){suppressedPointer=event.pointerId;return;}
    // CDP wheel input uses CSS pixels; DOM wheel events may use lines or pages.
    const wheelUnit=delta?1:event.deltaMode===1?WHEEL_LINE_PIXELS:event.deltaMode===2?sourceHeight:1;
    send({op:'mouse',kind,x,y,button:kind==='mouseWheel'?'none':['left','middle','right'][event.button]||'none',buttons:kind==='mouseWheel'?0:event.buttons||0,modifiers:modifiers(event),clickCount:kind==='mouseMoved'||kind==='mouseWheel'?0:clamp(event.detail||1,1,3),deltaX:clamp((delta?.x??event.deltaX??0)*wheelUnit,-4000,4000),deltaY:clamp((delta?.y??event.deltaY??0)*wheelUnit,-4000,4000)},target);
    if(kind==='mousePressed' && event.pointerType!=='touch' && event.isTrusted)interaction.setPointerCapture?.(event.pointerId);
    if(kind==='mouseReleased'){
      const edit=node?.closest?.('label')?.control || node;
      const type=edit?.type;
      const textField=!edit?.disabled&&!edit?.readOnly&&(edit?.isContentEditable||edit?.localName==='textarea'||
        (edit?.localName==='input'&&['text','search','email','password','tel','url','number'].includes(type)));
      if(textField || event.pointerType!=='touch'){
        input.inputMode=textField?(edit.inputMode || ({number:'decimal',tel:'tel',email:'email',url:'url',search:'search'})[type] || 'text'):'none';
        input.enterKeyHint=edit.enterKeyHint||'';
        input.focus({preventScroll:true});
      }else input.blur();
    }
  }
  function key(event) {
    if(composing||event.isComposing||event.keyCode===229)return;
    // Windows AltGr layouts can report Ctrl+Alt while producing text or starting a dead key.
    if(event.key==='AltGraph'||(event.getModifierState?.('AltGraph')&&(event.key.length===1||event.key==='Dead')))return;
    // Paste must read the viewer's clipboard through its native textarea input,
    // rather than asking the source Chrome to paste a different clipboard.
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='v')return;
    if((event.ctrlKey||event.metaKey)&&['c','x'].includes(event.key.toLowerCase())){event.preventDefault();event.stopPropagation();if(event.type==='keydown'&&!event.repeat)void copySelection(event.key.toLowerCase()==='x');return;}
    // Printable text comes from the trusted textarea's input/composition events exactly once.
    if(event.key.length===1&&!event.ctrlKey&&!event.metaKey&&!event.altKey)return;
    event.preventDefault();event.stopPropagation();lastKeyTime=performance.now();lastKey=event.key;
    send({op:'key',kind:event.type==='keydown'?'keyDown':'keyUp',key:event.key,code:event.code||'',modifiers:modifiers(event),keyCode:clamp(event.keyCode||0,0,255)});
  }
  // Safari does not dispatch callbacks in a frame whose sandbox forbids scripts,
  // even when a parent registered them. Capture in the trusted parent, then hit-test
  // the inert mirror DOM to retain stable source node IDs.
  interaction.addEventListener('pointerdown',event=>{
    if(event.pointerType!=='touch'){mouse(event,'mousePressed');return;}
    event.preventDefault();if(touch||!ready||stopped)return;
    // Delay the source press until tap/hold is known. A scroll gesture must not
    // activate a source button or start selecting text before movement begins.
    const gesture={id:event.pointerId,start:event,last:event,mode:'pending',timer:0};touch=gesture;
    if(event.isTrusted)interaction.setPointerCapture?.(event.pointerId);
    gesture.timer=setTimeout(()=>{if(touch!==gesture||stopped)return;gesture.mode='drag';mouse(gesture.start,'mousePressed');},TOUCH_HOLD_MS);
  });
  interaction.addEventListener('pointermove',event=>{
    if(event.pointerType!=='touch'){if(performance.now()-lastMove<40)return;lastMove=performance.now();mouse(event,'mouseMoved');return;}
    event.preventDefault();if(!touch||touch.id!==event.pointerId)return;
    if(touch.mode==='pending'&&Math.hypot(event.clientX-touch.start.clientX,event.clientY-touch.start.clientY)>TOUCH_SLOP){clearTimeout(touch.timer);touch.mode='scroll';}
    if(touch.mode==='scroll')mouse(event,'mouseWheel',{x:(touch.last.clientX-event.clientX)/scale,y:(touch.last.clientY-event.clientY)/scale});
    if(touch.mode==='drag')mouse(event,'mouseMoved');touch.last=event;
  });
  interaction.addEventListener('pointerup',event=>{
    if(event.pointerType!=='touch'){mouse(event,'mouseReleased');return;}
    event.preventDefault();if(!touch||touch.id!==event.pointerId)return;
    if(touch.mode==='pending'){mouse(touch.start,'mousePressed');mouse(event,'mouseReleased');}
    else if(touch.mode==='drag')mouse(event,'mouseReleased');clearTouch();
  });
  interaction.addEventListener('pointercancel',event=>{event.preventDefault();if(touch&&touch.id!==event.pointerId)return;if(!touch||touch.mode==='drag')send({op:'reset-input'});clearTouch();});
  interaction.addEventListener('wheel',e=>mouse(e,'mouseWheel'),{passive:false});
  for(const name of ['click','dblclick','auxclick','contextmenu','submit','dragstart'])interaction.addEventListener(name,e=>{e.preventDefault();e.stopPropagation();});
  input.addEventListener('keydown',key);input.addEventListener('keyup',key);
  document.getElementById('copy-selection').addEventListener('click',()=>void copySelection(false));
  document.getElementById('cut-selection').addEventListener('click',()=>void copySelection(true));
  input.addEventListener('compositionstart',()=>{composing=true;compositionText='';});
  input.addEventListener('compositionend',event=>{composing=false;compositionText=event.data||input.value;compositionTime=performance.now();if(compositionText)send({op:'text',text:compositionText});input.value='';});
  const editingKeys={deleteContentBackward:['Backspace',8],deleteContentForward:['Delete',46],insertLineBreak:['Enter',13],insertParagraph:['Enter',13]};
  function editKey(type){
    const [key,keyCode]=editingKeys[type];
    if(key===lastKey&&performance.now()-lastKeyTime<100)return;
    for(const kind of ['keyDown','keyUp'])send({op:'key',kind,key,code:key,modifiers:0,keyCode});
  }
  // An empty viewer textarea can receive only beforeinput for a soft-keyboard
  // deletion. Cancel the local edit so the ensuing input cannot dispatch it twice.
  input.addEventListener('beforeinput',event=>{
    if(composing||event.isComposing||!event.cancelable||!Object.hasOwn(editingKeys,event.inputType))return;
    event.preventDefault();editKey(event.inputType);
  });
  input.addEventListener('input',event=>{
    if(composing||event.isComposing)return;
    const text=input.value||event.data||'';input.value='';
    if(text&&text===compositionText&&performance.now()-compositionTime<300){compositionText='';return;}
    compositionText='';
    if(Object.hasOwn(editingKeys,event.inputType))editKey(event.inputType);
    else if(text)send({op:'text',text});
  });
  function fileChooser(info) {
    if(!info){if(!uploadBusy){chooser=null;fileDialog?.close();fileDialog?.remove();fileDialog=null;}return;}
    if(typeof info.chooserId!=='string'||info.documentId!==documentId||typeof info.multiple!=='boolean'||typeof info.accept!=='string')throw new Error('本机文件选择器信息无效');
    if(chooser?.chooserId===info.chooserId)return;
    fileDialog?.close();fileDialog?.remove();chooser=info;
    const ui=panel('选择发送到本机网页的文件','file-chooser'),scope={documentId,chooserId:info.chooserId};fileDialog=ui.dialog;
    const control=document.createElement('input');control.type='file';control.multiple=info.multiple;control.accept=info.accept;control.setAttribute('aria-label','选择文件');ui.body.append(control);ui.save.textContent='发送文件';
    const request=body=>json('/__linkdeck/files',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...scope,...body})});
    const valid=()=>{if(documentId!==scope.documentId||chooser?.chooserId!==scope.chooserId)throw new Error('页面或文件选择器已改变，文件未提交');};
    const finish=()=>{if(fileDialog===ui.dialog){fileDialog=null;chooser=null;}ui.dialog.close();ui.dialog.remove();};
    const cancel=async()=>{if(uploadBusy)return;ui.cancel.disabled=true;try{await request({op:'file-cancel'});finish();}catch(error){ui.error.textContent=String(error.message||error);ui.cancel.disabled=false;}};
    ui.cancel.addEventListener('click',cancel);ui.dialog.addEventListener('cancel',event=>{event.preventDefault();void cancel();});
    ui.form.addEventListener('submit',async event=>{
      event.preventDefault();if(uploadBusy)return;
      const files=Array.from(control.files||[]);if(!files.length){ui.error.textContent='请先选择文件';return;}
      if(files.length>${MIRROR_FILE_MAX_COUNT}||files.some(file=>file.size>${MIRROR_FILE_MAX_BYTES})||files.reduce((sum,file)=>sum+file.size,0)>${MIRROR_FILE_TOTAL_BYTES}){ui.error.textContent='最多 16 个文件，单个不超过 64 MiB，总计不超过 128 MiB';return;}
      uploadBusy=true;control.disabled=true;ui.save.disabled=true;ui.cancel.disabled=true;ui.error.textContent='正在发送文件…';
      try{
        valid();const opened=await request({op:'file-begin',files:files.map(file=>({name:file.name,size:file.size,type:file.type,lastModified:file.lastModified}))});
        if(typeof opened.uploadId!=='string'||!opened.uploadId)throw new Error('文件传输 ID 无效');
        let sequence=0;
        for(let index=0;index<files.length;index++)for(let offset=0;offset<files[index].size;offset+=${MIRROR_FILE_CHUNK_BYTES}){
          valid();const bytes=new Uint8Array(await files[index].slice(offset,offset+${MIRROR_FILE_CHUNK_BYTES}).arrayBuffer());let binary='';for(const byte of bytes)binary+=String.fromCharCode(byte);
          await request({op:'file-chunk',uploadId:opened.uploadId,index,sequence:++sequence,offset,data:btoa(binary)});
        }
        valid();await request({op:'file-commit',uploadId:opened.uploadId});finish();
      }catch(error){ui.error.textContent=String(error.message||error)+'。请取消后重新选择。';ui.cancel.disabled=false;}
      finally{uploadBusy=false;}
    });
    ui.dialog.showModal();
  }
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(resize).observe(tools);
  addEventListener('resize',resize);addEventListener('blur',()=>{clearTouch();if(documentId&&!stopped)send({op:'reset-input'});});
  function applyChunk(chunk) {
    if(!chunk||chunk.sequence!==after+1||!Number.isInteger(chunk.part)||!Number.isInteger(chunk.total)||chunk.total<1||chunk.total>1024||typeof chunk.data!=='string')throw new Error('页面更新不连续');
    if(!assembly){if(chunk.part!==0)throw new Error('页面更新缺少开头');assembly={eventId:chunk.eventId,total:chunk.total,parts:[],size:0};}
    if(assembly.eventId!==chunk.eventId||assembly.total!==chunk.total||chunk.part!==assembly.parts.length)throw new Error('页面更新缺少内容');
    const bytes=Uint8Array.from(atob(chunk.data),c=>c.charCodeAt(0));assembly.size+=bytes.length;if(assembly.size>MAX_EVENT_BYTES)throw new Error('页面更新超过大小限制');assembly.parts.push(bytes);after=chunk.sequence;
    if(assembly.parts.length===assembly.total) {
      const joined=new Uint8Array(assembly.size);let offset=0;for(const bytes of assembly.parts){joined.set(bytes,offset);offset+=bytes.length;}
      const event=sanitize(JSON.parse(decoder.decode(joined)));assembly=null;
      if(event){
        // Native showModal() focuses its replay frame even with rrweb focus
        // events disabled. Restore only an already-focused trusted control.
        const focused=document.activeElement;
        topLayer.before(event,player.getMirror());
        if(!topLayer.apply(event,player.getMirror())){
          // Apply received events synchronously, independent of clock skew and
          // background-tab rAF throttling. rrweb 2.4 buffers hover/selection even
          // without virtual DOM; its Flush hook completes that same replay path.
          event.timestamp=Date.now()-1000;player.addEvent(event);player.emitter.emit('flush');
          if(event.type===2){ready=true;status.hidden=true;toolbarState();}
        }
        if(focused&&document.activeElement===player.iframe&&focused!==player.iframe)focused.focus({preventScroll:true});
      }
    }
  }
  async function poll() {
    let lastNotice='';
    while(!stopped) {
      const compact=globalThis.matchMedia?.('(pointer: coarse)').matches && innerWidth<=1024;
      const viewport=compact?'&width='+Math.max(160,Math.round(innerWidth))+'&height='+Math.max(120,availableHeight()):'';
      const info=await json('/__linkdeck/poll?documentId='+encodeURIComponent(documentId)+'&after='+after+'&batch=1'+viewport);
      if(typeof info.documentId!=='string'||!info.documentId||!Number.isFinite(info.width)||!Number.isFinite(info.height)||info.width<0||info.height<0||(!info.pending&&(info.width<1||info.height<1)))throw new Error('本机网页信息无效');
      if(info.documentId!==documentId||(!player&&info.width>0&&info.height>0))reset(info);
      showSourceDialog(info.dialog);
      if(info.notice && info.notice.id!==lastNotice) {
        lastNotice=info.notice.id;
        showSourceNotice(info.notice.message);
      }
      fileChooser(info.fileChooser);
      if(info.width<1||info.height<1){await sleep(50);continue;}
      sourceUrl=info.url;
      if(sourceWidth!==info.width||sourceHeight!==info.height){sourceWidth=info.width;sourceHeight=info.height;resize();}
      toolbarState();
      if(info.pending){await sleep(50);continue;}
      // Older clients return a single chunk. Acknowledge only after applying the whole response in order.
      const chunks=info.chunks ?? [info.chunk];
      if(!Array.isArray(chunks)||!chunks.length||chunks.length>32)throw new Error('页面增量批次无效');
      for(const chunk of chunks)applyChunk(chunk);
    }
  }
  async function surfaces() {
    while(!stopped) {
      await sleep(200);if(!documentId)continue;const current=documentId;
      const result=await json('/__linkdeck/surfaces?documentId='+encodeURIComponent(current));if(current!==documentId||result.documentId!==current||result.pending)continue;
      if(!Array.isArray(result.surfaces)||result.surfaces.length>64)throw new Error('局部画面信息无效');
      const ids=new Set();
      for(const surface of result.surfaces) {
        if(!Number.isInteger(surface.id)||![surface.x,surface.y,surface.width,surface.height].every(Number.isFinite)||surface.width<=0||surface.height<=0)throw new Error('局部画面位置无效');ids.add(surface.id);
        let row=images.get(surface.id);if(!row){const element=document.createElement('img');element.alt='本机页面画面';element.draggable=false;element.className='surface';row={element,url:''};images.set(surface.id,row);layers.append(element);}
        row.element.style.cssText='left:'+surface.x+'px;top:'+surface.y+'px;width:'+surface.width+'px;height:'+surface.height+'px';
        const response=await fetch('/__linkdeck/surface?documentId='+encodeURIComponent(current)+'&nodeId='+surface.id,{signal:controller.signal,cache:'no-store'});
        // 409 explicitly marks an obsolete document. Resource/backend failures
        // retain their failure status and must never masquerade as empty pixels.
        if(current!==documentId||response.status===409)break;
        if(!response.ok)throw new Error('局部画面读取失败（'+response.status+'）');const blob=await response.blob();if(current!==documentId)break;
        if(blob.type!=='image/jpeg')throw new Error('局部画面格式无效');const url=URL.createObjectURL(blob);if(row.url)URL.revokeObjectURL(row.url);row.url=url;row.element.src=url;
      }
      for(const [id,row] of images)if(!ids.has(id)){if(row.url)URL.revokeObjectURL(row.url);row.element.remove();images.delete(id);}
    }
  }
  addEventListener('pagehide',()=>{stopped=true;controller.abort();void audioPlayer.close();clearTouch();closeEditor();clearImages();player?.destroy();},{once:true});
  poll().catch(fail);surfaces().catch(fail);
})();`;

export function mirrorPage(control = '') {
  const origin = control ? new URL(control).origin : '';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>本机网页</title><style>
  *{box-sizing:border-box}html,body{margin:0;min-height:100%;background:#fff}body{display:flex;flex-direction:column;min-height:100dvh}#status{position:fixed;left:12px;right:12px;top:12px;z-index:3;padding:10px 14px;border-radius:8px;background:#e8f0fe;color:#1f1f1f;font:14px system-ui}#status[data-error]{background:#842e28;color:#fff}#mirror{width:100%;overflow:hidden;position:relative}#stage{position:relative;transform-origin:top left}.replayer-wrapper{position:relative}.replayer-wrapper>iframe{border:0;display:block}.replayer-mouse,.replayer-mouse-tail{display:none}#surfaces{position:absolute;inset:0;pointer-events:none;z-index:2}.surface{position:absolute;pointer-events:none;user-select:none}#interaction{position:absolute;inset:0;z-index:3;touch-action:none;user-select:none}#input{position:fixed;left:8px;bottom:8px;width:1px;height:1px;opacity:.01;font-size:16px;padding:0;border:0;resize:none}
  .native-dialog{max-width:min(440px,90vw);border:1px solid #d2d6dc;border-radius:12px;padding:20px;color:#202124;font:16px system-ui}.native-dialog::backdrop{background:#0005}.native-dialog h2{font-size:18px;margin:0 0 16px}.native-dialog input,.native-dialog select,.native-dialog textarea{width:100%;font:inherit;padding:8px}.native-buttons{display:flex;justify-content:flex-end;gap:10px;margin-top:18px}.native-buttons button{font:inherit;padding:8px 14px}.native-error{font-size:14px;color:#842e28;overflow-wrap:anywhere}
  /* Budget the toolbar outside the mirrored viewport so feedback cannot intercept source clicks. */
  #clipboard-tools{margin-top:auto;display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:4px;padding:4px max(4px,env(safe-area-inset-right)) max(4px,env(safe-area-inset-bottom)) max(4px,env(safe-area-inset-left));font:13px system-ui}
  #clipboard-message,#audio-message{flex:1 1 12ch;min-width:0;overflow-wrap:anywhere}#clipboard-message:empty,#audio-message:empty{display:none}
  #clipboard-tools button{font:12px system-ui;border:1px solid #d2d6dc;border-radius:16px;padding:6px 10px;background:#fff;color:#202124}
  #clipboard-tools button:hover,.native-buttons button:hover{background:#edf2fa}#clipboard-tools button[aria-pressed=true]{background:#d3e3fd;color:#0b57d0}#clipboard-tools button:focus-visible,.native-dialog :focus-visible{outline:2px solid #0b57d0}
  @media (pointer:coarse) and (max-width:1024px){#clipboard-tools button,.native-buttons button{min-height:44px}.native-dialog{max-height:90dvh;overflow:auto}}
  .source-notice{position:fixed;z-index:5;bottom:1rem;left:1rem;max-width:90%;padding:.6em 1em;background:#303134;color:white;border-radius:6px;font:14px system-ui;pointer-events:none}
  </style><script src="/__linkdeck/replay.js"></script></head><body data-control-origin="${origin}"><p id="status" role="status">正在连接本机网页…</p><main id="mirror"><div id="stage"><div id="surfaces"></div><div id="interaction" aria-label="操作本机网页"></div></div></main><aside id="clipboard-tools"><span id="clipboard-message" role="status"></span><span id="audio-message" role="status"></span><button type="button" id="mirror-sound" aria-pressed="false">开启声音</button><button type="button" id="copy-selection">复制选区</button><button type="button" id="cut-selection">剪切选区</button></aside><textarea id="input" aria-label="远程网页输入" autocomplete="off" autocapitalize="off" spellcheck="false"></textarea><script>${runtime}</script></body></html>`;
}
