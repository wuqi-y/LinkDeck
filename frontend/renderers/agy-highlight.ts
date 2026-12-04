const ESCAPE_RE = /[&<>"']/g;
const ESCAPE_MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(text: string) {
  return String(text).replace(ESCAPE_RE, ch => ESCAPE_MAP[ch]);
}

const LANG_ALIASES: Record<string, string> = {
  javascript: 'js', mjs: 'js', cjs: 'js', jsx: 'js',
  typescript: 'ts', tsx: 'ts',
  shell: 'sh', bash: 'sh', zsh: 'sh', console: 'sh',
  yml: 'yaml', python: 'py', postgresql: 'sql', mysql: 'sql', sqlite: 'sql',
  xml: 'html', svg: 'html', scss: 'css', less: 'css',
  rs: 'rust', golang: 'go', plaintext: 'text', txt: 'text',
};

export function normalizeLang(raw: string) {
  if (!raw || typeof raw !== 'string') return '';
  const token = raw.trim().split(/\s+/)[0].toLowerCase().replace(/[^a-z0-9_+-]/g, '');
  return LANG_ALIASES[token] || token;
}

const KEYWORDS: Record<string, Set<string>> = {
  sql: new Set([
    'SELECT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'IN', 'IS', 'NULL', 'LIKE', 'ILIKE',
    'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'FULL', 'CROSS', 'ON', 'AS', 'ORDER', 'BY',
    'GROUP', 'HAVING', 'LIMIT', 'OFFSET', 'UNION', 'ALL', 'DISTINCT', 'INSERT', 'INTO',
    'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'ALTER', 'DROP', 'TABLE', 'INDEX',
    'VIEW', 'TRIGGER', 'PRIMARY', 'KEY', 'FOREIGN', 'REFERENCES', 'UNIQUE', 'DEFAULT',
    'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'EXISTS', 'BETWEEN', 'ASC', 'DESC', 'WITH',
    'RETURNING', 'EXPLAIN', 'ANALYZE', 'ALGORITHM', 'LOCK', 'INPLACE', 'NONE', 'TRUE', 'FALSE',
  ]),
  js: new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
    'default', 'delete', 'do', 'else', 'export', 'extends', 'false', 'finally', 'for',
    'from', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'of',
    'return', 'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof',
    'undefined', 'var', 'void', 'while', 'with', 'yield',
  ]),
  ts: new Set([
    'abstract', 'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const',
    'continue', 'declare', 'default', 'delete', 'do', 'else', 'enum', 'export', 'extends',
    'false', 'finally', 'for', 'from', 'function', 'if', 'implements', 'import', 'in',
    'instanceof', 'interface', 'keyof', 'let', 'namespace', 'new', 'null', 'of', 'private',
    'protected', 'public', 'readonly', 'return', 'satisfies', 'static', 'super', 'switch',
    'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void', 'while',
  ]),
  py: new Set([
    'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class',
    'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global',
    'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise',
    'return', 'try', 'while', 'with', 'yield',
  ]),
  sh: new Set([
    'if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case',
    'esac', 'in', 'function', 'return', 'exit', 'export', 'local', 'readonly', 'unset',
    'set', 'shift', 'true', 'false',
  ]),
  go: new Set([
    'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough',
    'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'map', 'package', 'range',
    'return', 'select', 'struct', 'switch', 'type', 'var', 'true', 'false', 'nil',
  ]),
  rust: new Set([
    'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum',
    'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod',
    'move', 'mut', 'pub', 'ref', 'return', 'self', 'Self', 'static', 'struct', 'super',
    'trait', 'true', 'type', 'unsafe', 'use', 'where', 'while',
  ]),
  prisma: new Set([
    'datasource', 'generator', 'model', 'enum', 'type', 'view', 'true', 'false', 'null',
  ]),
  css: new Set(['@media', '@import', '@keyframes', '@layer', '@supports', 'important']),
  json: new Set(['true', 'false', 'null']),
  yaml: new Set(['true', 'false', 'null', 'yes', 'no']),
};

const COMMON_KEYWORDS = new Set([
  'if', 'else', 'for', 'while', 'return', 'function', 'const', 'let', 'var', 'class',
  'import', 'export', 'from', 'true', 'false', 'null', 'undefined', 'async', 'await',
]);

function buildPattern(lang: string) {
  const parts = [];
  if (lang === 'sql') {
    parts.push('--[^\\n]*', '/\\*[\\s\\S]*?\\*/');
  } else if (lang === 'py' || lang === 'sh' || lang === 'yaml') {
    parts.push('#[^\\n]*');
  } else if (lang === 'html') {
    parts.push('<!--[\\s\\S]*?-->');
  } else if (lang === 'css') {
    parts.push('/\\*[\\s\\S]*?\\*/');
  } else if (lang !== 'json') {
    parts.push('//[^\\n]*', '/\\*[\\s\\S]*?\\*/');
    if (lang === 'prisma') parts.push('#[^\\n]*');
  }

  // Strings (double, single, backtick)
  if (lang === 'js' || lang === 'ts' || lang === 'sh' || lang === 'go') {
    parts.push('`(?:\\\\[\\s\\S]|[^`])*`');
  }
  parts.push('"(?:\\\\[\\s\\S]|[^"\\n])*"', "'(?:\\\\[\\s\\S]|[^'\\n])*'");

  if (lang === 'html') {
    parts.push('</?[a-zA-Z][a-zA-Z0-9:-]*', '/?>');
  }
  if (lang === 'json' || lang === 'yaml') {
    parts.push('"(?:\\\\[\\s\\S]|[^"\\n])*"(?=\\s*:)');
  }

  parts.push(
    '\\b0x[0-9a-fA-F]+\\b|\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b',
    '@[a-zA-Z_][a-zA-Z0-9_-]*',
    '\\$[a-zA-Z_][a-zA-Z0-9_]*',
    '[a-zA-Z_][a-zA-Z0-9_]*(?=\\s*\\()',
    '[a-zA-Z_][a-zA-Z0-9_-]*',
    '===|!==|==|!=|<=|>=|=>|->|\\|\\||&&|[+\\-*/%=<>!&|^~?:]+'
  );
  return new RegExp(parts.join('|'), 'g');
}

function classify(token: string, lang: string, nextChar: string) {
  const ch = token[0];
  if (token.startsWith('//') || token.startsWith('/*') || token.startsWith('--') || token.startsWith('<!--') || (ch === '#' && ['py', 'sh', 'yaml', 'prisma'].includes(lang))) {
    return 'tok-comment';
  }
  if ((ch === '"' || ch === "'" || ch === '`')) {
    if ((lang === 'json' || lang === 'yaml') && nextChar === ':') return 'tok-prop';
    return 'tok-string';
  }
  if (token.startsWith('</') || token.startsWith('<') && /^<[a-zA-Z]/.test(token) || token === '>' || token === '/>') {
    return 'tok-keyword';
  }
  if (/^\d|^0x/.test(token)) return 'tok-number';
  if (ch === '@' || ch === '$') return 'tok-prop';
  if (/^[+*/%=<>!&|^~?:.-]+$/.test(token)) return 'tok-op';

  const kw = KEYWORDS[lang] || COMMON_KEYWORDS;
  if (lang === 'sql' ? kw.has(token.toUpperCase()) : kw.has(token)) return 'tok-keyword';
  if (nextChar === '(') return 'tok-fn';
  if (/^[A-Z][A-Za-z0-9_]*$/.test(token) && lang !== 'sql') return 'tok-type';
  if ((lang === 'yaml' || lang === 'css') && nextChar === ':') return 'tok-prop';
  return '';
}

export function highlightCode(code: string, rawLang = '') {
  const source = String(code ?? '');
  const lang = normalizeLang(rawLang);
  if (!source || source.length > 40_000 || lang === 'text' || lang === 'diff') {
    return escapeHtml(source);
  }
  const pattern = buildPattern(lang);
  let out = '';
  let last = 0;
  for (const match of source.matchAll(pattern)) {
    const index = match.index;
    if (index > last) out += escapeHtml(source.slice(last, index));
    const token = match[0];
    let lookahead = source[index + token.length] || '';
    if (lookahead === ' ' || lookahead === '\t') {
      const rest = source.slice(index + token.length).match(/^[ \t]*(.)/);
      lookahead = rest ? rest[1] : '';
    }
    const cls = classify(token, lang, lookahead);
    const safe = escapeHtml(token);
    out += cls ? `<span class="${cls}">${safe}</span>` : safe;
    last = index + token.length;
  }
  if (last < source.length) out += escapeHtml(source.slice(last));
  return out;
}
