/** Focus areas that determine which bindings are active and which hints are shown. */
export type KeyContext = 'overview' | 'diff' | 'picker' | 'help' | 'finish' | 'editor';

export interface ActionDefinition {
  id: string;
  /** Normalized keys (see {@link normalizeKey}); the first one is shown in hints. */
  keys: readonly string[];
  /** Short label for the hint bar. */
  label: string;
  description: string;
  /** Contexts where the binding is active; omitted means everywhere except overlays. */
  contexts?: readonly KeyContext[];
  /** Milestone that implements the action; until then it is listed but inert. */
  plannedFor?: string;
  /** Show in the bottom hint bar for matching contexts. */
  hint?: boolean;
}

export type ActionHandler = () => void;

/** Contexts that capture the keyboard; global bindings are suspended while they are active. */
const MODAL_CONTEXTS: ReadonlySet<KeyContext> = new Set(['picker', 'help', 'finish', 'editor']);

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

  /** Context-specific bindings win over global ones bound to the same key. */
  resolve(key: string, context: KeyContext): ActionDefinition | undefined {
    const candidates = this.actions.filter(
      (a) => a.keys.includes(key) && this.isActive(a, context),
    );
    return candidates.find((a) => a.contexts) ?? candidates[0];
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

  hints(context: KeyContext): { action: ActionDefinition; available: boolean }[] {
    return this.actions
      .filter((a) => a.hint && this.isActive(a, context))
      .map((action) => ({ action, available: this.isAvailable(action) }));
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
