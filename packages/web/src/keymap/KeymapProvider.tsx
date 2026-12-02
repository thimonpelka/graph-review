import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { ACTIONS, type ActionId } from './actions.js';
import { KeymapRegistry, normalizeKey, type KeyContext } from './registry.js';

interface KeymapContextValue {
  registry: KeymapRegistry;
  context: KeyContext;
}

const KeymapContext = createContext<KeymapContextValue | null>(null);

function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

export function KeymapProvider({
  context,
  children,
}: {
  context: KeyContext;
  children: ReactNode;
}) {
  const registry = useMemo(() => new KeymapRegistry(ACTIONS), []);
  const contextRef = useRef(context);
  useLayoutEffect(() => {
    contextRef.current = context;
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTextInput(event.target)) return;
      if (registry.dispatch(normalizeKey(event), contextRef.current)) event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [registry]);

  const value = useMemo(() => ({ registry, context }), [registry, context]);
  return <KeymapContext.Provider value={value}>{children}</KeymapContext.Provider>;
}

export function useKeymap(): KeymapContextValue {
  const value = useContext(KeymapContext);
  if (!value) throw new Error('useKeymap must be used inside <KeymapProvider>');
  return value;
}

/** Binds a handler to an action while the component is mounted (and `enabled`). */
export function useAction(id: ActionId, handler: () => void, enabled = true): void {
  const { registry } = useKeymap();
  const handlerRef = useRef(handler);
  useLayoutEffect(() => {
    handlerRef.current = handler;
  });
  useEffect(() => {
    if (!enabled) return undefined;
    return registry.bind(id, () => handlerRef.current());
  }, [registry, id, enabled]);
}

/** Re-renders when bindings change, so hints reflect what is currently available. */
export function useKeymapVersion(): number {
  const { registry } = useKeymap();
  const version = useRef(0);
  return useSyncExternalStore(
    (onChange) =>
      registry.subscribe(() => {
        version.current++;
        onChange();
      }),
    () => version.current,
  );
}
