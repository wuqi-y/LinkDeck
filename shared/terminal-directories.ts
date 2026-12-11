export function directoryPath(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 4096 || Array.from(value).some(c => c.charCodeAt(0) < 32)
    || !/^(?:\/|[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(value)) throw new Error('请输入设备上的完整目录路径');
  return value;
}

export function directoryKey(path: string, windows: boolean) {
  const key = windows ? path.replace(/\//g, '\\').replace(/^\\\\\?\\([a-z]:\\)/i, '$1').toLowerCase() : path;
  return windows ? key.replace(/\\+$/, '') : key.replace(/\/+$/, '');
}

export interface DirectoryListing { paths: string[]; cwd?: string; parent?: string; warning?: string }

export function directoryListing(input: unknown): DirectoryListing {
  const value = input as DirectoryListing;
  if (!Array.isArray(value?.paths) || value.paths.length > 512) throw new Error('终端目录列表无效');
  return { paths: value.paths.map(directoryPath), ...(value.cwd && { cwd: directoryPath(value.cwd) }),
    ...(value.parent && { parent: directoryPath(value.parent) }),
    ...(typeof value.warning === 'string' && { warning: value.warning.slice(0, 1000) }) };
}
