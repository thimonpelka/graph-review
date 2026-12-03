import type { CommentsStateResponse } from '@graph-review/core/protocol';
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from 'react';
import { safeLocalStorage, serverDraftRemote } from '../../api/persistence.js';
import type { CommentActions } from '../../api/useComments.js';
import { DraftStore, type Draft } from '../../lib/drafts.js';

/** Everything comment components need; provided once by the app. */
export interface CommentsUi {
  comments: CommentsStateResponse | null;
  actions: CommentActions;
  drafts: DraftStore;
  draftMap: ReadonlyMap<string, Draft>;
  /** Why comments cannot be written; null when they can. */
  blocker: string | null;
  notify(message: string, url?: string | null): void;
  /** Editors report focus so the hint bar can show editor keys. */
  setEditorFocused(focused: boolean): void;
}

export const CommentsContext = createContext<CommentsUi | null>(null);

export function useCommentsUi(): CommentsUi {
  const value = useContext(CommentsContext);
  if (!value) throw new Error('comment components need CommentsContext');
  return value;
}

/**
 * Draft store of one review (null key: in-memory only), kept by the server for the session's
 * review scope and cached in localStorage under the key.
 */
export function useDraftStore(storageKey: string | null): {
  store: DraftStore;
  map: ReadonlyMap<string, Draft>;
} {
  const store = useMemo(
    () =>
      storageKey
        ? new DraftStore(
            safeLocalStorage(),
            `graph-review:drafts:${storageKey}`,
            serverDraftRemote(),
          )
        : new DraftStore(null, 'graph-review:drafts:null'),
    [storageKey],
  );
  useEffect(() => {
    const stop = store.start();
    // Typing stopped less than a moment ago: write it before the window goes.
    const onHide = () => store.flush();
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      stop();
    };
  }, [store]);
  const map = useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.snapshot(),
  );
  return { store, map };
}
