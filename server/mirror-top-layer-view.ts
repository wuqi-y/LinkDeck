/** Operates only on inert replay nodes. Native show/hide preserves :popover-open,
 * clipping escape and ::backdrop without a second rendered copy of site content. */
export const MIRROR_TOP_LAYER_VIEW = String.raw`function() {
  let shown=[];
  return {
    reset(){shown=[];},
    before(event,mirror){
      if(event.type!==3||event.data.source!==0)return;
      for(const mutation of event.data.attributes||[]){
        if(mutation.attributes.open!==null)continue;
        const node=mirror.getNode(mutation.id);
        // WebKit keeps :modal after rrweb removes [open]. Exit the native layer
        // before that removal; otherwise a closed dialog leaves the page inert.
        if(node?.tagName==='DIALOG'&&node.matches(':modal'))node.close();
      }
    },
    apply(event,mirror){
      if(event.type!==5||event.data?.tag!=='linkdeck-popovers')return false;
      const entries=event.data.payload?.nodes;
      if(!Array.isArray(entries)||entries.length>128||entries.some(row=>!Number.isSafeInteger(row.id)||row.id<1||!Number.isSafeInteger(row.order)||row.order<1)||new Set(entries.map(row=>row.id)).size!==entries.length)throw new Error('弹层状态无效');
      const wanted=entries.map(row=>{const node=mirror.getNode(row.id);if(!node?.isConnected||!node.hasAttribute('popover'))throw new Error('弹层节点已失效');return {...row,node};});
      for(const {node} of shown)if(node.isConnected&&node.matches(':popover-open')&&!wanted.some(row=>row.node===node))node.hidePopover();
      for(const {node,order} of wanted){
        if(node.matches(':popover-open')){if(shown.some(row=>row.node===node&&row.order===order))continue;node.hidePopover();}
        if(typeof node.showPopover!=='function')throw new Error('当前浏览器不支持网页弹层');
        node.showPopover();
      }
      shown=wanted;return true;
    }
  };
}`;
