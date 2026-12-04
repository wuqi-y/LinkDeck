import type { PluginReport } from '../../client/agy/plugins.ts';
export function pluginPresentation(report: PluginReport | undefined, selected: boolean, shared: boolean, online: boolean) {
  if (!online) return { status: 'pending', title: selected ? '待连接检测' : '未勾选',
    detail: selected ? '连接服务后检测面板能力' : '勾选并连接后检测面板能力' };
  if (selected !== shared) return { status: 'pending', title: selected ? '待保存检测' : '待取消共享',
    detail: selected ? '保存并重连后检测面板能力' : '保存并重连后停止共享；当前连接仍保留原选择' };
  if (!shared) return { status: 'pending', title: '未勾选', detail: '勾选并保存后检测面板能力' };
  if (!report) return { status: 'pending', title: '检测中', detail: '正在通过当前共享连接发现面板' };
  const titles: Record<string, string> = {
    ready: `可共享 ${report.panelCount} 个面板`, partial: `可共享 ${report.panelCount} 个面板 · 部分检测失败`,
    unsupported: '无可共享面板', error: '检测失败', unavailable: '插件不可用',
  };
  return { status: report.status, title: titles[report.status], detail: report.detail };
}

