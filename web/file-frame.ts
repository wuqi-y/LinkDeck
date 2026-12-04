'use strict';
function receiveFile(event: MessageEvent) {
  if (event.source !== parent || event.origin !== new URL(document.URL).origin || typeof event.data?.fileHtml !== 'string') return;
  window.removeEventListener('message', receiveFile);
  // Parse under this frame's network-blocking CSP, never in the parent document.
  // The preview is static: no executable nodes, navigation, or nested browsing.
  const doc = new DOMParser().parseFromString(event.data.fileHtml, 'text/html');
  doc.querySelectorAll('script, iframe, frame, frameset, object, embed, base, form, meta[http-equiv], link').forEach(node => node.remove());
  for (const node of doc.querySelectorAll('*')) {
    for (const attr of [...node.attributes]) {
      if (/^on/i.test(attr.name)) node.removeAttribute(attr.name);
    }
    if (node.matches('a, area')) {
      for (const attr of ['href', 'xlink:href', 'ping', 'target', 'download']) node.removeAttribute(attr);
    }
  }
  document.replaceChild(document.importNode(doc.documentElement, true), document.documentElement);
  parent.postMessage({ fileRendered: true }, '*');
}
window.addEventListener('message', receiveFile);
parent.postMessage({ fileReady: true }, '*');
