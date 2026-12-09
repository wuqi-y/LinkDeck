/** Popover visibility lives in browser top-layer state, not DOM attributes.
 * Poll-time sampling runs after rrweb's mutation observer, so IDs and added DOM
 * always precede this event. Dialog metadata stays owned by rrweb. */
export const MIRROR_TOP_LAYER_CAPTURE = String.raw`function(record,emit) {
  let opened=new Map(),order=0,stopped=false,lastSample=-Infinity;
  const roots=new Map();
  const toggled=event=>{
    const node=event.target;
    if(!node?.hasAttribute?.('popover'))return;
    if(event.newState==='open')opened.set(node,++order);else opened.delete(node);
  };
  return {
    last:'[]',
    sample(){
      if(stopped)return;
      const now=performance.now();if(now-lastSample<100)return;lastSample=now;
      const seen=new Set(),visible=[];
      const visit=root=>{
        seen.add(root);
        if(!roots.has(root)){root.addEventListener('toggle',toggled,true);roots.set(root,true);}
        for(const node of root.querySelectorAll('*')){
          if(node.hasAttribute('popover')&&node.matches(':popover-open')){
            if(!opened.has(node))opened.set(node,++order);
            const id=record.mirror.getId(node);if(id>0)visible.push({id,order:opened.get(node)});
          }else opened.delete(node);
          if(node.shadowRoot)visit(node.shadowRoot);
          if(node.tagName==='IFRAME'&&node.contentDocument)visit(node.contentDocument);
        }
      };
      visit(document);
      if(visible.length>128)throw new Error('页面打开的弹层超过 128 个');
      for(const [root] of roots)if(!seen.has(root)){root.removeEventListener('toggle',toggled,true);roots.delete(root);}
      for(const [node] of opened)if(!node.isConnected)opened.delete(node);
      const nodes=visible.sort((a,b)=>a.order-b.order),state=JSON.stringify(nodes);
      if(state===this.last)return;this.last=state;
      emit({type:5,timestamp:Date.now(),data:{tag:'linkdeck-popovers',payload:{nodes}}});
    },
    close(){stopped=true;for(const [root] of roots)root.removeEventListener('toggle',toggled,true);roots.clear();opened.clear();}
  };
}`;
