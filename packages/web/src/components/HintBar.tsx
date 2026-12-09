import { useKeymap, useKeymapVersion } from '../keymap/KeymapProvider.js';
import { KeyList } from './KeyLabel.js';

const CONTEXT_LABELS = {
  overview: 'overview',
  diff: 'diff',
  picker: 'commits',
  help: 'help',
  finish: 'finish review',
  editor: 'comment',
} as const;

/**
 * Always-visible, context-sensitive key hints (lazygit/htop style). `mode` names a view that
 * changes the keys, e.g. the impact view.
 */
export function HintBar({ mode = null }: { mode?: string | null }) {
  const { registry, context } = useKeymap();
  useKeymapVersion();
  return (
    <footer className="hint-bar" aria-label="Keyboard shortcuts">
      <span className="hint-bar__context">
        {CONTEXT_LABELS[context]}
        {mode && (context === 'overview' || context === 'diff') ? ` · ${mode}` : ''}
      </span>
      {registry.hints(context).map((hint) => (
        <span
          key={hint.id}
          className={`hint${hint.available ? '' : ' is-unavailable'}`}
          title={
            hint.plannedFor
              ? `${hint.description} (planned for ${hint.plannedFor})`
              : hint.description
          }
        >
          {hint.keys.every((keys) => keys.length === 1) ? (
            // `J/K hunk`: one key per merged action
            <span className="hint__keys">
              <KeyList keys={hint.keys.map((keys) => keys[0] ?? '')} />
            </span>
          ) : (
            // `←/h callers`, `↓/j ↑/k select`
            hint.keys.map((keys, i) => (
              <span key={i} className="hint__keys">
                <KeyList keys={keys} />
              </span>
            ))
          )}
          {hint.label}
        </span>
      ))}
    </footer>
  );
}
