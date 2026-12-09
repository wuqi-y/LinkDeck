// Capture real Chromium DOM/native top-layer state through the production recorder.
const { app, BrowserWindow, session } = require('electron');
const { readFileSync, writeFileSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, dirname } = require('node:path');
require('tsx/cjs');
const { mirrorExpression } = require('../../client/browser/mirror-runtime.ts');
const output = process.argv[2];
if (!output) throw new Error('Output JSON path required');
const profile = mkdtempSync(join(tmpdir(), 'linkdeck-top-layer-source-')); app.setPath('userData', profile);
const record = readFileSync(join(dirname(require.resolve('@rrweb/record')), 'record.umd.min.cjs'), 'utf8');
const modules = ['react', 'scheduler', 'react-dom', 'react-dom/client'].map(name => {
  const base = name === 'react-dom/client' ? 'react-dom' : name;
  const file = name === 'react-dom/client' ? 'react-dom-client.production.js' : name + '.production.js';
  const path = require.resolve(base, { paths: [dirname(require.resolve('react-dom'))] });
  return `modules[${JSON.stringify(name)}]=function(module,exports,require){${readFileSync(join(dirname(path), 'cjs', file), 'utf8')}\n};`;
}).join('\n');
const html = `<!doctype html><html><head><style>
body{margin:0;font:16px sans-serif}#clip{width:80px;height:80px;overflow:hidden;transform:translate(30px,20px)}
dialog{width:260px;height:140px;padding:12px}dialog::backdrop{background:rgba(20,40,60,.5)}
[popover]{width:220px;height:80px;margin:180px auto 0;padding:10px}[popover]:popover-open{background:rgb(11,22,33);color:white}
#portal{position:fixed;inset:150px 80px auto auto;z-index:999999;width:180px;background:#123;color:white}
</style></head><body><div id="clip"><dialog id="modal"><button id="modal-action">modal action</button></dialog><div id="pop" popover="manual"><button id="pop-action">popover action</button></div></div><div id="root"></div><script>
window.siteRuns=1;window.clicks=[];document.addEventListener('click',e=>clicks.push(e.target.id));
const modules={},cache={},process={env:{NODE_ENV:'production'}};${modules}
const require=name=>{if(!cache[name]){const module={exports:{}};cache[name]=module;modules[name](module,module.exports,require)}return cache[name].exports};
const React=require('react'),ReactDOM=require('react-dom'),root=require('react-dom/client').createRoot(document.getElementById('root'));
window.portal=open=>ReactDOM.flushSync(()=>root.render(open?ReactDOM.createPortal(React.createElement('div',{id:'portal'},React.createElement('button',{id:'portal-action',onClick:()=>clicks.push('react-handler')},'React portal')),document.body):null));
document.getElementById('pop').showPopover();
</script></body></html>`;
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1000, height: 800, webPreferences: { session: session.fromPartition('top-layer-source'), sandbox: true, backgroundThrottling: false } });
  await win.webContents.session.protocol.handle('https', () => new Response(html, { headers: { 'content-type': 'text/html' } }));
  await win.loadURL('https://source.test/');
  const cdp = win.webContents.debugger; cdp.attach('1.3');
  const evaluate = async expression => { const r = await cdp.sendCommand('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  await evaluate('window.capture=' + mirrorExpression(record));
  let after = 0; const phases = [];
  async function phase(name, action) {
    if (action) await evaluate(action);
    await new Promise(resolve => setTimeout(resolve, 120));
    const chunks = [];
    for (;;) { const next = await evaluate(`capture.execute('poll',{after:${after}})`); if (next.pending) break; chunks.push(next.chunk); after = next.chunk.sequence; }
    const source = await evaluate(`(()=>{const modal=document.querySelector('#modal'),pop=document.querySelector('#pop'),rect=n=>{const r=n.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};return {width:innerWidth,height:innerHeight,modal:modal.matches(':modal'),open:modal.open,pop:pop.matches(':popover-open'),modalRect:rect(modal),popRect:rect(pop),hits:Object.fromEntries(['modal-action','pop-action','portal-action'].map(id=>{const node=document.getElementById(id);if(!node)return [id,null];const r=node.getBoundingClientRect();return [id,document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)?.id]})),portal:!!document.querySelector('#portal'),siteRuns,clicks}})()`);
    phases.push({ name, chunks, source });
  }
  await phase('already-open popover');
  await phase('modal and React portal open', 'pop.hidePopover();modal.showModal();portal(true)');
  await phase('popover over modal', 'pop.showPopover()');
  await phase('popover inside modal', 'pop.hidePopover();modal.append(pop);pop.showPopover()');
  await phase('popover reopened above modal', 'pop.hidePopover();pop.showPopover()');
  await phase('dismiss all', 'pop.hidePopover();modal.close();portal(false)');
  await phase('React portal only', 'portal(true)');
  await phase('dismiss portal', 'portal(false)');
  await phase('nonmodal dialog', 'modal.show()');
  await phase('reopen modal', 'modal.close();modal.showModal()');
  await evaluate('capture.execute("close")');
  writeFileSync(output, JSON.stringify(phases)); win.destroy();
}).then(() => app.exit(0), error => { console.error(error.stack); app.exit(1); });
app.on('quit', () => rmSync(profile, { recursive: true, force: true }));
setTimeout(() => app.exit(2), 25000).unref();
