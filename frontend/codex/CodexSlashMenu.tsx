import { Icon } from '../components/Icon.tsx';

export type CodexSlashCommandId = 'plan' | 'compact' | 'fork' | 'new' | 'mcp' | 'status' | 'archive';

export interface CodexSlashCommand {
  id: CodexSlashCommandId;
  name: string;
  label: string;
  description: string;
  badge?: string;
  icon: 'sparkle' | 'compact' | 'branch' | 'compose' | 'sliders' | 'panel' | 'trash';
}

export function CodexSlashMenu({
  commands,
  selectedIndex,
  onSelect,
}: {
  commands: CodexSlashCommand[];
  selectedIndex: number;
  onSelect(command: CodexSlashCommand): void;
}) {
  if (!commands.length) return null;
  return (
    <div className="cx-slash-menu" role="listbox" aria-label="快捷命令">
      {commands.map((cmd, idx) => (
        <button
          key={cmd.id}
          type="button"
          role="option"
          aria-selected={idx === selectedIndex}
          className={`cx-slash-item${idx === selectedIndex ? ' active' : ''}`}
          onMouseDown={e => {
            e.preventDefault();
            onSelect(cmd);
          }}
        >
          <Icon name={cmd.icon} size={15} className="cx-slash-icon" />
          <span className="cx-slash-name">{cmd.label}</span>
          <span className="cx-slash-desc">{cmd.description}</span>
          {cmd.badge && <span className="cx-slash-badge">{cmd.badge}</span>}
        </button>
      ))}
    </div>
  );
}
