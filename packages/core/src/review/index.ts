/**
 * Review-state rules shared by server and web: when a file counts as viewed, where a tick is
 * stored, and what the `reviewed N / M` counter counts. Pure, no I/O.
 */
import type { ComparisonSpec } from '../model/comparison.js';
import type { FileCategory } from '../model/diff.js';

export type FileReviewStatus = 'unreviewed' | 'viewed' | 'changed-since-viewed';

/** GitHub's `viewerViewedState`; `dismissed` means viewed, then changed by a later push. */
export type RemoteViewedState = 'viewed' | 'unviewed' | 'dismissed';

/** View key of the full scope (the whole PR or comparison); subsets have their own keys. */
export const FULL_VIEW = '';

/** A local Viewed tick: the file's diff hash at the time it was ticked. */
export interface ViewedMark {
  /** {@link FULL_VIEW} or the key of the commit subset the tick was made in. */
  view: string;
  path: string;
  diffHash: string;
  baseSha: string;
  headSha: string;
  /** ISO-8601 timestamp. */
  viewedAt: string;
}

/**
 * Identity of a review across pushes: the PR number or the comparison as the user wrote it
 * (branch names, not shas), so a new push finds the earlier ticks and can flag changes.
 */
export function reviewScopeKey(spec: ComparisonSpec): string {
  switch (spec.kind) {
    case 'pr':
      return `pr:${spec.number}`;
    case 'refs':
      return `refs:${spec.base}${spec.mode === 'three-dot' ? '...' : '..'}${spec.head}`;
    case 'commits':
      return `commits:${[...new Set(spec.shas)].sort().join(',')}`;
  }
}

export interface ViewIdentity {
  isFullScope: boolean;
  /** Commits of the shown comparison. */
  commits: readonly string[];
  changeSetId: string;
  /** More than one change set means a per-commit fallback; each commit is its own view. */
  changeSetCount: number;
}

/** Key under which ticks made in a change set of the shown comparison are stored. */
export function reviewViewKey(view: ViewIdentity): string {
  const subset = view.isFullScope ? FULL_VIEW : `commits:${[...view.commits].sort().join(',')}`;
  return view.changeSetCount > 1 ? `${subset}#${view.changeSetId}` : subset;
}

/**
 * Where a tick made in `view` is stored. A tick in a commit subset counts for the full scope
 * only when the file's subset diff equals its full-scope diff (the subset contains every change
 * to the file); otherwise it belongs to that subset view alone.
 */
export function markTarget(view: string, diffHash: string, fullDiffHash: string | null): string {
  return view === FULL_VIEW || diffHash === fullDiffHash ? FULL_VIEW : view;
}

export interface FileReviewInput {
  view: string;
  /** The file's diff hash in `view`. */
  diffHash: string;
  /** The file's diff hash in the full scope; null when the file is not part of it. */
  fullDiffHash: string | null;
  /** Tick stored for `view` itself (subset views only). */
  viewMark: ViewedMark | null;
  fullMark: ViewedMark | null;
  /** GitHub's state of the file in the full PR; null when not synced (or a write is pending). */
  remote: RemoteViewedState | null;
}

export interface FileReviewResult {
  status: FileReviewStatus;
  viewedAt: string | null;
}

/**
 * Review status of one file. A tick whose diff hash differs from the current diff reverts to
 * "changed since viewed". In PR mode GitHub decides viewed / unviewed for the full PR, but a
 * locally recorded hash still flags changes GitHub did not dismiss (conservative: re-review).
 */
export function fileReviewStatus(input: FileReviewInput): FileReviewResult {
  const { view, diffHash, viewMark, fullMark, remote } = input;
  if (view !== FULL_VIEW) {
    if (viewMark) return fromMark(viewMark, diffHash);
    if (diffHash !== input.fullDiffHash) return { status: 'unreviewed', viewedAt: null };
  }
  if (remote === 'dismissed') {
    return { status: 'changed-since-viewed', viewedAt: fullMark?.viewedAt ?? null };
  }
  if (remote === 'unviewed') return { status: 'unreviewed', viewedAt: null };
  if (fullMark) return fromMark(fullMark, diffHash);
  return { status: remote === 'viewed' ? 'viewed' : 'unreviewed', viewedAt: null };
}

function fromMark(mark: ViewedMark, diffHash: string): FileReviewResult {
  return {
    status: mark.diffHash === diffHash ? 'viewed' : 'changed-since-viewed',
    viewedAt: mark.viewedAt,
  };
}

export interface ReviewCount {
  reviewed: number;
  total: number;
}

export interface ReviewCounter extends ReviewCount {
  /** Generated files, counted separately (bulk-markable). */
  generated: ReviewCount;
}

/**
 * The `reviewed N / M` counter. Generated files are excluded from N / M and counted on
 * their own: they are not reviewed line by line, and the counter should reach M when every
 * hand-written change (sources and tests) is viewed. "Changed since viewed" is not reviewed.
 */
export function countReviewed(
  files: Iterable<{ category: FileCategory; status: FileReviewStatus }>,
): ReviewCounter {
  const counter: ReviewCounter = { reviewed: 0, total: 0, generated: { reviewed: 0, total: 0 } };
  for (const file of files) {
    const bucket = file.category === 'generated' ? counter.generated : counter;
    bucket.total++;
    if (file.status === 'viewed') bucket.reviewed++;
  }
  return counter;
}

/** Whether "next unreviewed" (`n`) stops at a file: counted files that are not viewed. */
export function needsReview(file: { category: FileCategory; status: FileReviewStatus }): boolean {
  return file.category !== 'generated' && file.status !== 'viewed';
}
