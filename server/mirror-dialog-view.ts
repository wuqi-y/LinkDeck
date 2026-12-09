/** This editor lives in the trusted parent. Site-supplied messages are text. */
export const MIRROR_DIALOG_VIEW = String.raw`
  let modal=null;
  function showSourceDialog(dialog) {
    if(modal && modal.dataset.id===dialog?.id)return;
    modal?.remove();modal=null;
    if(!dialog)return;
    const box=document.createElement('dialog'), label=document.createElement('p');
    modal=box;box.dataset.id=dialog.id;label.textContent=dialog.message;box.append(label);
    const field=document.createElement('input');
    if(dialog.type==='prompt'){field.value=dialog.defaultPrompt;field.setAttribute('aria-label','输入答复');box.append(field);}
    let submitted=false;
    async function answer(accept) {
      if(submitted||modal!==box)return;
      submitted=true;
      for(const control of box.querySelectorAll('input,button'))control.disabled=true;
      try {
        await json('/__linkdeck/dialog',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
          dialogId:dialog.id,documentId:dialog.documentId,accept,...(accept&&dialog.type==='prompt'?{promptText:field.value}:{})
        })});
      } catch(error){box.remove();fail(error);}
    }
    for(const [name,accept] of dialog.type==='alert'?[['确定',true]]:[['取消',false],['确定',true]]){
      const button=document.createElement('button');button.type='button';button.textContent=name;
      button.addEventListener('click',()=>answer(accept));box.append(button);
    }
    field.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();void answer(true);}});
    box.addEventListener('cancel',e=>{e.preventDefault();void answer(dialog.type==='alert');});
    document.body.append(box);box.showModal();
  }`;
