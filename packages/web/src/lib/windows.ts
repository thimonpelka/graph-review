import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react';

/** A pane that can be popped out into its own browser window. */
export type PaneId = 'graph' | 'detail';

export const PANES: readonly PaneId[] = ['graph', 'detail'];

/**
 * Messages between the windows of one review session (one server, so one origin):
 * shared UI state, and which panes are shown in pop-out windows.
 */
export type WindowMessage =
  | { type: 'state'; key: string; value: unknown }
  /** A window opened: the others answer with their shared state and pop-outs. */
  | { type: 'hello' }
  | { type: 'popout'; pane: PaneId; open: boolean }
  /** Asks the pop-out of a pane to close, docking the pane back into the main window. */
  | { type: 'dock'; pane: PaneId };

export interface WindowBus {
  post(message: WindowMessage): void;
  subscribe(listener: (message: WindowMessage) => void): () => void;
}

function broadcastBus(): WindowBus {
  if (typeof BroadcastChannel === 'undefined') {
    return { post: () => undefined, subscribe: () => () => undefined };
  }
  const channel = new BroadcastChannel('graph-review');
  return {
    post: (message) => channel.postMessage(message),
    subscribe: (listener) => {
      const handler = (event: MessageEvent<WindowMessage>) => listener(event.data);
      channel.addEventListener('message', handler);
      return () => channel.removeEventListener('message', handler);
    },
  };
}

let bus: WindowBus | null = null;
const windowBus = () => (bus ??= broadcastBus());

/** The pane a pop-out window shows (`?pane=graph`); null in the main window. */
export function poppedOutPane(search: string = location.search): PaneId | null {
  const pane = new URLSearchParams(search).get('pane');
  return pane === 'graph' || pane === 'detail' ? pane : null;
}

export function popOutUrl(pane: PaneId, current: URL = new URL(location.href)): string {
  const url = new URL(current);
  url.search = '';
  url.hash = '';
  url.searchParams.set('pane', pane);
  return url.toString();
}

/**
 * A value kept equal in all windows of the session: a change in one window applies in the
 * others, and a newly opened window adopts the current value when it says hello.
 */
export class SharedValue<T> {
  constructor(
    private readonly bus: WindowBus,
    readonly key: string,
    private value: T,
    /** Called with values set by other windows. */
    private readonly onRemoteChange: (value: T) => void,
  ) {}

  /** Starts listening; returns the function that stops it. */
  connect(): () => void {
    return this.bus.subscribe((message) => {
      if (message.type === 'hello') {
        this.bus.post({ type: 'state', key: this.key, value: this.value });
      } else if (message.type === 'state' && message.key === this.key) {
        this.value = message.value as T;
        this.onRemoteChange(this.value);
      }
    });
  }

  get(): T {
    return this.value;
  }

  set(value: T): void {
    this.value = value;
    this.bus.post({ type: 'state', key: this.key, value });
  }
}

/** React binding of a {@link SharedValue}; `key` and `channel` must not change. */
export function useSharedState<T>(
  key: string,
  initial: T,
  channel: WindowBus = windowBus(),
): [T, (next: SetStateAction<T>) => void] {
  const [value, setValue] = useState(initial);
  const [shared] = useState(() => new SharedValue(channel, key, initial, setValue));
  useEffect(() => shared.connect(), [shared]);
  const update = useCallback(
    (next: SetStateAction<T>) => {
      const resolved =
        typeof next === 'function' ? (next as (previous: T) => T)(shared.get()) : next;
      shared.set(resolved);
      setValue(resolved);
    },
    [shared],
  );
  return [value, update];
}

export interface PopOuts {
  /** Panes currently shown in pop-out windows. */
  popped: ReadonlySet<PaneId>;
  /** Opens the pane in its own window; false when the browser blocked the window. */
  popOut(pane: PaneId): boolean;
  /** Closes the pane's pop-out window, so the main window shows the pane again. */
  dock(pane: PaneId): void;
}

/** How often the main window checks whether a pop-out it opened was closed. */
const CLOSED_POLL_MS = 500;

/**
 * Pop-out bookkeeping of the main window. Pop-outs announce themselves (also to a reloaded
 * main window); a closed pop-out is noticed through its farewell message or, should that be
 * lost, by polling the window handle.
 */
export function usePopOuts(channel: WindowBus = windowBus()): PopOuts {
  const [popped, setPopped] = useState<ReadonlySet<PaneId>>(new Set());
  const handles = useRef(new Map<PaneId, Window>());

  const mark = useCallback((pane: PaneId, open: boolean) => {
    setPopped((previous) => {
      if (previous.has(pane) === open) return previous;
      const next = new Set(previous);
      if (open) next.add(pane);
      else next.delete(pane);
      return next;
    });
  }, []);

  useEffect(() => {
    const unsubscribe = channel.subscribe((message) => {
      if (message.type === 'popout') mark(message.pane, message.open);
    });
    channel.post({ type: 'hello' });
    const timer = setInterval(() => {
      for (const [pane, handle] of handles.current) {
        if (!handle.closed) continue;
        handles.current.delete(pane);
        mark(pane, false);
      }
    }, CLOSED_POLL_MS);
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, [channel, mark]);

  const popOut = useCallback(
    (pane: PaneId) => {
      const handle = window.open(
        popOutUrl(pane),
        `graph-review-${pane}`,
        'popup,width=1200,height=850',
      );
      if (!handle) return false;
      handles.current.set(pane, handle);
      mark(pane, true);
      return true;
    },
    [mark],
  );

  const dock = useCallback(
    (pane: PaneId) => {
      channel.post({ type: 'dock', pane });
      handles.current.get(pane)?.close();
      handles.current.delete(pane);
      mark(pane, false);
    },
    [channel, mark],
  );

  return { popped, popOut, dock };
}

/**
 * Pop-out side: announces the window, asks for the shared state, answers newcomers, and closes
 * when docked. Call it after the window's {@link useSharedState} hooks, so they are subscribed
 * when the answers arrive.
 */
export function usePopOutWindow(pane: PaneId | null, channel: WindowBus = windowBus()): void {
  useEffect(() => {
    if (!pane) return undefined;
    const announce = (open: boolean) => channel.post({ type: 'popout', pane, open });
    const unsubscribe = channel.subscribe((message) => {
      if (message.type === 'hello') announce(true);
      if (message.type === 'dock' && message.pane === pane) window.close();
    });
    announce(true);
    // Adopt the shared state (selection...) of the windows already open.
    channel.post({ type: 'hello' });
    const farewell = () => announce(false);
    window.addEventListener('pagehide', farewell);
    return () => {
      unsubscribe();
      window.removeEventListener('pagehide', farewell);
    };
  }, [channel, pane]);
}
