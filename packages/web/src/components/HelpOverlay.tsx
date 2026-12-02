import type { ActionDefinition, KeyContext } from '../keymap/registry.js';
import { useAction, useKeymap } from '../keymap/KeymapProvider.js';
import { KeyLabel } from './KeyLabel.js';

const SECTIONS: { title: string; matches(action: ActionDefinition): boolean }[] = [
  { title: 'Everywhere', matches: (a) => !a.contexts },
  { title: 'Overview (graph / files)', matches: (a) => contextOf(a) === 'overview' },
  { title: 'Commit picker', matches: (a) => contextOf(a) === 'picker' },
  { title: 'Comment editor', matches: (a) => contextOf(a) === 'editor' },
  { title: 'Finish review', matches: (a) => contextOf(a) === 'finish' },
];

function contextOf(action: ActionDefinition): KeyContext | undefined {
  return action.contexts?.[0];
}

export function HelpOverlay({ onClose }: { onClose(): void }) {
  const { registry } = useKeymap();
  useAction('help.close', onClose);
  return (
    <div className="help-backdrop" onMouseDown={onClose}>
      <div
        className="help"
        role="dialog"
        aria-label="Keyboard shortcuts"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2>Keyboard shortcuts</h2>
        <div className="help__sections">
          {SECTIONS.map((section) => (
            <section key={section.title}>
              <h3>{section.title}</h3>
              <dl>
                {registry.actions.filter(section.matches).map((action) => (
                  <div key={action.id} className={action.plannedFor ? 'is-unavailable' : ''}>
                    <dt>
                      {action.keys.map((key) => (
                        <KeyLabel key={key} value={key} />
                      ))}
                    </dt>
                    <dd>
                      {action.description}
                      {action.plannedFor && <span className="chip">{action.plannedFor}</span>}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
