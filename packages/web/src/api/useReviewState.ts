import type { ReviewStateResponse } from '@graph-review/core/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { withSymbolChecked, withViewed } from '../lib/review.js';
import type { FileRef } from '../lib/file-groups.js';
import { api } from './client.js';
import { subscribeToEvents } from './events.js';

export interface ReviewStateHook {
  review: ReviewStateResponse | null;
  /** Last failed change (already rolled back), until dismissed. */
  error: string | null;
  dismissError(): void;
  setViewed(changeSetId: string, paths: readonly string[], viewed: boolean): void;
  setSymbolChecked(ref: FileRef, symbolId: string, checked: boolean): void;
  /** Refetches GitHub's viewed state. */
  refresh(): void;
}

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * Review state of the current comparison. Changes show at once (optimistic) and roll back
 * with an error when the server rejects them or a GitHub write fails later. `revision`
 * changes (another comparison) refetch.
 */
export function useReviewState(revision: string | null): ReviewStateHook {
  const [review, setReview] = useState<ReviewStateResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reviewRef = useRef(review);

  const accept = useCallback((next: ReviewStateResponse) => {
    setReview((current) => {
      const value = current && current.version > next.version ? current : next;
      reviewRef.current = value;
      return value;
    });
  }, []);
  const replace = useCallback(
    (update: (current: ReviewStateResponse | null) => ReviewStateResponse | null) => {
      setReview((current) => {
        const value = update(current);
        reviewRef.current = value;
        return value;
      });
    },
    [],
  );

  const load = useCallback(() => {
    api('GET /api/review').then(accept, (e: Error) => setError(e.message));
  }, [accept]);

  useEffect(() => {
    if (revision) load();
  }, [revision, load]);

  useEffect(
    () =>
      subscribeToEvents((event) => {
        if (event.type === 'review-changed') accept(event.review);
        if (event.type === 'review-sync-failed') {
          setError(
            `Could not ${event.viewed ? 'mark' : 'unmark'} ${fileName(event.path)} as viewed on GitHub: ${event.message}. Reverted.`,
          );
        }
      }),
    [accept],
  );

  /** Shows `optimistic` now; restores the previous state if the request fails. */
  const mutate = useCallback(
    (optimistic: ReviewStateResponse, request: () => Promise<ReviewStateResponse>) => {
      const previous = reviewRef.current;
      replace(() => optimistic);
      request().then(accept, (e: Error) => {
        replace((current) => (current === optimistic ? previous : current));
        setError(`${e.message}. Reverted.`);
        load();
      });
    },
    [accept, replace, load],
  );

  const setViewed = useCallback(
    (changeSetId: string, paths: readonly string[], viewed: boolean) => {
      const current = reviewRef.current;
      if (!current || paths.length === 0) return;
      mutate(withViewed(current, changeSetId, paths, viewed), () =>
        api('POST /api/review/viewed', {
          body: { changeSet: changeSetId, paths: [...paths], viewed },
        }),
      );
    },
    [mutate],
  );

  const setSymbolChecked = useCallback(
    (ref: FileRef, symbolId: string, checked: boolean) => {
      const current = reviewRef.current;
      if (!current) return;
      mutate(withSymbolChecked(current, ref, symbolId, checked), () =>
        api('POST /api/review/symbols', {
          body: { changeSet: ref.changeSetId, path: ref.path, symbolId, checked },
        }),
      );
    },
    [mutate],
  );

  const refresh = useCallback(() => {
    api('POST /api/review/refresh').then(accept, (e: Error) => setError(e.message));
  }, [accept]);

  const dismissError = useCallback(() => setError(null), []);
  return { review, error, dismissError, setViewed, setSymbolChecked, refresh };
}
