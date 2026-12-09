/** Installed inside the source recorder closure. Only the user's current DOM
 * selection is readable; this never reads either machine's system clipboard. */
export const MIRROR_CLIPBOARD = String.raw`(() => {
  let saved=null, nextId=0;
  const selection=()=>{
    let doc=document,active=doc.activeElement;
    for(let depth=0;depth<16&&active;depth++){
      if(active.shadowRoot?.activeElement){active=active.shadowRoot.activeElement;continue;}
      if(active.tagName==='IFRAME'){
        if(!active.contentDocument)throw new Error('暂不支持复制跨域内嵌页面的选区');
        doc=active.contentDocument;active=doc.activeElement;continue;
      }
      break;
    }
    if(active?.tagName==='INPUT'&&active.type==='password')throw new Error('密码框内容不能复制或剪切');
    if(active&&['INPUT','TEXTAREA'].includes(active.tagName)&&typeof active.selectionStart==='number'){
      const start=active.selectionStart,end=active.selectionEnd,value=active.value;
      return {doc,active,start,end,value,text:value.slice(start,end),canCut:!active.disabled&&!active.readOnly&&!active.matches(':disabled')};
    }
    const selected=doc.getSelection();
    if(!selected||!selected.rangeCount)return {text:'',canCut:false};
    const range=selected.getRangeAt(0).cloneRange(),ancestor=range.commonAncestorContainer,element=ancestor.nodeType===1?ancestor:ancestor.parentElement;
    return {doc,active,range,text:selected.toString(),canCut:!!element?.isContentEditable};
  };
  const same=(a,b)=>a?.doc===b.doc&&a.active===b.active&&a.text===b.text&&a.canCut===b.canCut&&(a.range?b.range&&a.range.startContainer===b.range.startContainer&&a.range.startOffset===b.range.startOffset&&a.range.endContainer===b.range.endContainer&&a.range.endOffset===b.range.endOffset:a.start===b.start&&a.end===b.end&&a.value===b.value);
  return args=>{
    try{
      if(args.kind==='read'){
        saved=null;const current=selection();
        if(!current.text)throw new Error('请先在本机网页选中文字');
        // Bound the JSON representation: control characters expand during wire
        // serialization, and the tunnel also needs room for its response envelope.
        if(new TextEncoder().encode(JSON.stringify(current.text)).length>96*1024)throw new Error('选中文字编码超过 96 KiB，请缩小范围');
        const selectionId=String(++nextId);saved={...current,selectionId};
        return {text:current.text,selectionId,canCut:current.canCut};
      }
      if(args.kind!=='cut')throw new Error('剪贴板操作无效');
      const previous=saved;saved=null;
      if(!previous||args.selectionId!==previous.selectionId||!previous.canCut||!same(previous,selection()))throw new Error('源选区已改变，已复制但未删除文字');
      // execCommand preserves native undo/input but omits beforeinput in Chrome.
      // Give editors an explicit cancellable source event, then revalidate in
      // case their handler changed selection or content. It is not spoofed trusted.
      const before=new previous.doc.defaultView.InputEvent('beforeinput',{bubbles:true,composed:true,cancelable:true,inputType:'deleteByCut'});
      if(!previous.active.dispatchEvent(before)||!same(previous,selection()))throw new Error('源页面取消剪切，已复制但未删除文字');
      // Browser editing keeps undo/input behavior and never writes the source
      // OS clipboard. Selection validation and deletion share one JS task.
      if(!previous.doc.execCommand('delete'))throw new Error('源页面拒绝删除，已复制但未删除文字');
      const after=selection();
      if(same(previous,after))throw new Error('源页面未删除选中文字，内容已复制');
      return {changed:true};
    }catch(error){return {status:'clipboard-error',message:String(error.message||error)};}
  };
})()`;
