import { describe, expect, it } from 'vitest';
import { fitStep, fittingViewport, shouldApplyFocus } from '../src/graph/focus.js';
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

describe('fit step', () => {
  const previous = { name: 'previous impact graph' };
  const current = { name: 'new impact graph' };
  const base = {
    fitted: 'impact:a',
    fitKey: 'impact:b',
    laidView: current,
    currentView: current,
    cardsVisible: () => true,
    remembered: false,
  };

  it('fits a new key with the layout of the current view only', () => {
    // Re-focus: the new graph's view is computed, the worker still holds the old layout.
    expect(fitStep({ ...base, laidView: previous })).toBe('wait');
    expect(fitStep(base)).toBe('fit');
  });

  it('fits again until the fit has run', () => {
    // The rebuilt nodes re-run the step before the scheduled frame: `fitted` is still old.
    expect(fitStep(base)).toBe('fit');
    expect(fitStep({ ...base, fitted: 'impact:b' })).toBe('keep');
  });

  it('restores a remembered viewport for a new key', () => {
    expect(fitStep({ ...base, fitted: null, remembered: true })).toBe('restore');
  });

  it('keeps the viewport of a fitted key unless no card is visible', () => {
    const fitted = { ...base, fitted: 'impact:b', laidView: previous };
    expect(fitStep(fitted)).toBe('keep');
    expect(fitStep({ ...fitted, cardsVisible: () => false })).toBe('fit');
    expect(fitStep({ ...fitted, cardsVisible: () => false, remembered: true })).toBe('fit');
  });
});

describe('fitting viewport', () => {
  const pane = { clientWidth: 1000, clientHeight: 500 };

  it('zooms out so all boxes fit inside the padding, centred', () => {
    const boxes = [
      { x: 100, y: 0, width: 300, height: 200 },
      { x: 1700, y: 300, width: 400, height: 700 },
    ];
    // Bounds 2000 x 1000 at (100, 0); the pane minus 5% padding per side is 900 x 450.
    const fit = fittingViewport(boxes, pane, 0.05);
    expect(fit?.zoom).toBeCloseTo(0.45);
    expect(fit?.x).toBeCloseTo(50 - 100 * 0.45);
    expect(fit?.y).toBeCloseTo(25);
  });

  it('does not zoom in beyond 1', () => {
    const fit = fittingViewport([{ x: 10, y: 20, width: 200, height: 100 }], pane, 0.06);
    expect(fit).toEqual({ x: 400 - 10, y: 200 - 20, zoom: 1 });
  });

  it('has no viewport without boxes or a sized container', () => {
    expect(fittingViewport([], pane, 0.06)).toBeNull();
    const box = { x: 0, y: 0, width: 1, height: 1 };
    expect(fittingViewport([box], null, 0.06)).toBeNull();
    expect(fittingViewport([box], { clientWidth: 0, clientHeight: 500 }, 0.06)).toBeNull();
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
