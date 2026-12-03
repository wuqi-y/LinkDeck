// A local stdio peer with a paginated tool catalog and a resource larger than a relay frame.
import { createInterface } from 'node:readline';
const [id, version, mode] = process.argv.slice(2);
const uri = 'ui://' + id + '/v' + version;
const action = id + '_action_' + version;
const entry = { name: 'open_' + id, inputSchema: { type: 'object' }, _meta: { ui: { resourceUri: uri } } };
for await (const line of createInterface({ input: process.stdin })) {
  const { id: request, method, params } = JSON.parse(line);
  if (request == null) continue;
  let result;
  if (method === 'tools/list' && mode === 'error') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request, error: { code: -32603, message: 'catalog unavailable' } }) + '\n');
    continue;
  }
  if (method === 'initialize') result = { protocolVersion: params.protocolVersion,
    capabilities: mode === 'tools-only' ? { tools: {} } : { tools: {}, resources: {} }, serverInfo: { name: id, version } };
  else if (method === 'tools/list') result = params.cursor ? { tools: [
    { name: action, inputSchema: { type: 'object' }, _meta: { ui: { visibility: ['app'] } } },
    { name: 'disabled', inputSchema: { type: 'object' } },
    { name: 'private', inputSchema: { type: 'object' }, _meta: { ui: { visibility: ['model'] } } },
  ] } : { tools: [entry], nextCursor: 'actions' };
  else if (method === 'resources/read') result = { contents: [{ uri: params.uri, mimeType: 'text/html;profile=mcp-app',
    text: '<title>' + uri + '</title>' + '字'.repeat(400000) }] };
  else if (method === 'tools/call') result = { content: [{ type:'text', text: params.name }],
    structuredContent: { args: params.arguments, version, directory: process.cwd(), data: process.env.PLUGIN_DATA } };
  else throw new Error('unexpected method ' + method);
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request, result }) + '\n');
}
