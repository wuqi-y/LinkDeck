import { useRef } from 'react';
import { Icon } from '../components/Icon.tsx';
import { usePresence } from '../ui/presence.ts';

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
  open = true,
  commands,
  selectedIndex,
  onSelect,
}: {
  open?: boolean;
  commands: CodexSlashCommand[];
  selectedIndex: number;
  onSelect(command: CodexSlashCommand): void;
}) {
  const isOpen = open && commands.length > 0;
  const presence = usePresence(isOpen, 140);
  const lastCommands = useRef<CodexSlashCommand[]>(commands);
  if (commands.length) lastCommands.current = commands;
  const visible = isOpen ? commands : lastCommands.current;

  if (!presence.mounted || !visible.length) return null;
  return (
    <div
      className="cx-slash-menu"
      data-state={presence.state}
      inert={!isOpen}
      role={isOpen ? 'listbox' : undefined}
      aria-label="快捷命令"
    >
      {visible.map((cmd, idx) => (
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
