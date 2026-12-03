import { describe, expect, it } from 'vitest';
import { shouldApplyFocus } from '../src/graph/focus.js';
import { lineOf, lineSelector, symbolLineSide } from '../src/lib/scroll-to-line.js';

describe('focus after relayout', () => {
  const before = { name: 'view before viewed' };
  const after = { name: 'view after viewed' };

  it('waits for the layout of the current view', () => {
    // `V`: the view changed (file marked viewed) but the worker still holds the old layout.
    expect(shouldApplyFocus(2, 1, before, after)).toBe(false);
    expect(shouldApplyFocus(2, 1, after, after)).toBe(true);
  });

  it('applies a request once', () => {
    expect(shouldApplyFocus(2, 2, after, after)).toBe(false);
    expect(shouldApplyFocus(3, 2, after, after)).toBe(true);
  });

  it('does nothing without a request or a layout', () => {
    expect(shouldApplyFocus(null, -1, after, after)).toBe(false);
    expect(shouldApplyFocus(1, -1, null, after)).toBe(false);
  });
});

describe('scroll to line', () => {
  it('uses the old side for deleted symbols only', () => {
    expect(symbolLineSide('deleted')).toBe('old');
    expect(symbolLineSide('modified')).toBe('new');
    expect(symbolLineSide('added')).toBe('new');
    expect(symbolLineSide(null)).toBe('new');
  });

  it('selects the line numbers of one side in unified and split diffs', () => {
    expect(lineSelector('old')).toContain('[data-line-old-num]');
    expect(lineSelector('old')).toContain('.diff-line-old-num [data-line-num]');
    expect(lineSelector('old')).not.toContain('new');
    expect(lineSelector('new')).toContain('[data-line-new-num]');
    expect(lineSelector('new')).toContain('.diff-line-new-num [data-line-num]');
    expect(lineSelector('new')).toContain('[data-source-line]');
    expect(lineSelector('new')).not.toContain('old');
  });

  it('reads the line number of the requested side', () => {
    // Unified rows carry both numbers on separate elements; split cells carry `data-line-num`.
    expect(lineOf({ lineOldNum: '12' }, 'old')).toBe(12);
    expect(lineOf({ lineNewNum: '30' }, 'new')).toBe(30);
    expect(lineOf({ lineNum: '7' }, 'old')).toBe(7);
    expect(lineOf({ sourceLine: '4' }, 'new')).toBe(4);
    expect(lineOf({}, 'new')).toBeNaN();
  });
});
