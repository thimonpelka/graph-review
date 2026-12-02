import { describe, expect, it } from 'vitest';
import { lineHighlightCss } from '../src/lib/line-selection.js';

const selectorsOf = (css: string) =>
  /:is\((.*)\) \{/s
    .exec(css)?.[1]
    ?.split(', ')
    .map((s) => s.trim()) ?? [];

describe('lineHighlightCss', () => {
  it('is empty without a selection', () => {
    expect(lineHighlightCss('s1', null)).toBe('');
  });

  it('scopes the rule to the container attribute', () => {
    const css = lineHighlightCss(':r1:', {
      start: { side: 'RIGHT', line: 3 },
      end: { side: 'RIGHT', line: 3 },
    });
    expect(css.startsWith('[data-line-scope=":r1:"] :is(')).toBe(true);
  });

  it('targets the head line in split, unified and source layouts', () => {
    const selectors = selectorsOf(
      lineHighlightCss('s', { start: { side: 'RIGHT', line: 7 }, end: { side: 'RIGHT', line: 7 } }),
    );
    expect(selectors).toEqual([
      '.diff-line-new-num:has(> [data-line-num="7"])',
      '.diff-line-num:has([data-line-new-num="7"])',
      '.source-view__line:has(> [data-source-line="7"])',
    ]);
  });

  it('targets base lines only in diff layouts', () => {
    const selectors = selectorsOf(
      lineHighlightCss('s', { start: { side: 'LEFT', line: 2 }, end: { side: 'LEFT', line: 2 } }),
    );
    expect(selectors).toEqual([
      '.diff-line-old-num:has(> [data-line-num="2"])',
      '.diff-line-num:has([data-line-old-num="2"])',
    ]);
  });

  it('covers every line of a same-side range in either direction', () => {
    const selectors = selectorsOf(
      lineHighlightCss('s', { start: { side: 'LEFT', line: 12 }, end: { side: 'LEFT', line: 10 } }),
    );
    const lines = selectors
      .filter((s) => s.startsWith('.diff-line-old-num'))
      .map((s) => /"(\d+)"/.exec(s)?.[1]);
    expect(lines).toEqual(['10', '11', '12']);
  });

  it('covers only the two ends of a range across sides', () => {
    const selectors = selectorsOf(
      lineHighlightCss('s', { start: { side: 'LEFT', line: 4 }, end: { side: 'RIGHT', line: 9 } }),
    );
    expect(selectors).toHaveLength(5);
    expect(selectors).toContain('.diff-line-old-num:has(> [data-line-num="4"])');
    expect(selectors).toContain('.diff-line-new-num:has(> [data-line-num="9"])');
  });
});
