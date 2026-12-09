export function setWorkspaceStartup(state: 'pending' | 'failed' | 'ready') {
  const app = document.getElementById('root');
  const startup = document.getElementById('web-startup');
  const progress = document.getElementById('startup-progress');
  const error = document.getElementById('startup-error');
  if (!app || !startup || !progress || !error) throw new Error('工作区启动节点缺失');

  // Native hidden also works when the entry stylesheet itself fails to load.
  app.hidden = state !== 'ready';
  startup.hidden = state === 'ready';
  progress.hidden = state !== 'pending';
  error.hidden = state !== 'failed';
}
