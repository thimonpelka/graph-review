import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ViewedMark } from '@graph-review/core';
import { REVIEW_SCHEMA, ReviewStateTable, Store } from '@graph-review/store';
import { describe, expect, it } from 'vitest';

const mark = (view: string, path: string, diffHash: string): ViewedMark => ({
  view,
  path,
  diffHash,
  baseSha: 'base',
  headSha: 'head',
  viewedAt: '2024-01-01T00:00:00.000Z',
});

describe('ReviewStateTable', () => {
  it('stores marks per repository, scope and view', () => {
    const store = Store.open(':memory:', [REVIEW_SCHEMA]);
    const table = new ReviewStateTable(store, '/repo', 'pr:1');
    const other = new ReviewStateTable(store, '/repo', 'pr:2');
    table.putMarks([mark('', 'a.ts', 'h1'), mark('commits:x', 'a.ts', 's1')]);
    other.putMarks([mark('', 'a.ts', 'zz')]);
    expect(table.marks([''])).toEqual([mark('', 'a.ts', 'h1')]);
    expect(table.marks(['', 'commits:x'])).toHaveLength(2);
    expect(table.mark('', 'b.ts')).toBeNull();

    table.putMarks([mark('', 'a.ts', 'h2')]);
    expect(table.mark('', 'a.ts')?.diffHash).toBe('h2');
    table.deleteMarks([{ view: '', path: 'a.ts' }]);
    expect(table.marks([''])).toEqual([]);
    expect(other.marks([''])).toHaveLength(1);
    store.close();
  });

  it('stores symbol ticks with the diff hash they were made on', () => {
    const store = Store.open(':memory:', [REVIEW_SCHEMA]);
    const table = new ReviewStateTable(store, '/repo', 'refs:main...x');
    const tick = { view: '', path: 'a.ts', symbolId: 'a.ts#f', diffHash: 'h1' };
    table.setSymbolTick(tick, true);
    table.setSymbolTick({ ...tick, diffHash: 'h2' }, true);
    expect(table.symbolTicks([''])).toEqual([{ ...tick, diffHash: 'h2' }]);
    table.setSymbolTick(tick, false);
    expect(table.symbolTicks([''])).toEqual([]);
    store.close();
  });

  it('persists across opens', () => {
    const dir = mkdtempSync(join(tmpdir(), 'graph-review-review-'));
    try {
      const path = join(dir, 'state.sqlite');
      const first = Store.open(path, [REVIEW_SCHEMA]);
      new ReviewStateTable(first, '/repo', 'pr:1').putMarks([mark('', 'a.ts', 'h1')]);
      first.close();
      const second = Store.open(path, [REVIEW_SCHEMA]);
      expect(new ReviewStateTable(second, '/repo', 'pr:1').marks([''])).toHaveLength(1);
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
