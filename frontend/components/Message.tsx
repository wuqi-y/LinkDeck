import MarkdownIt from 'markdown-it';
import { Icon } from './Icon.tsx';
import { useClipboard } from '../ui/clipboard.ts';
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });
const fence = markdown.renderer.rules.fence!;
markdown.renderer.rules.fence = (tokens, index, options, env, renderer) => {
  const language = markdown.utils.escapeHtml(tokens[index].info.trim().split(/\s+/)[0] || '代码');
  return `<div class="code-block"><div class="code-heading"><span>${language}</span><button type="button" data-copy-code>复制代码</button></div>${fence(tokens, index, options, env, renderer)}</div>`;
};

/** Public text only. Raw HTML and unsafe URL protocols remain disabled. */
export function Message({ role, text }: { role: string; text: string }) {
  const { copy, copied, error } = useClipboard();
  const user = role === '你' || role === 'user';
  const tool = ['命令', '文件修改', '计划', '工具'].includes(role);
  if (tool) return <details className="message tool-message"><summary><Icon name={role === '文件修改' ? 'file' : 'command'} size={18} /><span>{role}</span><Icon name="chevron" size={14} /></summary><pre>{text}</pre></details>;
  return <article className={`message ${user ? 'user-message' : 'assistant-message'}`}>
    <strong className="sr-only">{user ? '你' : role}</strong>
    {user ? <p>{text}</p> : <div className="markdown-message" onClick={event => {
      const button = (event.target as HTMLElement).closest('[data-copy-code]');
      const code = button?.closest('.code-block')?.querySelector('pre code');
      if (code) void copy(code.textContent || '', '代码已复制');
    }} dangerouslySetInnerHTML={{ __html: markdown.render(text) }} />}
    <div className="message-actions"><button className="icon-button" type="button" aria-label="复制消息" title="复制消息" onClick={() => void copy(text)}><Icon name={copied ? 'check' : 'copy'} size={17} /></button><span role="status">{copied}</span></div>
    {error && <p className="error" role="alert">{error}</p>}
  </article>;
}
