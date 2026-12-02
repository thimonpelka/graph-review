import type { CommentsStateResponse } from '@graph-review/core/protocol';
import { createContext, useContext, useMemo, useSyncExternalStore } from 'react';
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

/** Draft store of one review (null key: in-memory only), persisted in localStorage. */
export function useDraftStore(storageKey: string | null): {
  store: DraftStore;
  map: ReadonlyMap<string, Draft>;
} {
  const store = useMemo(
    () =>
      new DraftStore(storageKey ? safeLocalStorage() : null, `graph-review:drafts:${storageKey}`),
    [storageKey],
  );
  const map = useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.snapshot(),
  );
  return { store, map };
}

function safeLocalStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
