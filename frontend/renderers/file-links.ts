// Shared by the AGY and Codex transcripts: local references are opened by the
// selected host's file viewer, never by browser navigation.

const LINE_SUFFIX = /(?:#L?(\d+)(?:-L?(\d+))?|:(\d+)(?::\d+)?(?:-(\d+))?)$/;

export function isLocalFile(value: string) {
  if (/^file:\/\//i.test(value)) return true;
  value = value.replace(/(?:#L?\d+(?:-L?\d+)?|:\d+(?::\d+)?(?:-\d+)?)$/, '');
  if (value.startsWith('//') || /[\r\n]/.test(value)) return false;
  // A drive letter resembles a URL scheme. Markdown encodes backslashes as %5C.
  if (/^[a-z]:(?:[\\/]|%5c)/i.test(value)) return true;
  if (/^[a-z][a-z\d+.-]*:/i.test(value)) return false;
  return /^(?:\.{1,2}\/|~\/|\/)/.test(value)
    || /^[^\s<>]+\/[^\s<>]+$/.test(value)
    || /^(?:[\w@-][\w .@-]*\.[a-z][\w-]*|\.[\w.-]+|Dockerfile|Makefile|LICENSE)(?:#L?\d+(?:-L?\d+)?|:\d+(?::\d+)?)?$/i.test(value);
}

/** Markdown encodes spaces in ordinary paths; file URIs keep their encoding for the host to decode. */
export function decodeFileHref(href: string) {
  if (/^file:/i.test(href)) return href;
  try { return decodeURIComponent(href); } catch { return href; }
}

/** Splits `path#L22-L30` / `path:22` into the bare path and its line range. */
export function fileReferenceParts(reference: string) {
  const match = reference.match(LINE_SUFFIX);
  let path = match ? reference.slice(0, match.index) : reference;
  if (/^file:\/\//i.test(path)) {
    try { path = decodeURIComponent(new URL(path).pathname); } catch { /* The host reports malformed URIs. */ }
  }
  const line = match ? Number(match[1] || match[3]) : undefined;
  const end = match ? Number(match[2] || match[4] || line) : undefined;
  return { path, ...(line && { line, endLine: end && end > line ? end : line }) };
}
