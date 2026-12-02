import { EVENTS_PATH, type ServerEvent } from '@review-tool/core/protocol';

/** Subscribes to server push events, reconnecting with backoff. Returns an unsubscribe function. */
export function subscribeToEvents(onEvent: (event: ServerEvent) => void): () => void {
  let socket: WebSocket | null = null;
  let retry = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const connect = () => {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(`${protocol}//${location.host}${EVENTS_PATH}`);
    socket.onopen = () => (retry = 0);
    socket.onmessage = (message) => onEvent(JSON.parse(String(message.data)) as ServerEvent);
    socket.onclose = () => {
      if (closed) return;
      timer = setTimeout(connect, Math.min(10_000, 500 * 2 ** retry++));
    };
  };
  connect();

  return () => {
    closed = true;
    clearTimeout(timer);
    socket?.close();
  };
}
