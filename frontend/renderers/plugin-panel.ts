import type { AgentCaller, Panel, Report } from './types.ts';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { errorMessage } from '../../shared/errors.ts';
// The plugin owns the HTML and tool contract. Only this outer document owns the relay session.
export function mountPanel(container: HTMLElement, panel: Panel, args: Record<string, unknown>, call: AgentCaller, report: Report) {
  const frame = document.createElement('iframe');
  frame.title = panel.tool.title || panel.tool.name;
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.src = '/plugin-frame';
  let state = 'loading';
  const post = (message: unknown) => {
    if (String(state) !== 'closed') frame.contentWindow!.postMessage(message, '*');
  };
  const notify = (method: string, params: unknown) => post({ jsonrpc: '2.0', method, params });
  const timeout = setTimeout(() => report('插件未完成 MCP Apps 初始化，请检查页面所需的宿主能力'), 15000);

  async function receive(event: MessageEvent) {
    if (event.source !== frame.contentWindow || event.origin !== 'null') return;
    const msg = event.data;
    if (msg?.panelReady && state === 'loading') {
      state = 'handshake';
      post({ panelHtml: panel.html });
      return;
    }
    if (msg?.jsonrpc !== '2.0') return;
    if (msg.method === 'ui/notifications/initialized' && state === 'initializing' && msg.id == null) {
      state = 'ready';
      clearTimeout(timeout);
      notify('ui/notifications/tool-input', { arguments: args });
      try {
        const result = await call<CallToolResult>('launch', args);
        notify('ui/notifications/tool-result', result);
        if (result.isError && String(state) !== 'closed') report(result.content?.find(c => c.type === 'text')?.text || '插件入口执行失败');
      } catch (err) {
        notify('ui/notifications/tool-result', { isError: true, content: [{ type: 'text', text: errorMessage(err) }] });
        if (String(state) !== 'closed') report(errorMessage(err));
      }
      return;
    }
    if (msg.id == null) return;
    let result;
    try {
      if (msg.method === 'ui/initialize' && state === 'handshake') {
        state = 'initializing';
        result = { protocolVersion: '2026-01-26', hostInfo: { name: 'Remote SSH', version: '1.0' },
          hostCapabilities: { serverTools: {}, sandbox: { permissions: {}, csp: {} } },
          hostContext: { toolInfo: { tool: panel.tool }, displayMode: 'inline', availableDisplayModes: ['inline'],
            platform: navigator.maxTouchPoints ? 'mobile' : 'web', locale: navigator.language,
            theme: document.documentElement.dataset.theme } };
      } else if (msg.method === 'ping') result = {};
      else if (state === 'ready' && msg.method === 'tools/list') result = await call('tools');
      else if (state === 'ready' && msg.method === 'tools/call') {
        result = await call('tool', { name: msg.params.name, arguments: msg.params.arguments ?? {} });
      } else {
        post({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: '手机宿主未提供此方法：' + msg.method } });
        return;
      }
      post({ jsonrpc: '2.0', id: msg.id, result });
    } catch (err) {
      post({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: errorMessage(err) } });
    }
  }
  const updateTheme = () => {
    if (state === 'ready') notify('ui/notifications/host-context-changed', { theme: document.documentElement.dataset.theme });
  };
  window.addEventListener('agy-theme', updateTheme);
  window.addEventListener('message', receive);
  container.replaceChildren(frame);
  return () => {
    state = 'closed';
    clearTimeout(timeout);
    window.removeEventListener('agy-theme', updateTheme);
    window.removeEventListener('message', receive);
    frame.remove();
  };
}
