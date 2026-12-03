import type { DraftRemote } from '../lib/drafts.js';
import { Preferences } from '../lib/preferences.js';
import { api } from './client.js';
import { subscribeToEvents } from './events.js';

/** Identifies this window in change events, so it can skip the echo of its own writes. */
const WINDOW_ID =
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** `fetch` keepalive bodies are limited to 64 KiB; larger drafts are written normally. */
const KEEPALIVE_CHARS = 16_000;

/** Drafts of the session's review scope, kept by the server and shared by all its windows. */
export function serverDraftRemote(): DraftRemote {
  let scope: string | null = null;
  return {
    async load() {
      const response = await api('GET /api/drafts');
      scope = response.scope;
      return response.drafts;
    },
    async put(draft) {
      await api('PUT /api/drafts', {
        body: { draft, origin: WINDOW_ID },
        keepalive: draft.body.length < KEEPALIVE_CHARS,
      });
    },
    async delete(key) {
      await api('DELETE /api/drafts', { query: { key, origin: WINDOW_ID }, keepalive: true });
    },
    subscribe(listener) {
      return subscribeToEvents((event) => {
        if (event.type === 'draft-changed' && event.origin !== WINDOW_ID && event.scope === scope) {
          listener(event.key, event.draft);
        }
      });
    },
  };
}

let shared: Preferences | null = null;

/** The UI preferences of this window, kept by the server and cached in localStorage. */
export function sharedPreferences(): Preferences {
  shared ??= new Preferences(
    {
      async load() {
        return (await api('GET /api/preferences')).values;
      },
      async set(key, value) {
        await api('PUT /api/preferences', { body: { key, value, origin: WINDOW_ID } });
      },
      subscribe(listener) {
        return subscribeToEvents((event) => {
          if (event.type === 'preference-changed' && event.origin !== WINDOW_ID) {
            listener(event.key, event.value);
          }
        });
      },
    },
    safeLocalStorage(),
  );
  return shared;
}

export function safeLocalStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
