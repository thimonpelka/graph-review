import type { SymbolChangeStatus } from '@graph-review/core';

/** Which side of a diff a line number refers to. */
export type LineSide = 'old' | 'new';

/**
 * Line-number elements of one side: unified diff, split diff, and (new side only) the plain
 * source view.
 */
export function lineSelector(side: LineSide): string {
  return side === 'old'
    ? '[data-line-old-num], .diff-line-old-num [data-line-num]'
    : '[data-line-new-num], .diff-line-new-num [data-line-num], [data-source-line]';
}

/** The line number of a line-number element of `side`, NaN when it has none. */
export function lineOf(dataset: Readonly<Record<string, string | undefined>>, side: LineSide) {
  const own = side === 'old' ? dataset.lineOldNum : dataset.lineNewNum;
  return Number(own ?? dataset.lineNum ?? dataset.sourceLine ?? NaN);
}

/**
 * The side a symbol's line range belongs to: deleted symbols only exist in the base revision,
 * so their range is an old-side range.
 */
export function symbolLineSide(status: SymbolChangeStatus | null | undefined): LineSide {
  return status === 'deleted' ? 'old' : 'new';
}

/**
 * Scrolls the row closest to `line` (of `side`) to the top of `container`, polling until the
 * content has rendered. Returns a function that stops polling.
 */
export function scrollToLine(
  container: HTMLElement,
  line: number,
  side: LineSide = 'new',
): () => void {
  const selector = lineSelector(side);
  let attempts = 0;
  const timer = setInterval(() => {
    attempts++;
    let best: HTMLElement | null = null;
    let distance = Infinity;
    for (const element of container.querySelectorAll<HTMLElement>(selector)) {
      const value = lineOf(element.dataset, side);
      if (Number.isNaN(value)) continue;
      const d = Math.abs(value - line);
      if (d < distance) {
        best = element;
        distance = d;
      }
    }
    if (best) {
      const row = best.closest('tr') ?? best.parentElement ?? best;
      const top = row.getBoundingClientRect().top - container.getBoundingClientRect().top;
      container.scrollBy({ top: top - 8 });
      clearInterval(timer);
    } else if (attempts > 40) {
      clearInterval(timer);
    }
  }, 50);
  return () => clearInterval(timer);
}
