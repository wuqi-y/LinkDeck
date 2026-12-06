import { escapeHtml } from '../renderers/agy-highlight.ts';
import { fileReferenceParts } from '../renderers/file-links.ts';

/**
 * Codex App file citations: a local markdown link renders as a file-type icon
 * plus "name (line N)" and opens the file instead of navigating.
 */

export type FileKind = 'react' | 'typescript' | 'javascript' | 'json' | 'python' | 'rust' | 'java' | 'php' | 'c-plus'
  | 'html' | 'notebook' | 'code' | 'document' | 'image' | 'spreadsheet' | 'presentation' | 'file';

const byName: Record<string, FileKind> = {
  '.env': 'code', '.env.example': 'code', '.env.local': 'code', '.gitignore': 'code', '.npmrc': 'code', '.prettierignore': 'code',
  '.prettierrc': 'json', 'cargo.lock': 'rust', 'cargo.toml': 'rust', changelog: 'document', dockerfile: 'code', license: 'document',
  'license.md': 'document', makefile: 'code', 'package-lock.json': 'json', 'package.json': 'json', readme: 'document',
  'readme.md': 'document', 'requirements.txt': 'python', 'tsconfig.json': 'json', 'yarn.lock': 'json',
};
const byExtension: Record<string, FileKind> = {};
const register = (kind: FileKind, extensions: string) => { for (const ext of extensions.split(' ')) byExtension[ext] = kind; };
register('react', 'jsx tsx vue');
register('typescript', 'ts mts cts');
register('javascript', 'js mjs cjs');
register('json', 'json json5 jsonl har lock webmanifest');
register('python', 'py pyi');
register('rust', 'rs');
register('java', 'java');
register('php', 'php phtml');
register('c-plus', 'c cc cpp cxx h hh hpp hxx m');
register('html', 'htm html xhtml');
register('notebook', 'ipynb');
register('code', 'bash cfg conf css go ini less ps1 rb sass scss sh sql toml xml yaml yml zsh');
register('document', 'adoc asciidoc doc docx log markdown md mdx odt pages pdf rst rtf tex txt');
register('image', 'avif bmp gif heic heif ico jpeg jpg png psd svg tif tiff webp');
register('spreadsheet', 'csv numbers ods parquet tsv xls xlsx');
register('presentation', 'key odp ppt pptx');

const codeLike = new Set<FileKind>(['c-plus', 'code', 'html', 'java', 'javascript', 'json', 'notebook', 'php', 'python', 'react', 'rust', 'typescript']);

export function fileKind(path: string): FileKind {
  const name = (path.split(/[\\/]/).pop() || '').toLowerCase();
  if (byName[name]) return byName[name];
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? 'file' : byExtension[name.slice(dot + 1)] || 'file';
}

/** "Routes.tsx (line 22)": the line shows for code, or for any line past the first. */
export function citationLabel(reference: string) {
  const { path, line, endLine } = fileReferenceParts(reference);
  const name = path.split(/[\\/]/).filter(Boolean).pop() || path;
  const kind = fileKind(path);
  const range = line === undefined ? null
    : endLine !== undefined && endLine !== line ? `lines ${line}-${endLine}`
      : codeLike.has(kind) || line !== 1 ? `line ${line}` : null;
  return { name, kind, path, ...(range && { range }), label: range ? `${name} (${range})` : name };
}

const outline = 'M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8Zm0 0v5h5';
const code = `<path d="${outline}"/><path d="m10 12.5-2 2 2 2m4-4 2 2-2 2"/>`;

const glyphs: Partial<Record<FileKind, string>> = {
  react: '<circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><ellipse cx="12" cy="12" rx="9" ry="3.6"/>'
    + '<ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(120 12 12)"/>',
  html: code,
  code,
  document: `<path d="${outline}"/><path d="M8.5 13h7m-7 3.5h4.5"/>`,
  image: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="m4 17 5-4.5 3.5 3 2.5-2 5 4"/>',
  spreadsheet: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17m-17 5h17M9.5 4.5v15"/>',
  presentation: '<rect x="3.5" y="4.5" width="17" height="11" rx="2"/><path d="M12 15.5V20m-3.5 0h7"/>',
  file: `<path d="${outline}"/>`,
};
// Language badges draw their letters with CSS so copying the message never picks them up.
const badges: Partial<Record<FileKind, string>> = {
  typescript: 'TS', javascript: 'JS', python: 'PY', rust: 'RS', java: 'J', php: 'PHP', 'c-plus': 'C', json: '{}', notebook: 'NB',
};

export function citationIcon(kind: FileKind) {
  const badge = badges[kind];
  if (badge) return `<span class="cx-cite-icon cx-cite-badge" aria-hidden="true" data-kind="${kind}" data-label="${badge}"></span>`;
  return `<svg class="cx-cite-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" `
    + `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" data-kind="${kind}">${glyphs[kind] || glyphs.file}</svg>`;
}

/** Opening tag and body of a citation button; the caller closes it with `</button>`. */
export function citationOpen(reference: string) {
  const { name, kind, range, path } = citationLabel(reference);
  return `<button type="button" class="cx-cite" data-path="${escapeHtml(reference)}" title="${escapeHtml(path)}">`
    + citationIcon(kind)
    + `<span class="cx-cite-text">${escapeHtml(name)}${range ? `<span class="cx-cite-line"> (${escapeHtml(range)})</span>` : ''}</span>`;
}
