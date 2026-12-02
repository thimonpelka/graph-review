import {
  countReviewed,
  fileReviewStatus,
  FULL_VIEW,
  markTarget,
  needsReview,
  reviewScopeKey,
  reviewViewKey,
  type FileReviewInput,
  type ViewedMark,
} from '@graph-review/core';
import { describe, expect, it } from 'vitest';

const mark = (diffHash: string, view = FULL_VIEW): ViewedMark => ({
  view,
  path: 'a.ts',
  diffHash,
  baseSha: 'b',
  headSha: 'h',
  viewedAt: '2024-01-01T00:00:00.000Z',
});

const full = (input: Partial<FileReviewInput>): FileReviewInput => ({
  view: FULL_VIEW,
  diffHash: 'h1',
  fullDiffHash: 'h1',
  viewMark: null,
  fullMark: null,
  remote: null,
  ...input,
});

describe('file review status', () => {
  it('is viewed while the diff hash matches the tick and changed once it differs', () => {
    expect(fileReviewStatus(full({})).status).toBe('unreviewed');
    expect(fileReviewStatus(full({ fullMark: mark('h1') }))).toEqual({
      status: 'viewed',
      viewedAt: '2024-01-01T00:00:00.000Z',
    });
    expect(fileReviewStatus(full({ fullMark: mark('h0') })).status).toBe('changed-since-viewed');
  });

  it('lets GitHub decide for the full PR but keeps the local change detection', () => {
    expect(fileReviewStatus(full({ remote: 'viewed' }))).toEqual({
      status: 'viewed',
      viewedAt: null,
    });
    expect(fileReviewStatus(full({ remote: 'unviewed', fullMark: mark('h1') })).status).toBe(
      'unreviewed',
    );
    expect(fileReviewStatus(full({ remote: 'dismissed' })).status).toBe('changed-since-viewed');
    expect(fileReviewStatus(full({ remote: 'dismissed', fullMark: mark('h1') })).status).toBe(
      'changed-since-viewed',
    );
    // GitHub still says viewed, but the diff changed since the local tick: re-review.
    expect(fileReviewStatus(full({ remote: 'viewed', fullMark: mark('h0') })).status).toBe(
      'changed-since-viewed',
    );
  });

  it('uses the full-PR tick in a subset only when the subset diff equals the full diff', () => {
    const subset = 'commits:c1';
    expect(
      fileReviewStatus(full({ view: subset, fullMark: mark('h1'), remote: 'viewed' })).status,
    ).toBe('viewed');
    expect(
      fileReviewStatus(
        full({ view: subset, diffHash: 's1', fullMark: mark('h1'), remote: 'viewed' }),
      ).status,
    ).toBe('unreviewed');
    expect(
      fileReviewStatus(full({ view: subset, diffHash: 's1', viewMark: mark('s1', subset) })).status,
    ).toBe('viewed');
    expect(
      fileReviewStatus(full({ view: subset, diffHash: 's2', viewMark: mark('s1', subset) })).status,
    ).toBe('changed-since-viewed');
  });
});

describe('subset rule', () => {
  it('stores a subset tick for the full scope only when the file diff is the full diff', () => {
    expect(markTarget(FULL_VIEW, 'h1', 'h1')).toBe(FULL_VIEW);
    expect(markTarget('commits:a', 'h1', 'h1')).toBe(FULL_VIEW);
    expect(markTarget('commits:a', 's1', 'h1')).toBe('commits:a');
    expect(markTarget('commits:a', 's1', null)).toBe('commits:a');
  });

  it('derives stable scope and view keys', () => {
    expect(reviewScopeKey({ kind: 'pr', number: 7 })).toBe('pr:7');
    expect(reviewScopeKey({ kind: 'refs', base: 'main', head: 'x', mode: 'three-dot' })).toBe(
      'refs:main...x',
    );
    expect(reviewScopeKey({ kind: 'commits', shas: ['b', 'a', 'b'] })).toBe('commits:a,b');
    const view = { isFullScope: false, commits: ['c2', 'c1'], changeSetId: 'all' };
    expect(reviewViewKey({ ...view, changeSetCount: 1 })).toBe('commits:c1,c2');
    expect(reviewViewKey({ ...view, changeSetCount: 2, changeSetId: 'c2' })).toBe(
      'commits:c1,c2#c2',
    );
    expect(reviewViewKey({ ...view, isFullScope: true, changeSetCount: 1 })).toBe(FULL_VIEW);
  });
});

describe('counter rule', () => {
  it('counts sources and tests, and generated files separately', () => {
    const counter = countReviewed([
      { category: 'source', status: 'viewed' },
      { category: 'source', status: 'changed-since-viewed' },
      { category: 'test', status: 'viewed' },
      { category: 'generated', status: 'viewed' },
      { category: 'generated', status: 'unreviewed' },
    ]);
    expect(counter).toEqual({ reviewed: 2, total: 3, generated: { reviewed: 1, total: 2 } });
  });

  it('skips generated and viewed files for next-unreviewed', () => {
    expect(needsReview({ category: 'source', status: 'changed-since-viewed' })).toBe(true);
    expect(needsReview({ category: 'test', status: 'viewed' })).toBe(false);
    expect(needsReview({ category: 'generated', status: 'unreviewed' })).toBe(false);
  });
});
