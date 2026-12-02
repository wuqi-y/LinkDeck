const initialVersion = document.currentScript?.dataset?.version || '';
const VERSION_RE = /^[a-f0-9]{64}$/;
let timer = null;

async function fetchVersion() {
  const response = await fetch('/__dev/version', { cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = (await response.text()).trim();
  return VERSION_RE.test(text) ? text : null;
}

function schedule(delay = 1200) {
  clearTimeout(timer);
  if (document.hidden) return;
  timer = setTimeout(checkVersion, delay);
}

async function checkVersion() {
  if (!VERSION_RE.test(initialVersion) || document.hidden) return;
  try {
    const version = await fetchVersion();
    if (version && version !== initialVersion) {
      // Confirm the save has settled before reloading to avoid transient partial saves.
      await new Promise(resolve => setTimeout(resolve, 180));
      const confirmed = await fetchVersion();
      if (confirmed && confirmed !== initialVersion) {
        location.reload();
        return;
      }
    }
  } catch (error) {
    // The local server can briefly disappear while dev-watch restarts it.
    console.debug('Waiting for the development server:', error.message);
  }
  schedule(1200);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) schedule(250);
  else clearTimeout(timer);
});

schedule(1200);
