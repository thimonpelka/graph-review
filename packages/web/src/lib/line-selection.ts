import type { DiffSide, LinePick } from '@review-tool/core/comments';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from 'react';
import type { LineRange } from './comments.js';

const SELECTED = 'is-line-selected';

/** The diff line (side and number) a DOM node belongs to, in any diff layout or the source view. */
export function lineOf(node: Node | null): LinePick | null {
  const element = node instanceof Element ? node : node?.parentElement;
  if (!element || element.closest('.comment-ui')) return null;
  const source = element.closest('.source-view__line')?.querySelector('[data-source-line]');
  if (source) return pick('RIGHT', source.getAttribute('data-source-line'));
  const row = element.closest('tr');
  if (!row) return null;
  // Unified layout: one row per line; context rows carry both numbers and count as RIGHT.
  const newNumber = row.querySelector('[data-line-new-num]')?.getAttribute('data-line-new-num');
  const oldNumber = row.querySelector('[data-line-old-num]')?.getAttribute('data-line-old-num');
  if (newNumber || oldNumber) return newNumber ? pick('RIGHT', newNumber) : pick('LEFT', oldNumber);
  // Split layouts: the side is marked on the row (normal) or on the cell (wrapped).
  const side = element.closest('[data-side]')?.getAttribute('data-side');
  if (side !== 'old' && side !== 'new') return null;
  const number = row.querySelector(`.diff-line-${side}-num [data-line-num]`);
  return pick(side === 'old' ? 'LEFT' : 'RIGHT', number?.getAttribute('data-line-num') ?? null);
}

function pick(side: DiffSide, value: string | null | undefined): LinePick | null {
  const line = Number(value);
  return Number.isInteger(line) && line > 0 ? { side, line } : null;
}

/** Lines covered by a text selection inside `container`, if any. */
function textSelection(container: HTMLElement): LineRange | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  if (!container.contains(selection.anchorNode) || !container.contains(selection.focusNode)) {
    return null;
  }
  const start = lineOf(selection.anchorNode);
  const end = lineOf(selection.focusNode);
  return start && end ? { start, end } : null;
}

function covers(range: LineRange, side: DiffSide, line: number): boolean {
  const { start, end } = range;
  if (start.side === end.side) {
    return (
      side === end.side &&
      line >= Math.min(start.line, end.line) &&
      line <= Math.max(start.line, end.line)
    );
  }
  return (side === start.side && line === start.line) || (side === end.side && line === end.line);
}

/** Line-number cells (diff) and line rows (source view) with their line. */
function* numberedCells(container: HTMLElement): Generator<[HTMLElement, LinePick]> {
  for (const element of container.querySelectorAll<HTMLElement>(
    '[data-line-num], [data-line-new-num], [data-line-old-num], [data-source-line]',
  )) {
    const cell = (element.closest('td') ?? element.closest('.source-view__line')) as HTMLElement;
    const line =
      element.dataset.lineNewNum !== undefined
        ? pick('RIGHT', element.dataset.lineNewNum)
        : element.dataset.lineOldNum !== undefined
          ? pick('LEFT', element.dataset.lineOldNum)
          : lineOf(element);
    if (cell && line) yield [cell, line];
  }
}

export interface LineSelection {
  /** Clicked line or shift-click range; a text selection takes precedence in {@link current}. */
  cursor: LineRange | null;
  /** The text selection's lines, else the clicked range. */
  current(): LineRange | null;
  onMouseDown(event: MouseEvent): void;
}

/**
 * Tracks the "current line" of a diff or source view: click a line to select it, shift-click
 * to extend; selected lines are highlighted. `resetKey` clears the selection (another file).
 */
export function useLineSelection(
  container: RefObject<HTMLElement | null>,
  resetKey: string,
): LineSelection {
  const [state, setState] = useState<{ key: string; range: LineRange | null }>({
    key: resetKey,
    range: null,
  });
  const cursor = state.key === resetKey ? state.range : null;
  const cursorRef = useRef(cursor);
  useLayoutEffect(() => {
    cursorRef.current = cursor;
  });

  // The diff renders asynchronously; re-apply the highlight when its rows change.
  useEffect(() => {
    const root = container.current;
    if (!root) return undefined;
    const apply = () => {
      for (const element of root.querySelectorAll(`.${SELECTED}`))
        element.classList.remove(SELECTED);
      if (!cursor) return;
      for (const [cell, line] of numberedCells(root)) {
        if (covers(cursor, line.side, line.line)) cell.classList.add(SELECTED);
      }
    };
    apply();
    if (!cursor) return undefined;
    const observer = new MutationObserver(() => {
      observer.disconnect();
      apply();
      observer.observe(root, { childList: true, subtree: true });
    });
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [container, cursor]);

  const onMouseDown = useCallback(
    (event: MouseEvent) => {
      const line = lineOf(event.target as Node);
      if (!line) return;
      const previous = cursorRef.current;
      const range =
        event.shiftKey && previous
          ? { start: previous.start, end: line }
          : { start: line, end: line };
      setState({ key: resetKey, range });
    },
    [resetKey],
  );

  return {
    cursor,
    current: () =>
      (container.current ? textSelection(container.current) : null) ?? cursorRef.current,
    onMouseDown,
  };
}
