import { EVENTS_PATH, type ServerEvent } from '@graph-review/core/protocol';

type Listener = (event: ServerEvent) => void;

const listeners = new Set<Listener>();
let socket: WebSocket | null = null;
let retry = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function connect(): void {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const current = new WebSocket(`${protocol}//${location.host}${EVENTS_PATH}`);
  socket = current;
  current.onopen = () => (retry = 0);
  current.onmessage = (message) => {
    const event = JSON.parse(String(message.data)) as ServerEvent;
    for (const listener of listeners) listener(event);
  };
  current.onclose = () => {
    if (socket !== current) return;
    socket = null;
    if (listeners.size > 0) timer = setTimeout(connect, Math.min(10_000, 500 * 2 ** retry++));
  };
}

/**
 * Subscribes to server push events over one shared, auto-reconnecting socket.
 * Returns an unsubscribe function; the socket closes with the last subscriber.
 */
export function subscribeToEvents(listener: Listener): () => void {
  listeners.add(listener);
  if (!socket && timer === undefined) connect();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearTimeout(timer);
    timer = undefined;
    const current = socket;
    socket = null;
    current?.close();
  };
}
