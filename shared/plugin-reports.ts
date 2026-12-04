import type { PluginReport } from '../client/agy/plugins.ts';
export function pluginReports(values: unknown[]): PluginReport[] {
  return values.map(value => {
    if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string'
      || !('status' in value) || typeof value.status !== 'string' || !('panelCount' in value) || typeof value.panelCount !== 'number'
      || !('detail' in value) || typeof value.detail !== 'string') throw new Error('插件状态报告格式无效');
    return { id: value.id, status: value.status, panelCount: value.panelCount, detail: value.detail };
  });
}
