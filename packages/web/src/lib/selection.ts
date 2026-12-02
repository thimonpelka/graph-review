/** Commit selection in list order, with an anchor for shift-range extension. */
export interface CommitSelection {
  selected: ReadonlySet<string>;
  anchor: string | null;
}

export interface ClickModifiers {
  /** Extend a contiguous range from the anchor. */
  range: boolean;
  /** Toggle a single commit (non-contiguous selection). */
  toggle: boolean;
}

export const EMPTY_SELECTION: CommitSelection = { selected: new Set(), anchor: null };

/**
 * Explorer-style selection: click selects one, ctrl-click toggles, shift-click selects the
 * range from the anchor, ctrl+shift-click adds that range to the existing selection.
 */
export function clickCommit(
  state: CommitSelection,
  order: readonly string[],
  sha: string,
  modifiers: ClickModifiers,
): CommitSelection {
  if (modifiers.range && state.anchor !== null && order.includes(state.anchor)) {
    const from = order.indexOf(state.anchor);
    const to = order.indexOf(sha);
    const range = order.slice(Math.min(from, to), Math.max(from, to) + 1);
    const base = modifiers.toggle ? state.selected : new Set<string>();
    return { selected: new Set([...base, ...range]), anchor: state.anchor };
  }
  if (modifiers.toggle) {
    const selected = new Set(state.selected);
    if (selected.has(sha)) selected.delete(sha);
    else selected.add(sha);
    return { selected, anchor: sha };
  }
  return { selected: new Set([sha]), anchor: sha };
}

/** Selected shas in list order. */
export function orderedSelection(state: CommitSelection, order: readonly string[]): string[] {
  return order.filter((sha) => state.selected.has(sha));
}

/** True when the selection forms one unbroken run of the list. */
export function isContiguous(state: CommitSelection, order: readonly string[]): boolean {
  const indexes = orderedSelection(state, order).map((sha) => order.indexOf(sha));
  return indexes.every((index, i) => i === 0 || index === (indexes[i - 1] ?? -1) + 1);
}
