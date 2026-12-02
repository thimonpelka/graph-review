import { useKeymap, useKeymapVersion } from '../keymap/KeymapProvider.js';
import { KeyLabel } from './KeyLabel.js';

const CONTEXT_LABELS = {
  overview: 'overview',
  diff: 'diff',
  picker: 'commits',
  help: 'help',
  finish: 'finish review',
  editor: 'comment',
} as const;

/** Always-visible, context-sensitive key hints (lazygit/htop style). */
export function HintBar() {
  const { registry, context } = useKeymap();
  useKeymapVersion();
  return (
    <footer className="hint-bar" aria-label="Keyboard shortcuts">
      <span className="hint-bar__context">{CONTEXT_LABELS[context]}</span>
      {registry.hints(context).map(({ action, available }) => (
        <span
          key={action.id}
          className={`hint${available ? '' : ' is-unavailable'}`}
          title={
            action.plannedFor
              ? `${action.description} (planned for ${action.plannedFor})`
              : action.description
          }
        >
          <KeyLabel value={action.keys[0] ?? ''} />
          {action.label}
        </span>
      ))}
    </footer>
  );
}
