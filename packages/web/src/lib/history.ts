import { sameFile, type FileRef } from './file-groups.js';

/**
 * Visited files, like a browser history: `back` / `forward` move the cursor, a visit while
 * back in history drops the forward part.
 */
export interface NavigationHistory {
  entries: readonly FileRef[];
  /** Index of the current entry; -1 while empty. */
  cursor: number;
}

export const EMPTY_HISTORY: NavigationHistory = { entries: [], cursor: -1 };

/** Oldest entries are dropped beyond this many. */
export const HISTORY_LIMIT = 200;

/** Records a visit; a visit of the current entry changes nothing. */
export function visit(
  history: NavigationHistory,
  ref: FileRef,
  limit: number = HISTORY_LIMIT,
): NavigationHistory {
  if (sameFile(history.entries[history.cursor] ?? null, ref)) return history;
  const entries = [
    ...history.entries.slice(0, history.cursor + 1),
    { changeSetId: ref.changeSetId, path: ref.path },
  ].slice(-limit);
  return { entries, cursor: entries.length - 1 };
}

export interface HistoryMove {
  history: NavigationHistory;
  ref: FileRef;
}

/** Moves the cursor by `delta` steps, skipping entries `valid` rejects; null at the end. */
function move(
  history: NavigationHistory,
  delta: -1 | 1,
  valid: (ref: FileRef) => boolean,
): HistoryMove | null {
  for (let i = history.cursor + delta; i >= 0 && i < history.entries.length; i += delta) {
    const ref = history.entries[i];
    if (ref && valid(ref)) return { history: { ...history, cursor: i }, ref };
  }
  return null;
}

/** The previous visited file (browser Back); null at the oldest entry. */
export function back(
  history: NavigationHistory,
  valid: (ref: FileRef) => boolean = () => true,
): HistoryMove | null {
  return move(history, -1, valid);
}

/** The next visited file after going back (browser Forward); null at the newest entry. */
export function forward(
  history: NavigationHistory,
  valid: (ref: FileRef) => boolean = () => true,
): HistoryMove | null {
  return move(history, 1, valid);
}
