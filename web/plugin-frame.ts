// This document has an opaque sandbox origin and no network permission.
function receivePanel(event: MessageEvent) {
  if (event.source !== parent || event.origin !== new URL(document.URL).origin || typeof event.data?.panelHtml !== 'string') return;
  window.removeEventListener('message', receivePanel);
  document.open(); document.write(event.data.panelHtml); document.close();
}
window.addEventListener('message', receivePanel);
parent.postMessage({ panelReady: true }, '*');
