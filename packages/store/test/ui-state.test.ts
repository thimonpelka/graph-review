import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CommentDraft } from '@graph-review/core';
import {
  DraftTable,
  PreferenceTable,
  REVIEW_SCHEMA,
  Store,
  UI_STATE_SCHEMA,
} from '@graph-review/store';
import { describe, expect, it } from 'vitest';

const draft = (key: string, body: string, updatedAt: number): CommentDraft => ({
  key,
  target: { kind: 'thread', path: 'a.ts', anchor: { side: 'RIGHT', line: 3 } },
  body,
  updatedAt,
});

describe('DraftTable', () => {
  it('stores drafts per repository and scope; the later write wins', () => {
    const store = Store.open(':memory:', [UI_STATE_SCHEMA]);
    const table = new DraftTable(store, '/repo', 'pr:1');
    const other = new DraftTable(store, '/repo', 'pr:2');
    expect(table.put(draft('a', 'first', 10))).toBe(true);
    expect(table.put(draft('b', 'second', 20))).toBe(true);
    expect(other.put(draft('a', 'elsewhere', 5))).toBe(true);
    expect(table.list()).toEqual([draft('a', 'first', 10), draft('b', 'second', 20)]);

    expect(table.put(draft('a', 'stale', 9))).toBe(false);
    expect(table.put(draft('a', 'newer', 30))).toBe(true);
    expect(table.list().map((d) => [d.key, d.body])).toEqual([
      ['b', 'second'],
      ['a', 'newer'],
    ]);

    expect(table.delete('a')).toBe(true);
    expect(table.delete('a')).toBe(false);
    expect(table.list().map((d) => d.key)).toEqual(['b']);
    expect(other.list()).toEqual([draft('a', 'elsewhere', 5)]);
    store.close();
  });
});

describe('PreferenceTable', () => {
  it('stores JSON values and persists across opens', () => {
    const dir = mkdtempSync(join(tmpdir(), 'graph-review-ui-state-'));
    try {
      const path = join(dir, 'state.sqlite');
      // Added to a database that already holds review state.
      Store.open(path, [REVIEW_SCHEMA]).close();
      const first = Store.open(path, [REVIEW_SCHEMA, UI_STATE_SCHEMA]);
      const preferences = new PreferenceTable(first);
      preferences.set('theme', 'dark');
      preferences.set('layers', { tests: false, depth: 2 });
      preferences.set('theme', 'light');
      new DraftTable(first, '/repo', 'pr:1').put(draft('a', 'kept', 1));
      first.close();

      const second = Store.open(path, [REVIEW_SCHEMA, UI_STATE_SCHEMA]);
      expect(new PreferenceTable(second).all()).toEqual({
        layers: { tests: false, depth: 2 },
        theme: 'light',
      });
      expect(new DraftTable(second, '/repo', 'pr:1').list()).toEqual([draft('a', 'kept', 1)]);
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
