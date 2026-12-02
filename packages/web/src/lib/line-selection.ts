import type { DiffSide, LinePick } from '@graph-review/core/comments';
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from 'react';
import type { LineRange } from './comments.js';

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

/** Lines a range highlights: every line between same-side ends, else just the two ends. */
function coveredLines(range: LineRange): LinePick[] {
  const { start, end } = range;
  if (start.side !== end.side) return [start, end];
  const lines: LinePick[] = [];
  for (let line = Math.min(start.line, end.line); line <= Math.max(start.line, end.line); line++) {
    lines.push({ side: start.side, line });
  }
  return lines;
}

/** Selectors of the cells showing one line, in every diff layout and the source view. */
function cellSelectors({ side, line }: LinePick): string[] {
  const split = side === 'LEFT' ? 'old' : 'new';
  const selectors = [
    // Split layouts (normal and wrapped): one number cell per side.
    `.diff-line-${split}-num:has(> [data-line-num="${line}"])`,
    // Unified layout: one number cell holding both numbers.
    `.diff-line-num:has([data-line-${split}-num="${line}"])`,
  ];
  if (side === 'RIGHT') selectors.push(`.source-view__line:has(> [data-source-line="${line}"])`);
  return selectors;
}

/**
 * Stylesheet highlighting the range inside the element carrying `data-line-scope="<scope>"`.
 * Styling by the diff renderer's own attributes keeps the highlight across its re-renders,
 * which replace the row elements a class would be set on.
 */
export function lineHighlightCss(scope: string, range: LineRange | null): string {
  if (!range) return '';
  const selectors = coveredLines(range).flatMap(cellSelectors);
  return `[data-line-scope="${scope}"] :is(${selectors.join(', ')}) {
  background: var(--bg-selected) !important;
  box-shadow: inset 3px 0 0 var(--accent);
}`;
}

export interface LineSelection {
  /** Clicked line or shift-click range; a text selection takes precedence in {@link current}. */
  cursor: LineRange | null;
  /** The text selection's lines, else the clicked range. */
  current(): LineRange | null;
  onMouseDown(event: MouseEvent): void;
  /** Value for the container's `data-line-scope` attribute, which {@link css} is scoped to. */
  scope: string;
  /** Highlight of {@link cursor}, to render in a `<style>` element. */
  css: string;
}

/**
 * Tracks the "current line" of a diff or source view: click a line to select it, shift-click
 * to extend; selected lines are highlighted through {@link LineSelection.css}. `resetKey`
 * clears the selection (another file).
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
  const scope = useId();
  const css = useMemo(() => lineHighlightCss(scope, cursor), [scope, cursor]);
  const cursorRef = useRef(cursor);
  useLayoutEffect(() => {
    cursorRef.current = cursor;
  });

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
    scope,
    css,
  };
}
