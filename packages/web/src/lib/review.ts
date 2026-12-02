import type { FileReview, ReviewStateResponse } from '@graph-review/core/protocol';
import { countReviewed, needsReview, type ReviewCounter } from '@graph-review/core/review';
import { sameFile, type ChangeSetGroups, type FileRef } from './file-groups.js';

export function reviewOf(
  review: ReviewStateResponse | null,
  ref: FileRef | null,
): FileReview | null {
  if (!review || !ref) return null;
  return review.changeSets.find((cs) => cs.id === ref.changeSetId)?.files[ref.path] ?? null;
}

/** The state the server is expected to report after a Viewed change, shown until it does. */
export function withViewed(
  review: ReviewStateResponse,
  changeSetId: string,
  paths: readonly string[],
  viewed: boolean,
): ReviewStateResponse {
  const syncing = review.sync.mode === 'github';
  return {
    ...review,
    changeSets: review.changeSets.map((cs) => {
      if (cs.id !== changeSetId) return cs;
      const files = { ...cs.files };
      for (const path of paths) {
        const file = files[path];
        if (!file) continue;
        files[path] = {
          ...file,
          status: viewed ? 'viewed' : 'unreviewed',
          viewedAt: viewed ? new Date().toISOString() : null,
          syncing,
        };
      }
      return { ...cs, files };
    }),
  };
}

export function withSymbolChecked(
  review: ReviewStateResponse,
  ref: FileRef,
  symbolId: string,
  checked: boolean,
): ReviewStateResponse {
  return {
    ...review,
    changeSets: review.changeSets.map((cs) => {
      const file = cs.id === ref.changeSetId ? cs.files[ref.path] : undefined;
      if (!file) return cs;
      const others = file.checkedSymbols.filter((id) => id !== symbolId);
      const checkedSymbols = checked ? [...others, symbolId] : others;
      return { ...cs, files: { ...cs.files, [ref.path]: { ...file, checkedSymbols } } };
    }),
  };
}

/** `reviewed N / M` over all change sets of the comparison (see `countReviewed`). */
export function reviewCounter(
  changeSets: readonly ChangeSetGroups[],
  review: ReviewStateResponse | null,
): ReviewCounter {
  return countReviewed(
    changeSets.flatMap((cs) =>
      cs.groups.flatMap((group) =>
        group.files.map((file) => ({
          category: file.category,
          status: reviewOf(review, { changeSetId: cs.id, path: file.path })?.status ?? 'unreviewed',
        })),
      ),
    ),
  );
}

/** The first file after `current` in `order` (wrapping around) that still needs review. */
export function nextUnreviewed(
  order: readonly FileRef[],
  current: FileRef | null,
  needs: (ref: FileRef) => boolean,
): FileRef | null {
  const start = order.findIndex((ref) => sameFile(ref, current));
  for (let step = 1; step <= order.length; step++) {
    const ref = order[(start + step + order.length) % order.length];
    if (ref && needs(ref)) return ref;
  }
  return null;
}

export { needsReview };
