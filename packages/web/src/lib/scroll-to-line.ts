/** Line-number elements of the new side: unified diff, split diff, and the plain source view. */
const LINE_SELECTOR = '[data-line-new-num], .diff-line-new-num [data-line-num], [data-source-line]';

function lineOf(element: HTMLElement): number {
  return Number(
    element.dataset.lineNewNum ?? element.dataset.lineNum ?? element.dataset.sourceLine ?? NaN,
  );
}

/**
 * Scrolls the row closest to `line` to the top of `container`, polling until the content has
 * rendered. Returns a function that stops polling.
 */
export function scrollToLine(container: HTMLElement, line: number): () => void {
  let attempts = 0;
  const timer = setInterval(() => {
    attempts++;
    let best: HTMLElement | null = null;
    let distance = Infinity;
    for (const element of container.querySelectorAll<HTMLElement>(LINE_SELECTOR)) {
      const value = lineOf(element);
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
