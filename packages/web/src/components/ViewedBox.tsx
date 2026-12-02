import type { FileReview } from '@graph-review/core/protocol';

/** Viewed checkbox of a file; "changed since viewed" shows unchecked with a badge elsewhere. */
export function ViewedBox({
  review,
  onChange,
}: {
  review: FileReview | null;
  onChange(viewed: boolean): void;
}) {
  return (
    <input
      type="checkbox"
      className="viewed-box"
      checked={review?.status === 'viewed'}
      disabled={!review}
      aria-label="Viewed"
      title={review?.syncing ? 'Viewed (saving to GitHub…)' : 'Viewed (v)'}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => onChange(event.target.checked)}
    />
  );
}

export function ChangedBadge() {
  return (
    <span className="review-badge" title="The diff changed since this file was marked as viewed">
      changed
    </span>
  );
}
