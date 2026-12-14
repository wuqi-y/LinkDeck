import { errorMessage } from '../../../shared/errors.ts';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { ipcDir, pipeName, privateDirectory, publishPipe, submissionTimeout } from './ipc.ts';
import { cancelCascade, createConversation, deleteQueuedMessage, forkConversation, modelOptions, probeRuntime, queuedMessages, respondInteraction, sendMessage, stepActivity } from './message.ts';

await privateDirectory(true);
const server = createServer(socket => {
  let input = '';
  socket.setEncoding('utf8');
  socket.on('error', () => socket.destroy());
  socket.setTimeout(40_000, () => socket.destroy());
  const receive = async (chunk: string) => {
    input += chunk;
    if (Buffer.byteLength(input) > 100_000) { socket.destroy(); return; }
    if (!input.includes('\n')) return;
    socket.off('data', receive);
    try {
      const message = JSON.parse(input);
      if (message.op === 'create' || message.op === 'message') socket.setTimeout(submissionTimeout(message) + 5_000);
      let value;
      if (message.ping === true) {
        await probeRuntime();
        value = { userTurns: true, create: true, media: true, interactions: true, fork: true, dataDir: process.env.ANTIGRAVITY_APP_DATA_DIR };
      } else if (message.op === 'create') value = await createConversation(message);
      else if (message.op === 'fork') value = await forkConversation(message);
      else if (message.op === 'message') value = await sendMessage(message);
      else if (message.op === 'stop') value = await cancelCascade(message);
      else if (message.op === 'respond') value = await respondInteraction(message);
      else if (message.op === 'queue') value = await queuedMessages(message);
      else if (message.op === 'dequeue') value = await deleteQueuedMessage(message);
      else if (message.op === 'activity') value = await stepActivity(message);
      else if (message.op === 'models') value = await modelOptions(process.env, fetch, message);
      else throw new Error('不支持的会话操作');
      socket.end(JSON.stringify({ ok: true, value }));
    } catch (error) {
      socket.end(JSON.stringify({ error: errorMessage(error).slice(0, 250) }));
    }
  };
  socket.on('data', receive);
});
server.maxConnections = 16;
if (process.platform === 'win32') {
  // Named pipes live outside the file system; the Client finds this one through `<pid>.pipe`.
  const pipe = pipeName();
  server.listen(pipe, () => {
    publishPipe(pipe).catch(error => { console.error('无法发布续聊扩展管道：' + errorMessage(error)); process.exit(1); });
  });
} else server.listen(join(ipcDir, process.pid + '.sock'));
process.once('SIGTERM', () => server.close());
