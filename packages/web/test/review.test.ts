import type { FileListResponse, ReviewStateResponse } from '@graph-review/core/protocol';
import { describe, expect, it } from 'vitest';
import { groupFiles } from '../src/lib/file-groups.js';
import {
  nextUnreviewed,
  reviewCounter,
  reviewOf,
  withSymbolChecked,
  withViewed,
} from '../src/lib/review.js';

const file = (status: 'unreviewed' | 'viewed' | 'changed-since-viewed') => ({
  status,
  viewedAt: null,
  checkedSymbols: [],
  syncing: false,
});

const review: ReviewStateResponse = {
  version: 3,
  changeSets: [
    {
      id: 'all',
      files: {
        'a.ts': file('viewed'),
        'b.ts': file('changed-since-viewed'),
        'gen/api.ts': file('viewed'),
      },
    },
  ],
  sync: { mode: 'github', status: 'ok', error: null, fetchedAt: null, pending: 0 },
};

describe('review helpers', () => {
  it('counts the comparison with generated files apart', () => {
    const entry = (path: string, category: 'source' | 'generated') =>
      ({ path, category }) as FileListResponse['changeSets'][number]['files'][number];
    const groups = groupFiles({
      changeSets: [
        {
          id: 'all',
          label: 'x',
          baseRev: 'b',
          headRev: 'h',
          files: [
            entry('a.ts', 'source'),
            entry('b.ts', 'source'),
            entry('gen/api.ts', 'generated'),
          ],
        },
      ],
    });
    expect(reviewCounter(groups, review)).toEqual({
      reviewed: 1,
      total: 2,
      generated: { reviewed: 1, total: 1 },
    });
    expect(reviewCounter(groups, null).reviewed).toBe(0);
  });

  it('applies optimistic changes without touching other files', () => {
    const next = withViewed(review, 'all', ['b.ts'], true);
    expect(reviewOf(next, { changeSetId: 'all', path: 'b.ts' })).toMatchObject({
      status: 'viewed',
      syncing: true,
    });
    expect(next.version).toBe(3);
    expect(next.changeSets[0]!.files['a.ts']).toBe(review.changeSets[0]!.files['a.ts']);

    const ticked = withSymbolChecked(review, { changeSetId: 'all', path: 'a.ts' }, 'a.ts#f', true);
    expect(ticked.changeSets[0]!.files['a.ts']!.checkedSymbols).toEqual(['a.ts#f']);
  });

  it('finds the next file needing review after the current one, wrapping around', () => {
    const order = ['a', 'b', 'c', 'd'].map((path) => ({ changeSetId: 'all', path }));
    const needs = (ref: { path: string }) => ref.path === 'a' || ref.path === 'c';
    expect(nextUnreviewed(order, order[0]!, needs)?.path).toBe('c');
    expect(nextUnreviewed(order, order[2]!, needs)?.path).toBe('a');
    expect(nextUnreviewed(order, null, needs)?.path).toBe('a');
    expect(nextUnreviewed(order, order[0]!, () => false)).toBeNull();
  });
});
