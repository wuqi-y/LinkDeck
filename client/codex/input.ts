import type { StoredAttachment } from '../files/upload.ts';

export type CodexInputItem =
  | { type: 'text'; text: string; text_elements: [] }
  | { type: 'localImage'; path: string };

/** Mirrors the desktop composer: the text item comes first, then each image as a
 * local image input; other files are listed by absolute path ahead of the request. */
export function codexInput(text: string, attachments: StoredAttachment[] = []): CodexInputItem[] {
  const files = attachments.filter(a => !a.image), images = attachments.filter(a => a.image);
  const body = files.length
    ? `# Files mentioned by the user:\n\n${files.map(file => `## ${file.name}: ${file.path}`).join('\n\n')}\n\n## My request:\n${text}`
    : text;
  return [
    ...(body ? [{ type: 'text' as const, text: body, text_elements: [] as [] }] : []),
    ...images.map(image => ({ type: 'localImage' as const, path: image.path })),
  ];
}
