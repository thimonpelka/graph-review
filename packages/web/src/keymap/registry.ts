/** Focus areas that determine which bindings are active and which hints are shown. */
export type KeyContext = 'overview' | 'diff' | 'picker' | 'help' | 'finish' | 'editor';

export interface ActionDefinition {
  id: string;
  /** Normalized keys (see {@link normalizeKey}); all of them are shown in hints and help. */
  keys: readonly string[];
  /**
   * Keys that replace `keys` in specific contexts (an empty list unbinds the action there), e.g.
   * next file is `j` everywhere and additionally `↓` in the overview. Keep the default keys in
   * the list: the same key should do the same thing in every pane.
   */
  contextKeys?: Partial<Record<KeyContext, readonly string[]>>;
  /** Hints of consecutive actions with the same group merge into one (`J/K hunk`). */
  hintGroup?: string;
  /** Short label for the hint bar. */
  label: string;
  description: string;
  /** Contexts where the binding is active; omitted means everywhere except overlays. */
  contexts?: readonly KeyContext[];
  /** Milestone that implements the action; until then it is listed but inert. */
  plannedFor?: string;
  /** Show in the bottom hint bar for matching contexts. */
  hint?: boolean;
  /**
   * A view whose keys these are (e.g. `impact`): bound only while the view is open, hinted only
   * then, and allowed to reuse a key of the same precedence outside the view (`Enter`): the
   * bound action wins (see {@link KeymapRegistry.resolve}).
   */
  mode?: string;
}

export type ActionHandler = () => void;

/** One entry of the hint bar: the keys of each merged action and a shared label. */
export interface Hint {
  id: string;
  /** Keys per action, in order (`[['J'], ['K']]` or `[['ArrowDown', 'j']]`). */
  keys: readonly (readonly string[])[];
  label: string;
  description: string;
  available: boolean;
  plannedFor?: string;
}

/** Keys that trigger `action` in `context`. */
export function keysIn(action: ActionDefinition, context: KeyContext): readonly string[] {
  return action.contextKeys?.[context] ?? action.keys;
}

/** Contexts that capture the keyboard; global bindings are suspended while they are active. */
const MODAL_CONTEXTS: ReadonlySet<KeyContext> = new Set(['picker', 'help', 'finish', 'editor']);

/** Input types that take typed text; keys typed into them never trigger actions. */
const TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  '',
  'text',
  'search',
  'email',
  'url',
  'tel',
  'number',
  'password',
]);

/**
 * Whether a key event target takes typed text (text fields, text areas, selects, editable
 * content). Checkboxes, radios and buttons keep focus after a click but take no text, so keys
 * still work there.
 */
export function isTextInput(target: unknown): boolean {
  if (typeof target !== 'object' || target === null) return false;
  const element = target as { tagName?: unknown; type?: unknown; isContentEditable?: unknown };
  if (typeof element.tagName !== 'string') return false;
  if (element.isContentEditable === true) return true;
  const tag = element.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  return TEXT_INPUT_TYPES.has(typeof element.type === 'string' ? element.type.toLowerCase() : '');
}

interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/**
 * `?`, `J`, `ArrowLeft`, `Ctrl+Enter`... Shift is folded into `key` for printable keys,
 * so it is only spelled out for named keys (`Shift+ArrowDown`).
 */
export function normalizeKey(event: KeyEventLike & { shiftKey: boolean }): string {
  const named = event.key.length > 1;
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey && named) parts.push('Shift');
  parts.push(event.key === ' ' ? 'Space' : event.key);
  return parts.join('+');
}

/** Central registry: one definition list, handlers attached by the components that own them. */
export class KeymapRegistry {
  private readonly handlers = new Map<string, Set<ActionHandler>>();
  private readonly listeners = new Set<() => void>();

  constructor(readonly actions: readonly ActionDefinition[]) {
    const ids = new Set<string>();
    for (const action of actions) {
      if (ids.has(action.id)) throw new Error(`duplicate action id ${action.id}`);
      ids.add(action.id);
    }
  }

  /** Attaches a handler; returns a function that detaches it. */
  bind(actionId: string, handler: ActionHandler): () => void {
    if (!this.actions.some((a) => a.id === actionId)) throw new Error(`unknown action ${actionId}`);
    let set = this.handlers.get(actionId);
    if (!set) this.handlers.set(actionId, (set = new Set()));
    set.add(handler);
    this.notify();
    return () => {
      set.delete(handler);
      this.notify();
    };
  }

  /** Re-render hook for hint UIs when handlers come and go. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  isAvailable(action: ActionDefinition): boolean {
    return !action.plannedFor && (this.handlers.get(action.id)?.size ?? 0) > 0;
  }

  isActive(action: ActionDefinition, context: KeyContext): boolean {
    if (action.contexts) return action.contexts.includes(context);
    return !MODAL_CONTEXTS.has(context);
  }

  /**
   * Context-specific bindings (own contexts or context keys) win over global ones. When several
   * actions share a key, one with a bound handler wins (e.g. `Enter` re-focuses the impact view
   * while it is open and opens the diff otherwise).
   */
  resolve(key: string, context: KeyContext): ActionDefinition | undefined {
    const candidates = this.actions.filter(
      (a) => keysIn(a, context).includes(key) && this.isActive(a, context),
    );
    const pick = (list: readonly ActionDefinition[]) =>
      list.find((a) => a.contexts ?? a.contextKeys?.[context]) ?? list[0];
    return pick(candidates.filter((a) => this.isAvailable(a))) ?? pick(candidates);
  }

  /** Runs the action bound to `key`; returns true if the key was consumed. */
  dispatch(key: string, context: KeyContext): boolean {
    const action = this.resolve(key, context);
    if (!action) return false;
    if (this.isAvailable(action)) {
      for (const handler of this.handlers.get(action.id) ?? []) handler();
    }
    return true;
  }

  hints(context: KeyContext): Hint[] {
    const hints: Hint[] = [];
    for (const action of this.actions) {
      const keys = keysIn(action, context);
      if (!action.hint || !this.isActive(action, context) || keys.length === 0) continue;
      const available = this.isAvailable(action);
      if (action.mode && !available) continue;
      const last = hints.at(-1);
      if (action.hintGroup && last?.label === action.hintGroup && last.id.startsWith('group:')) {
        last.keys = [...last.keys, keys];
        last.description += ` / ${action.description}`;
        last.available ||= available;
        continue;
      }
      hints.push({
        id: action.hintGroup ? `group:${action.id}` : action.id,
        keys: [keys],
        label: action.hintGroup ?? action.label,
        description: action.description,
        available,
        ...(action.plannedFor ? { plannedFor: action.plannedFor } : {}),
      });
    }
    return hints;
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
