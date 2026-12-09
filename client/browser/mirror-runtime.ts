import { MIRROR_CLIPBOARD } from './mirror-clipboard.ts';
import { MIRROR_AUDIO_CAPTURE } from './mirror-audio.ts';
import { MIRROR_TOP_LAYER_CAPTURE } from './mirror-top-layer.ts';

/** Runs only in the original page. The recorder and its state stay in a remote
 * object closure; no application scripts or storage are exported to the viewer. */
export const MIRROR_RUNTIME = String.raw`function(record) {
  const CHUNK_BYTES = 24 * 1024, BUFFER_BYTES = 32 * 1024 * 1024;
  const encoder = new TextEncoder(), chunks = [], closedShadows = new Set();
  const clipboard=${MIRROR_CLIPBOARD};
  const audio=(${MIRROR_AUDIO_CAPTURE})();
  let sequence = 0, eventId = 0, acknowledged = 0, delivered = 0, bytes = 0, failure = '', stopped = false, stop;
  const metadata = () => ({ url: location.href, width: window.innerWidth || document.documentElement.clientWidth, height: window.innerHeight || document.documentElement.clientHeight });
  const check = () => { if (failure || stopped) throw new Error(failure || '镜像采集已关闭'); };
  const emit = event => {
    if (stopped || failure) return;
    try {
      const encoded = encoder.encode(JSON.stringify(event));
      if (bytes + encoded.length > BUFFER_BYTES) throw new Error('未确认的页面增量超过 32 MiB，请重新打开页面');
      const id = ++eventId, total = Math.ceil(encoded.length / CHUNK_BYTES);
      for (let part = 0; part < total; part++) {
        const piece = encoded.subarray(part * CHUNK_BYTES, (part + 1) * CHUNK_BYTES);
        let binary = ''; for (let i = 0; i < piece.length; i++) binary += String.fromCharCode(piece[i]);
        chunks.push({ sequence: ++sequence, eventId: id, part, total, data: btoa(binary), bytes: piece.length });
      }
      bytes += encoded.length;
    } catch (error) { failure = String(error && error.message || error); if (stop) stop(); }
  };
  const topLayer=(${MIRROR_TOP_LAYER_CAPTURE})(record,emit);
  const node = id => {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('镜像节点 ID 无效');
    const value = record.mirror.getNode(id);
    if (!value || value.nodeType !== 1 || !value.isConnected) throw new Error('镜像节点已失效');
    return value;
  };
  const rect = (value, allowEmpty = false) => {
    const r = value.getBoundingClientRect();
    let x = r.left, y = r.top, view = value.ownerDocument.defaultView;
    while (view && view !== window) {
      const frame = view.frameElement;
      if (!frame) throw new Error('无法定位嵌套页面节点');
      const parent = frame.getBoundingClientRect(); x += parent.left + frame.clientLeft; y += parent.top + frame.clientTop; view = frame.ownerDocument.defaultView;
    }
    if (![x,y,r.width,r.height].every(Number.isFinite) || (!allowEmpty && (r.width <= 0 || r.height <= 0))) throw new Error('镜像节点当前不可见');
    return { x, y, width: r.width, height: r.height };
  };
  const kind = value => {
    if (value.tagName === 'CANVAS') return 'canvas';
    if (value.tagName === 'VIDEO') return 'video';
    if (closedShadows.has(value)) return 'closed-shadow';
    if (value.tagName === 'IFRAME') {
      try { if (value.contentDocument && record.mirror.getId(value.contentDocument) > 0) return null; } catch { /* Cross-origin frames require a cropped native surface. */ }
      return 'iframe';
    }
    return null;
  };
  stop = record({ emit, recordCanvas: false, recordCrossOriginIframes: false, collectFonts: true, inlineStylesheet: true,
    maskAllInputs: false, slimDOMOptions: { script: true }, sampling: { scroll: 32, mousemove: 50, mousemoveCallback: 50 } });
  if (typeof stop !== 'function') throw new Error('Chrome 未启动 DOM 采集');
  check();
  return { execute(op, args = {}) {
    if (op === 'close') { if (!stopped) { stopped = true; stop(); audio.close(); topLayer.close(); chunks.length = 0; closedShadows.clear(); } return {}; }
    check();
    if (op === 'poll') {
      const after = args.after;
      if (!Number.isSafeInteger(after) || after < acknowledged || after > delivered) throw new Error('页面增量确认序号无效');
      acknowledged = after;
      while (chunks.length && chunks[0].sequence <= after) bytes -= chunks.shift().bytes;
      topLayer.sample();
      if (!chunks.length) return { ...metadata(), pending: true };
      // Bound both replay work and encoded tunnel payload. Older viewers ack one chunk at a time.
      const batch = [];
      let size = 0;
      for (const { bytes: length, ...chunk } of chunks) {
        if (batch.length >= 32 || size + length > 2 * CHUNK_BYTES) break;
        batch.push(chunk); size += length;
        if (!args.batch) break;
      }
      delivered = Math.max(delivered, batch[batch.length - 1].sequence);
      return args.batch ? { ...metadata(), chunks: batch } : { ...metadata(), chunk: batch[0] };
    }
    if (op === 'metadata') return metadata();
    if (op === 'audio-read') return audio.read();
    if (op === 'audio-close') { audio.close(); return {}; }
    if (op === 'clipboard') return clipboard(args);
    if (op === 'form') {
      const target=node(args.nodeId), view=target.ownerDocument.defaultView;
      if(target.disabled||target.readOnly||target.matches(':disabled'))throw new Error('源控件不可编辑');
      let changed=false;
      if(args.kind==='select'&&target.tagName==='SELECT') {
        const indices=args.indices;
        if(!Array.isArray(indices)||(!target.multiple&&indices.length!==1))throw new Error('源选项数量无效');
        for(const index of indices){const option=target.options[index];if(!Number.isSafeInteger(index)||!option||option.disabled||option.parentElement?.disabled)throw new Error('源选项不可选择');}
        const selected=new Set(indices);changed=Array.from(target.options).some((option,index)=>option.selected!==selected.has(index));
        if(changed)Array.from(target.options).forEach((option,index)=>{option.selected=selected.has(index);});
      } else if(args.kind==='input'&&target.tagName==='INPUT'&&['date','time','month','week','datetime-local','color'].includes(target.type)) {
        // Validate with the source engine's own value sanitizer before touching
        // its actual field; Safari and Chrome support different picker widgets.
        const probe=target.cloneNode();probe.value=args.value;
        if(probe.value!==args.value)throw new Error('源控件不接受此值');
        changed=target.value!==args.value;
        if(changed)Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype,'value').set.call(target,args.value);
      } else throw new Error('该节点不是支持的原生选择控件');
      // These source DOM events are intentionally not claimed to be trusted.
      // Original site listeners run here once; the viewer only waits for replay.
      if(changed)for(const type of ['input','change'])target.dispatchEvent(new view.Event(type,{bubbles:true,composed:true}));
      return {changed};
    }
    if (op === 'closed-shadow') { if (args.node && args.node.isConnected) closedShadows.add(args.node); return {}; }
    if (op === 'input-point') {
      const target = record.mirror.getNode(args.nodeId);
      if (!target?.isConnected || target.nodeType !== 1) return { status: 'stale-target' };
      const r = rect(target, true);
      const x = r.x + r.width * args.offsetX, y = r.y + r.height * args.offsetY;
      if (!r.width || !r.height || x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return { status: 'stale-target' };
      return { x, y };
    }
    if (op === 'rect') {
      // Enumeration and capture are separate requests. Virtualized lists can
      // remove a canvas between them while the source document stays current.
      if (args.surfaceOnly && !record.mirror.getNode(args.nodeId)?.isConnected) return { pending: true };
      const value = node(args.nodeId);
      if (args.surfaceOnly && !kind(value)) throw new Error('该节点不是局部像素表面');
      const r = rect(value, args.surfaceOnly);
      return { ...r, pageX: window.scrollX || 0, pageY: window.scrollY || 0, dpr: window.devicePixelRatio || 1 };
    }
    if (op === 'surfaces') {
      const surfaces = [], visit = root => {
        for (const value of root.querySelectorAll('*')) {
          const type = kind(value), id = record.mirror.getId(value);
          if (type && id > 0) {
            const r = rect(value, true);
            const x = Math.max(0, r.x), y = Math.max(0, r.y), width = Math.min(r.x + r.width, window.innerWidth) - x, height = Math.min(r.y + r.height, window.innerHeight) - y;
            if (width > 0 && height > 0) surfaces.push({ id, x, y, width, height, kind: type });
          }
          if (value.shadowRoot) visit(value.shadowRoot);
          if (value.tagName === 'IFRAME' && !type) { try { if (value.contentDocument) visit(value.contentDocument); } catch { /* The frame may navigate between enumeration and access. */ } }
        }
      };
      visit(document);
      if (surfaces.length > 64) throw new Error('页面可见像素表面超过 64 个');
      return { surfaces };
    }
    throw new Error('不支持的镜像采集操作');
  } };
}`;

export const MIRROR_DISPATCH = 'function(op, args) { return this.execute(op, args); }';

export function mirrorExpression(bundle: string) {
  // Select the UMD CommonJS branch inside this closure, preserving an existing
  // application-owned window.rrwebRecord and avoiding a second application run.
  return `(function() { const module = { exports: {} }, exports = module.exports; ${bundle}\nreturn (${MIRROR_RUNTIME})(module.exports.record); })()`;
}
