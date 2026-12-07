import type { Tool, ListRootsResult } from '@modelcontextprotocol/sdk/types.js';
import type { StdioServerParameters } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { AgentKind } from '../../shared/agents.ts';
export interface PluginReport { id: string; status: string; panelCount: number; detail: string }
interface ServerConfig { command?: string; disabled?: boolean; url?: string; serverUrl?: string; cwd?: string; args?: string[]; env?: Record<string, string>; enabledTools?: string[]; disabledTools?: string[] }
interface Plugin { id: string; root: string; name: string; version?: string; servers: Record<string, ServerConfig> }
interface PanelTool extends Omit<Tool, '_meta'> {
  _meta?: { ui?: { resourceUri?: string; visibility?: string[] }; 'ui/resourceUri'?: string; 'com.google.antigravity/ui'?: { entrypoints?: { type: string; title?: string }[] } };
}
interface PanelServer { stamp: string; client: Client; tools: PanelTool[]; pages: Map<string, { html: string; version: string }> }
interface Panel { id: string; kind: AgentKind; title: string; project: string; projectId?: string; updatedAt?: number; runStatus?: string; writable: boolean; key: string; server: PanelServer; pluginId: string; serverName: string; entry: PanelTool; uri: string }
import { errorCode, errorMessage } from '../../shared/errors.ts';
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { isAbsolute, join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { configDir, dataDir, projects } from './store.ts';

const APP_MIME = 'text/html;profile=mcp-app';
const PAGE_CHARS = 128 * 1024;
const discoveryTimeout = { timeout: 8000 };
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const resourceUri = (tool: PanelTool) => tool._meta?.ui?.resourceUri ?? tool._meta?.['ui/resourceUri'];
const isLocalServer = (config: ServerConfig | undefined): config is ServerConfig & { command: string } => Boolean(config?.command && !config.disabled && !config.url && !config.serverUrl);
const visible = (tool: PanelTool, audience: string) => !tool._meta?.ui?.visibility || tool._meta.ui.visibility.includes(audience);

async function optionalJson(file: string) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (errorCode(error) === 'ENOENT') return null; throw error; }
}

export async function installedPlugins(dir = configDir, selected?: string[], onError?: (id: string, error: unknown) => void): Promise<Plugin[]> {
  if (selected && !selected.length) return [];
  const base = join(dir, 'plugins');
  let folders;
  try { folders = await readdir(base, { withFileTypes: true }); }
  catch (error) { if (errorCode(error) === 'ENOENT') return []; throw error; }
  const settings = await optionalJson(join(dir, 'config.json'));
  const result = [];
  for (const folder of folders) {
    const id = folder.name;
    if (!folder.isDirectory() || (selected && !selected.includes(id)) || settings?.plugins?.[id]?.enabled === false) continue;
    try {
      const root = join(base, id);
      const manifest = await optionalJson(join(root, 'plugin.json'));
      if (!manifest || settings?.plugins?.[manifest.name]?.enabled === false) continue;
      const config = await optionalJson(join(root, 'mcp_config.json'));
      if (config?.mcpServers) result.push({ id, root, name: String(manifest.displayName || manifest.name || id).slice(0, 200),
        version: manifest.version, servers: config.mcpServers });
    } catch (error) {
      // Discovery can isolate a broken plugin only when its caller surfaces the
      // failure. Selection validation and tool authorization remain fail-closed.
      if (!onError) throw error;
      onError(id, error);
    }
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

function launchOptions(plugin: Plugin, config: ServerConfig, dir: string, data: string): StdioServerParameters {
  const variables: Record<string, string> = { PLUGIN_ROOT: plugin.root, PLUGIN_DATA: join(data, 'plugin_data', plugin.id) };
  const expand = (value: unknown) => {
    if (typeof value !== 'string') throw new Error('插件启动清单格式无效');
    return value.replace(/\$\{([^}]+)\}/g, (_, key) => {
      if (!Object.hasOwn(variables, key)) throw new Error('插件启动清单包含未支持的变量 ' + key);
      return variables[key];
    });
  };
  // Only the installed manifest supplies process arguments. Keep relay secrets out of child processes.
  const env = Object.fromEntries(Object.entries(config.env || {}).map(([key, value]) => [key, expand(value)]));
  Object.assign(env, variables, { ANTIGRAVITY_CONFIG_DIR: dir, ANTIGRAVITY_APP_DATA_DIR: data });
  if (process.env.SSH_AUTH_SOCK) env.SSH_AUTH_SOCK = process.env.SSH_AUTH_SOCK;
  const cwd = resolve(plugin.root, expand(config.cwd ?? '.'));
  let command = expand(config.command);
  if (command === 'node') {
    command = process.execPath;
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  } else if (/[\\/]/.test(command) && !isAbsolute(command)) command = resolve(cwd, command);
  return { cwd, command, args: (config.args || []).map(expand), env, stderr: 'ignore' };
}

async function connect(options: StdioServerParameters, roots: () => Promise<ListRootsResult>) {
  const client = new Client({ name: 'Remote SSH', version: '1.0' }, { capabilities: {
    roots: {},
    extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [APP_MIME] },
      'com.google.antigravity/ui': { entrypoints: ['aux_pane', 'global'] } },
  } });
  client.setRequestHandler(ListRootsRequestSchema, roots);
  try {
    await client.connect(new StdioClientTransport(options), discoveryTimeout);
    return client;
  } catch (error) { await client.close(); throw error; }
}

async function listTools(client: Client): Promise<PanelTool[]> {
  if (!client.getServerCapabilities()?.tools || !client.getServerCapabilities()?.resources) return [];
  const result: PanelTool[] = [], cursors = new Set<string | undefined>();
  let cursor;
  do {
    const page = await client.listTools({ cursor }, discoveryTimeout);
    result.push(...page.tools);
    cursor = page.nextCursor;
    if (result.length > 2048 || cursors.size > 64 || (cursor && cursors.has(cursor))) throw new Error('插件工具清单过大或游标重复');
    cursors.add(cursor);
  } while (cursor);
  return result;
}

function appTools(panel: Panel) {
  // Tools without a visibility restriction follow MCP Apps' default (model and app).
  return panel.server.tools.filter(tool => visible(tool, 'app') && (!resourceUri(tool) || resourceUri(tool) === panel.uri));
}

export class PluginPanels {
  readonly ids: string[];
  private dir: string;
  private data: string;
  private projectIds: string[];
  private servers = new Map<string, PanelServer>();
  items = new Map<string, Panel>();
  reports = new Map<string, PluginReport>();
  private closed = false;
  constructor(ids: string[], { dir = configDir, data = dataDir, projectIds = [] }: { dir?: string; data?: string; projectIds?: string[] } = {}) {
    this.ids = ids; this.dir = dir; this.data = data; this.projectIds = projectIds;
  }

  async stamp(plugin: Plugin, config: ServerConfig) {
    const file = await stat(join(plugin.root, 'plugin.json'));
    return digest([plugin.root, plugin.version, config, file.ino, file.mtimeMs]);
  }

  async updateServer(plugin: Plugin, name: string, config: ServerConfig, key: string) {
    const options = launchOptions(plugin, config, this.dir, this.data);
    const stamp = await this.stamp(plugin, config);
    let server = this.servers.get(key);
    if (server?.stamp !== stamp) {
      if (server) await this.drop(key);
      const client = await connect(options, async () => {
        // MCP roots identify the selected workspaces. A locally authorized plugin retains its own permissions.
        const selected = this.projectIds.length ? (await projects(this.dir)).filter(p => this.projectIds.includes(p.id)) : [];
        return { roots: selected.flatMap(p => p.roots.map(root => ({ uri: pathToFileURL(root).href, name: p.name }))) };
      });
      if (this.closed) { await client.close(); return { entries: [], detail: '' }; }
      server = { stamp, client, tools: [], pages: new Map() };
      this.servers.set(key, server);
    }
    const tools = (await listTools(server!.client)).filter(tool =>
      (!config.enabledTools || config.enabledTools.includes(tool.name)) && !config.disabledTools?.includes(tool.name));
    server!.tools = tools;
    const entries: Panel[] = [];
    for (const tool of tools) {
      const uri = resourceUri(tool);
      const entrypoints = tool._meta?.['com.google.antigravity/ui']?.entrypoints || [];
      if (typeof uri !== 'string' || !uri.startsWith('ui://') || entrypoints.some(e => e.type === 'file')) continue;
      const menu = entrypoints.find(e => e.type === 'aux_pane' || e.type === 'global');
      if (!menu && !visible(tool, 'model')) continue;
      const id = 'panel.' + digest([key, stamp, tool.name, uri, tool.inputSchema]);
      const title = menu?.title || tool.title || tool.name;
      entries.push({ id, kind: 'plugin', title: String(title).slice(0, 256), project: plugin.name,
        writable: true, key, server: server!, pluginId: plugin.id, serverName: name, entry: tool, uri });
    }
    const capabilities = server!.client.getServerCapabilities();
    let detail = '';
    if (!capabilities?.tools) detail = '未提供 MCP 面板入口工具';
    else if (!capabilities.resources) detail = '仅提供 MCP 工具，未提供面板资源';
    else if (!tools.length) detail = '未发现启用的 MCP 工具';
    else if (!entries.length) detail = '未声明当前宿主可共享的 MCP Apps 面板入口';
    return { entries, detail };
  }

  async drop(key: string) {
    const server = this.servers.get(key);
    if (!server) return;
    this.servers.delete(key);
    await server.client.close();
  }

  async refresh() {
    const next = new Map<string, Panel>(), active = new Set<string>(), errors: string[] = [];
    const reports = new Map<string, PluginReport>(this.ids.map(id => [id, {
      id, status: 'unavailable', panelCount: 0, detail: '插件已停用、卸载或不再声明 MCP 服务',
    }]));
    const plugins = await installedPlugins(this.dir, this.ids, (id, error) => {
      const detail = '读取插件配置失败：' + errorMessage(error);
      reports.set(id, { id, status: 'error', panelCount: 0, detail: detail.slice(0, 1200) });
      errors.push(id + '：' + detail);
    });
    for (const plugin of plugins) {
      const reasons = [];
      let panelCount = 0, failed = false;
      for (const [name, config] of Object.entries(plugin.servers)) {
        if (this.closed) return [];
        if (!isLocalServer(config)) {
          const reason = config?.disabled ? 'MCP 服务已停用'
            : config?.url || config?.serverUrl ? '当前仅支持本地 stdio MCP 服务' : '未配置本地 MCP 启动命令';
          reasons.push(name + '：' + reason);
          continue;
        }
        const key = JSON.stringify([plugin.id, name]);
        active.add(key);
        try {
          const { entries, detail } = await this.updateServer(plugin, name, config, key);
          for (const entry of entries) next.set(entry.id, entry);
          panelCount += entries.length;
          if (detail) reasons.push(name + '：' + detail);
        } catch (error) {
          await this.drop(key);
          failed = true;
          reasons.push(name + '：检测失败，' + errorMessage(error));
          errors.push(plugin.name + ' / ' + name + '：' + errorMessage(error));
        }
      }
      if (!Object.keys(plugin.servers).length) reasons.push('未配置 MCP 服务');
      // Derive capability reports from this same discovery pass; the settings UI
      // must not create a second MCP connection just to inspect a checkbox.
      const status = panelCount ? (failed ? 'partial' : 'ready') : (failed ? 'error' : 'unsupported');
      reports.set(plugin.id, { id: plugin.id, status, panelCount, detail: reasons.join('；').slice(0, 1200) });
    }
    for (const key of this.servers.keys()) if (!active.has(key)) await this.drop(key);
    if (!this.closed) { this.items = next; this.reports = reports; }
    return errors;
  }

  async call(id: string, op: string, args: Record<string, unknown> = {}) {
    const panel = this.items.get(id);
    if (this.closed || !panel || this.servers.get(panel.key) !== panel.server) throw new Error('插件入口已更新或关闭');
    // A local disable/uninstall revokes a tool even between two catalog broadcasts.
    const [plugin] = await installedPlugins(this.dir, [panel.pluginId]);
    const config = plugin?.servers[panel.serverName];
    if (!isLocalServer(config) ||
      panel.server.stamp !== await this.stamp(plugin, config) || this.closed || this.servers.get(panel.key) !== panel.server) {
      throw new Error('插件授权或版本已改变');
    }
    const { client, pages } = panel.server;
    if (op === 'panel') {
      if (args.offset !== undefined) {
        const page = pages.get(id);
        if (!page || page.version !== args.version || typeof args.offset !== 'number' || !Number.isSafeInteger(args.offset) ||
          args.offset <= 0 || args.offset >= page.html.length || args.offset % PAGE_CHARS) throw new Error('插件页面分片已失效');
        const html = page.html.slice(args.offset, args.offset + PAGE_CHARS);
        if (args.offset + html.length === page.html.length) pages.delete(id);
        return { html };
      }
      // Never accept a resource URI or filesystem path supplied by the browser.
      const { contents } = await client.readResource({ uri: panel.uri }, discoveryTimeout);
      const page = contents.find(content => content.uri === panel.uri &&
        content.mimeType?.replace(/\s/g, '').toLowerCase() === APP_MIME);
      if (!page || (!('text' in page) && !('blob' in page))) throw new Error('插件未返回 MCP Apps HTML 页面');
      const html = 'text' in page ? page.text : Buffer.from(page.blob, 'base64').toString('utf8');
      if (Buffer.byteLength(html) > 10 * 1024 * 1024) throw new Error('插件页面超过 10 MiB');
      const version = createHash('sha256').update(html).digest('hex');
      pages.delete(id);
      if (html.length > PAGE_CHARS) {
        // A viewer may detach mid-transfer. Bound incomplete snapshots per server.
        if (pages.size >= 4) pages.delete(pages.keys().next().value!);
        pages.set(id, { html, version });
      }
      return { html: html.slice(0, PAGE_CHARS), version, length: html.length, tool: panel.entry };
    }
    if (op === 'tools') return { tools: appTools(panel) };
    if (op === 'launch') return client.callTool({ name: panel.entry.name, arguments: args }, undefined, { timeout: 180_000 });
    if (op !== 'tool' || !appTools(panel).some(tool => tool.name === args.name)) throw new Error('此面板无权调用该工具');
    return client.callTool({ name: String(args.name), arguments: (args.arguments ?? {}) as Record<string, unknown> }, undefined, { timeout: 180_000 });
  }

  async close() {
    this.closed = true;
    this.items.clear();
    this.reports.clear();
    await Promise.all([...this.servers.keys()].map(key => this.drop(key)));
  }
}
