// Opt-in live UI regression. The chain runner supplies an isolated guest
// profile. Only the login dialog and an unsubmitted composer draft are used.
const assert = require('node:assert/strict');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
module.exports = async function checkArena(source, viewer, proxy) {
  const debug = viewer.webContents.debugger;
  const evaluate = expression => source.webContents.executeJavaScript(expression);
  async function until(check, label) {
    for (let i = 0; i < 150; i++) {
      const result = await check(); if (result) return result;
      await pause(80);
    }
    throw new Error('Timeout: ' + label);
  }
  const context = await until(async () => {
    const {frameTree} = await debug.sendCommand('Page.getFrameTree');
    const target = frameTree.childFrames?.find(row => row.frame.url.startsWith(proxy));
    if (target) return (await debug.sendCommand('Page.createIsolatedWorld', {frameId:target.frame.id,worldName:'live-ui'})).executionContextId;
  }, 'viewer frame');
  async function view(expression) {
    const result=await debug.sendCommand('Runtime.evaluate',{contextId:context,expression,returnByValue:true});
    if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);
    return result.result.value;
  }
  const field='textarea[aria-label="要交付的工作"]',login='button[data-tip="登录"]';
  const dom="document.querySelector('#stage iframe')?.contentDocument";
  await until(()=>view(`!!${dom}?.querySelector('${field}')`),'mirror snapshot');
  async function click(selector){
    const point=await view(`(()=>{const f=document.querySelector('#stage iframe'),el=[...f.contentDocument.querySelectorAll(${JSON.stringify(selector)})].find(node=>node.getClientRects().length&&node.getBoundingClientRect().right>0);const r=el.getBoundingClientRect(),o=f.getBoundingClientRect(),scale=o.width/f.offsetWidth;return {x:o.x+(r.x+r.width/2)*scale,y:o.y+(r.y+r.height/2)*scale,height:innerHeight,width:innerWidth}})()`);
    assert.ok(point.x>0&&point.x<point.width&&point.y>0&&point.y<point.height,'Offscreen '+selector+' '+JSON.stringify(point));
    if(await view("matchMedia('(pointer:coarse)').matches")){
      await debug.sendCommand('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:point.x,y:point.y}]});
      await debug.sendCommand('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    }else for(const type of ['mousePressed','mouseReleased'])await debug.sendCommand('Input.dispatchMouseEvent',{type,x:point.x,y:point.y,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1});
  }
  await click(field);
  await until(()=>evaluate(`document.activeElement.matches('${field}')`),'source textarea focus');
  await debug.sendCommand('Input.insertText',{text:'未提交草稿'});
  await until(()=>evaluate(`document.querySelector('${field}').value==='未提交草稿'`),'source textarea text');
  await until(()=>view(`${dom}.querySelector('${field}').value==='未提交草稿'`),'draft visible in mirror');
  await click(login);
  const modal='[role="dialog"], dialog[open], [aria-modal="true"]';
  await until(()=>evaluate(`!!document.querySelector('${modal}')`),'source login dialog');
  await until(()=>view(`!!${dom}.querySelector('${modal}')?.getBoundingClientRect().height`),'visible mirror login dialog');
  const title=await view(`${dom}.querySelector('${modal}').innerText`);
  assert.match(title,/登录 Work Arena/);
  const close='[aria-label="关闭"]';
  await click(close);
  await debug.sendCommand('Emulation.setDeviceMetricsOverride',{width:390,height:720,deviceScaleFactor:1,mobile:true});
  await debug.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:true});
  await until(()=>evaluate('innerWidth===390'),'source reflow');
  const menu='[aria-label="打开菜单"]';
  await until(()=>view(`${dom}.querySelector('${menu}').getBoundingClientRect().width>0`),'mobile menu visible');
  await click(menu);
  await until(()=>view(`(()=>{return [...${dom}.querySelectorAll('${login}')].some(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.x>=0})})()`),'mobile sidebar');
  await click(login);
  await until(()=>view(`[...${dom}.querySelectorAll('${modal}')].some(el=>el.innerText.includes('登录 Work Arena'))`),'mobile login dialog');
  console.log(JSON.stringify({pass:true,cases:['guest composer draft in Chrome and mirror','desktop sidebar login','390px touch menu and login dialog']}));
};
