'use strict';
function receiveFile(event: MessageEvent) {
  if (event.source !== parent || event.origin !== new URL(document.URL).origin || typeof event.data?.fileHtml !== 'string') return;
  window.removeEventListener('message', receiveFile);
  // Let the browser parse the original document and run parser-inserted scripts inside the opaque frame.
  document.open();
  document.write(event.data.fileHtml);
  document.close();
  parent.postMessage({ fileRendered: true }, '*');
}
window.addEventListener('message', receiveFile);
parent.postMessage({ fileReady: true }, '*');
