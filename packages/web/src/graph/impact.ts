import type { GraphSymbol, SymbolKind } from '@graph-review/core';
import type { ImpactMeta, ImpactNodeInfo, ImpactQuery } from '@graph-review/core/protocol';
import { sameFile, type FileRef } from '../lib/file-groups.js';
import type { NavigationHistory } from '../lib/history.js';

/** The file (and symbol) the impact view is centred on. */
export interface ImpactFocus {
  path: string;
  symbolId: string | null;
}

/**
 * One impact session: from entering the view (`i`) until leaving it. Depths are overrides of
 * the config defaults for this session only (null = the server's default, read back from the
 * response); they are not persisted.
 */
export interface ImpactSession {
  focus: ImpactFocus;
  up: number | null;
  down: number | null;
  /** The selection when the view was entered; restored on leaving if the review graph lacks it. */
  origin: FileRef & { symbolId: string | null };
}

/** The persisted toolbar toggles (UI preferences `impactTypeUses` / `impactGuesses`). */
export interface ImpactToggles {
  typeUses: boolean;
  guesses: boolean;
}

/** Depths are integers ≥ 1; there is no upper bound (the card budget protects). */
export function clampDepth(depth: number): number {
  return Number.isFinite(depth) ? Math.max(1, Math.round(depth)) : 1;
}

/**
 * The depth after one stepper / key press: starts from the session override, else the depth
 * the current graph was computed with, else 1; never below 1.
 */
export function stepDepth(
  override: number | null,
  effective: number | null,
  delta: number,
): number {
  return clampDepth((override ?? effective ?? 1) + delta);
}

/** Query of `GET /api/impact`; absent depths take the config defaults on the server. */
export function impactQuery(
  changeSetId: string,
  session: Pick<ImpactSession, 'focus' | 'up' | 'down'>,
  toggles: ImpactToggles,
): ImpactQuery {
  const query: ImpactQuery = { changeSet: changeSetId, path: session.focus.path };
  if (session.focus.symbolId) query.symbol = session.focus.symbolId;
  if (session.up !== null) query.up = String(clampDepth(session.up));
  if (session.down !== null) query.down = String(clampDepth(session.down));
  query.typeUses = toggles.typeUses ? 'true' : 'false';
  query.guesses = toggles.guesses ? 'true' : 'false';
  return query;
}

/** Stable key of a query (refetch when it changes). */
export function queryKey(query: ImpactQuery): string {
  return JSON.stringify([
    query.changeSet,
    query.path,
    query.symbol ?? null,
    query.up ?? null,
    query.down ?? null,
    query.typeUses ?? null,
    query.guesses ?? null,
  ]);
}

const CALLABLE: ReadonlySet<SymbolKind> = new Set([
  'method',
  'constructor',
  'function',
  'hook',
  'endpoint',
]);

/** `OrderService.cs › PlaceOrder()`, or just the file name without a symbol. */
export function focusLabel(path: string, symbol: GraphSymbol | null | undefined): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (!symbol) return name;
  return `${name} › ${symbol.name}${CALLABLE.has(symbol.kind) ? '()' : ''}`;
}

/** Badge of a card: `↑2` for callers two steps up, `↓1` for direct callees, none for the focus. */
export function distanceBadge(info: Pick<ImpactNodeInfo, 'distance' | 'direction'>): string | null {
  if (info.direction === 'focus') return null;
  const steps = Math.abs(info.distance);
  return `${info.direction === 'up' ? '↑' : '↓'}${steps}`;
}

/** "Showing 150 of ~412 affected files" when the card budget cut the graph; null otherwise. */
export function truncationText(meta: Pick<ImpactMeta, 'shown' | 'total'>): string | null {
  return meta.total > meta.shown ? `Showing ${meta.shown} of ~${meta.total} affected files` : null;
}

/** Re-focus targets recorded against positions of the navigation history (`N` / `n`). */
export interface FocusMark {
  /** Index into `NavigationHistory.entries`. */
  index: number;
  ref: FileRef;
  focus: ImpactFocus;
}

export type FocusTrail = readonly FocusMark[];

/** Most marks kept; older ones are dropped. */
const TRAIL_LIMIT = 200;

/**
 * Records that the current history entry was reached by focusing the impact view on `focus`
 * (entering the view or re-focusing), so going back / forward to that entry re-focuses.
 */
export function markFocus(
  trail: FocusTrail,
  history: NavigationHistory,
  focus: ImpactFocus,
): FocusTrail {
  const ref = history.entries[history.cursor];
  if (!ref) return trail;
  const kept = trail.filter((mark) => mark.index !== history.cursor);
  return [...kept, { index: history.cursor, ref, focus }].slice(-TRAIL_LIMIT);
}

/**
 * The impact focus recorded for the history's current entry, if the entry is still the file it
 * was recorded for (entries shift when the history drops its oldest ones or is truncated).
 */
export function focusAt(trail: FocusTrail, history: NavigationHistory): ImpactFocus | null {
  const ref = history.entries[history.cursor] ?? null;
  if (!ref) return null;
  for (let i = trail.length - 1; i >= 0; i--) {
    const mark = trail[i];
    if (mark && mark.index === history.cursor) return sameFile(mark.ref, ref) ? mark.focus : null;
  }
  return null;
}
