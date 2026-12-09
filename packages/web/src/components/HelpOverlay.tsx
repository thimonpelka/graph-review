import { keysIn, type ActionDefinition, type KeyContext } from '../keymap/registry.js';
import { useAction, useKeymap } from '../keymap/KeymapProvider.js';
import { KeyList } from './KeyLabel.js';

interface Section {
  title: string;
  /** Context whose keys are shown; undefined = the default keys of global actions. */
  context?: KeyContext;
  matches(action: ActionDefinition): boolean;
}

const isImpact = (action: ActionDefinition) => action.id.startsWith('impact.');

const SECTIONS: Section[] = [
  { title: 'Everywhere', matches: (a) => !a.contexts && !isImpact(a) },
  {
    title: 'Overview (graph / files)',
    context: 'overview',
    // Overview actions, plus global actions with extra keys there (↓ / ↑ next / previous file)
    matches: (a) =>
      !isImpact(a) && (contextOf(a) === 'overview' || (a.contextKeys?.overview?.length ?? 0) > 0),
  },
  {
    title: 'Impact view (i)',
    context: 'overview',
    matches: isImpact,
  },
  { title: 'Commit picker', context: 'picker', matches: (a) => contextOf(a) === 'picker' },
  { title: 'Comment editor', context: 'editor', matches: (a) => contextOf(a) === 'editor' },
  { title: 'Finish review', context: 'finish', matches: (a) => contextOf(a) === 'finish' },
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
                      <KeyList
                        keys={section.context ? keysIn(action, section.context) : action.keys}
                      />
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
