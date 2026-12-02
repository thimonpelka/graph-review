import type { FileCommentCounts } from '@graph-review/core/comments';

/** Open threads (and the viewer's drafts) of a file, for cards and file rows. */
export function CommentBadge({ counts }: { counts: FileCommentCounts | undefined }) {
  if (!counts || (counts.open === 0 && counts.drafts === 0)) return null;
  const title = [
    counts.open > 0 && `${counts.open} open thread${counts.open === 1 ? '' : 's'}`,
    counts.drafts > 0 && `${counts.drafts} draft comment${counts.drafts === 1 ? '' : 's'} of yours`,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <span className="comment-badge" title={title}>
      <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
        <path
          fill="currentColor"
          d="M2 2.5A1.5 1.5 0 0 1 3.5 1h9A1.5 1.5 0 0 1 14 2.5v7a1.5 1.5 0 0 1-1.5 1.5H7l-3.2 2.8A.5.5 0 0 1 3 13.4V11h0a1.5 1.5 0 0 1-1-1.5z"
        />
      </svg>
      {counts.open > 0 && counts.open}
      {counts.drafts > 0 && <span className="comment-badge__drafts">✎{counts.drafts}</span>}
    </span>
  );
}
