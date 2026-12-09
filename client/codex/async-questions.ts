import { randomUUID } from 'node:crypto';
import { object } from '../../shared/agents.ts';
import { requireString } from '../../shared/protocol.ts';
import type { CodexRequest } from '../../shared/codex.ts';

const REPLY_START = '<send_user_message_question_reply>';
const REPLY_END = '</send_user_message_question_reply>';
interface QuestionReply { questionItemId: string; question: string; answer: string }

export function parseAsyncQuestionReply(text: string): QuestionReply[] | null {
  const body = text.trim();
  if (!body.startsWith(REPLY_START) || !body.endsWith(REPLY_END)) return null;
  let parsed: unknown;
  // Ordinary user text may resemble a reply; only a complete, valid envelope
  // resolves questions or changes their transcript presentation.
  try { parsed = JSON.parse(body.slice(REPLY_START.length, -REPLY_END.length)); } catch { return null; }
  const replies = Array.isArray(parsed) ? parsed : [parsed];
  if (!replies.length || replies.length > 20 || !replies.every(reply => reply && typeof reply === 'object'
    && typeof reply.questionItemId === 'string' && typeof reply.question === 'string' && typeof reply.answer === 'string')) return null;
  return replies;
}

/** Async input is agentMessage.questions, not an outstanding JSON-RPC request.
 * Keep its desktop question IDs so replies also dismiss the native App panel. */
export class CodexAsyncQuestions {
  historyLoaded = false;
  private groups = new Map<string, CodexRequest>();
  private resolved = new Set<string>();

  constructor(readonly turnId: string) {}

  observe(value: unknown) {
    const item = object(value);
    if (item.type === 'userMessage' || (item.type === 'steeringUserMessage' && (item.status === 'accepted' || item.steerAcknowledged === true))) {
      const content = item.type === 'userMessage' ? item.content : item.input;
      if (!Array.isArray(content)) return;
      const text = content.map(object).filter(part => part.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n').trim();
      for (const reply of parseAsyncQuestionReply(text) ?? []) this.resolved.add(reply.questionItemId);
      return;
    }
    if (item.type !== 'agentMessage' || item.phase === 'analysis' || item.questions == null) return;
    if (!Array.isArray(item.questions) || item.questions.length > 20) throw new Error('异步问题数量无效');
    if (!item.questions.length) return;
    const itemId = requireString(item.id, '问题条目 ID', 200);
    const questions = item.questions.map((value, index) => {
      const question = object(value);
      if (question.options != null && !Array.isArray(question.options)) throw new Error('异步问题选项无效');
      return {
        id: JSON.stringify(['request_user_input_async', itemId, index]),
        question: requireString(question.title, '问题', 8000),
        options: ((question.options ?? []) as unknown[]).map(label => ({ label: requireString(label, '选项', 2000), description: '' })),
        secret: false,
      };
    });
    const view: CodexRequest = { id: this.groups.get(itemId)?.id ?? randomUUID(), kind: 'input', title: 'Codex 需要你的回答', details: '', decisions: [], questions };
    const others = [...this.groups].filter(([key]) => key !== itemId).map(([, value]) => value);
    if (others.length >= 32 || Buffer.byteLength(JSON.stringify([...others, view])) > 128 * 1024) throw new Error('异步问题内容过多，请在本机处理');
    this.groups.set(itemId, view);
  }

  get requests(): CodexRequest[] {
    return [...this.groups.values()].flatMap(view => {
      const questions = view.questions.filter(question => !this.resolved.has(question.id));
      return questions.length ? [{ ...view, questions }] : [];
    });
  }

  resolve(view: CodexRequest) {
    for (const question of view.questions) this.resolved.add(question.id);
  }
}

export function asyncQuestionReply(view: CodexRequest, answers: Record<string, { answers: string[] }>) {
  const replies = view.questions.map(question => ({ questionItemId: question.id, question: question.question, answer: answers[question.id].answers[0] }));
  return `${REPLY_START}\n${JSON.stringify(replies)}\n${REPLY_END}`;
}
