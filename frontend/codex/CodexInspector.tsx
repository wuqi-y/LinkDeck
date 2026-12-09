import { useRef, useState } from 'react';
import type { CodexFileChangeSummary, CodexGitSummary } from '../../shared/codex.ts';
import { Icon } from '../components/Icon.tsx';
import { usePresence } from '../ui/presence.ts';
import { useSwipeDismiss } from '../ui/gesture.ts';
import { useIsMobile } from '../ui/viewport.ts';
import { useMedia } from '../ui/preferences.ts';

export interface CodexInspectorData {
  git?: CodexGitSummary | null;
  gitBranch?: string | null;
  model?: string | null;
  sources: string[];
  turnChanges: CodexFileChangeSummary[];
}

function basenameOf(path: string) {
  return path.split('/').at(-1) || path;
}

export function CodexInspector({
  open,
  onClose,
  projectName,
  deviceName,
  attached,
  canReadFile,
  detail,
  data,
  onOpenFile,
}: {
  open: boolean;
  onClose: () => void;
  projectName: string;
  deviceName: string;
  attached: boolean;
  canReadFile: boolean;
  detail?: string;
  data: CodexInspectorData;
  onOpenFile: (path: string, view?: 'file' | 'diff' | 'preview') => void;
}) {
  const [showAllSources, setShowAllSources] = useState(false);
  const [manualPath, setManualPath] = useState('');
  const presence = usePresence(open, 200);
  const cardRef = useRef<HTMLDivElement>(null);
  const mobile = useIsMobile(760);
  const portraitSheet = useMedia('(max-width: 760px)');

  useSwipeDismiss({
    target: cardRef,
    enabled: open && mobile,
    direction: portraitSheet ? 'down' : 'right',
    onDismiss: onClose,
  });

  if (!presence.mounted) return null;

  const git = data.git;
  const branch = git?.branch || data.gitBranch || '';
  const totalAdd = git ? git.additions : data.turnChanges.reduce((sum, c) => sum + c.additions, 0);
  const totalDel = git ? git.deletions : data.turnChanges.reduce((sum, c) => sum + c.deletions, 0);
  const changedFiles = git
    ? git.files
    : data.turnChanges.map(c => ({ path: c.path, status: c.kind || 'M', additions: c.additions, deletions: c.deletions }));
  const visibleSources = showAllSources ? data.sources : data.sources.slice(0, 5);

  return (
    <>
      <div className="cx-inspector-backdrop" data-state={presence.state} aria-hidden="true" onPointerDown={onClose} />
      <aside id="codex-inspector" className="cx-inspector" data-state={presence.state} inert={!open} aria-label="更改与来源">
        <div ref={cardRef} className="cx-inspector-card">
          <span className="ld-sheet-handle" aria-hidden="true" />
        <header className="cx-inspector-head">
          <span>更改</span>
          <button type="button" className="icon-button" aria-label="关闭右侧面板" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </header>

        <div className="cx-inspector-branch-row">
          <div className="cx-inspector-branch">
            <Icon name="branch" size={14} />
            <span title={projectName}>{projectName}</span>
            {branch && <span className="cx-branch-sep">· {branch}</span>}
          </div>
          {(totalAdd > 0 || totalDel > 0 || changedFiles.length > 0) && (
            <span className="cx-diff-stats">
              <span className="cx-stat-add">+{totalAdd}</span>
              <span className="cx-stat-del">-{totalDel}</span>
            </span>
          )}
        </div>

        {changedFiles.length > 0 ? (
          <ul className="cx-inspector-list">
            {changedFiles.slice(0, 12).map(file => (
              <li key={file.path}>
                <button
                  type="button"
                  className="cx-inspector-file"
                  disabled={!canReadFile}
                  onClick={() => onOpenFile(file.path, 'diff')}
                  title={file.path}
                >
                  <Icon name="file" size={14} />
                  <span className="cx-inspector-file-name">{basenameOf(file.path)}</span>
                  <span className="cx-diff-stats">
                    <span className="cx-stat-add">+{file.additions}</span>
                    <span className="cx-stat-del">-{file.deletions}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="cx-inspector-empty">{attached ? '当前工作区暂无未提交更改' : '连接后显示工作区更改'}</p>
        )}

        <div className="cx-inspector-section">
          <div className="cx-inspector-subhead">
            <span>来源</span>
            {data.sources.length > 5 && (
              <button type="button" className="cx-text-btn" onClick={() => setShowAllSources(v => !v)}>
                {showAllSources ? '收起' : '查看全部'}
              </button>
            )}
          </div>
          {visibleSources.length > 0 ? (
            <ul className="cx-inspector-list">
              {visibleSources.map(filePath => (
                <li key={filePath}>
                  <button
                    type="button"
                    className="cx-inspector-file"
                    disabled={!canReadFile}
                    onClick={() => onOpenFile(filePath, 'file')}
                    title={filePath}
                  >
                    <Icon name="file" size={14} />
                    <span className="cx-inspector-file-name">{filePath}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="cx-inspector-empty">会话读取或修改的文件会出现在这里</p>
          )}

          {canReadFile && (
            <form
              className="cx-file-lookup"
              onSubmit={e => {
                e.preventDefault();
                if (manualPath.trim()) {
                  onOpenFile(manualPath.trim(), 'file');
                  setManualPath('');
                }
              }}
            >
              <input
                type="text"
                aria-label="查看共享项目文件"
                placeholder="输入路径预览源码/Diff，如 src/main.ts"
                value={manualPath}
                onChange={e => setManualPath(e.target.value)}
              />
              <button type="submit" disabled={!manualPath.trim()}>
                查看
              </button>
            </form>
          )}
        </div>

        <details className="cx-inspector-meta">
          <summary>连接信息</summary>
          <dl>
            <div>
              <dt>设备</dt>
              <dd>{deviceName || '离线'}</dd>
            </div>
            <div>
              <dt>状态</dt>
              <dd>{attached ? '已连接' : '未连接'}</dd>
            </div>
            {data.model && (
              <div>
                <dt>模型</dt>
                <dd>{data.model}</dd>
              </div>
            )}
          </dl>
          {detail && <p className="cx-inspector-detail">{detail}</p>}
        </details>
      </div>
    </aside>
    </>
  );
}
