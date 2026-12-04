interface PendingMessage { id?: string; stepPayload?: string; payload?: { stepPayload?: string }; deliveryStrategy?: string | number }
interface QueueUpdate { update?: { pendingAgentMessagesUpdate?: { pendingAgentMessages?: PendingMessage[] } } }
// StreamAgentStateUpdates returns the desktop queue as pending agent messages,
// each carrying the queued user turn as base64 protobuf bytes.
const deliveryName: Record<string | number, string> = {
  1: 'now', 2: 'queue',
  MESSAGE_DELIVERY_STRATEGY_NEXT_INVOCATION: 'now', MESSAGE_DELIVERY_STRATEGY_WHEN_IDLE: 'queue',
};
// protojson flattens the payload oneof onto the message; protobuf-es nests it.
const stepPayload = (message: PendingMessage) => message?.stepPayload ?? message?.payload?.stepPayload;

function readVarint(bytes: Buffer, index: number): [number, number] {
  let value = 0, shift = 0;
  for (; index < bytes.length && shift <= 21; shift += 7) {
    const byte = bytes[index++];
    value += (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [value >>> 0, index];
  }
  throw new Error('排队消息格式异常');
}

function fieldsOf(bytes: Buffer, field: number) {
  const found = [];
  for (let index = 0; index < bytes.length;) {
    let key;
    [key, index] = readVarint(bytes, index);
    const wire = key & 7;
    if (wire === 0) [, index] = readVarint(bytes, index);
    else if (wire === 1) index += 8;
    else if (wire === 5) index += 4;
    else if (wire === 2) {
      let length;
      [length, index] = readVarint(bytes, index);
      if (length < 0 || index + length > bytes.length) throw new Error('排队消息格式异常');
      if ((key >>> 3) === field) found.push(bytes.subarray(index, index + length));
      index += length;
    } else throw new Error('排队消息格式异常');
  }
  return found;
}

// The payload is a Step; userInput is field 19, its text items are field 3, and
// each item's text chunk is field 1.
export function queuedText(payload: string) {
  const bytes = Buffer.from(payload, 'base64');
  const input = fieldsOf(bytes, 19)[0];
  if (!input) return '';
  return fieldsOf(input, 3)
    .flatMap(item => fieldsOf(item, 1))
    .map(chunk => chunk.toString('utf8'))
    .join('')
    .trim();
}

export function queuedFromUpdate(body: QueueUpdate) {
  const pending = body?.update?.pendingAgentMessagesUpdate?.pendingAgentMessages;
  if (!Array.isArray(pending)) return [];
  return pending.filter(message => stepPayload(message))
    .slice(0, 20)
    .map(message => ({
      id: String(message.id || ''),
      text: queuedText(stepPayload(message)!).slice(0, 4000),
      delivery: deliveryName[message.deliveryStrategy || ''] || 'queue',
    }))
    .filter(message => message.id && message.text);
}

// The stream's first frame is the full snapshot; only its queue is needed.
export function queuedFromFrame(raw: Buffer) {
  if (raw.length < 5 || raw[0] & 2) return [];
  const length = raw.readUInt32BE(1);
  if (raw.length < 5 + length) throw new Error('排队消息帧不完整');
  return queuedFromUpdate(JSON.parse(raw.subarray(5, 5 + length).toString('utf8')));
}
