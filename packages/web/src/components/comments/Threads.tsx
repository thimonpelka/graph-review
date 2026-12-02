import type { ReviewComment, ReviewThread } from '@graph-review/core/comments';
import { useState } from 'react';
import { anchorLabel, threadLabel, type LineItems } from '../../lib/comments.js';
import { draftKey, type Draft } from '../../lib/drafts.js';
import { CommentEditor } from './CommentEditor.js';
import { useCommentsUi } from './CommentsContext.js';
import { GitHubHtml } from './GitHubHtml.js';

function timeAgo(iso: string): string {
  const seconds = (Date.now() - new Date(iso).getTime()) / 1000;
  if (seconds < 60) return 'just now';
  const units: [number, string][] = [
    [60, 'minute'],
    [3600, 'hour'],
    [86_400, 'day'],
    [2_592_000, 'month'],
    [31_536_000, 'year'],
  ];
  let label = '';
  for (const [size, unit] of units) {
    if (seconds < size) break;
    const n = Math.floor(seconds / size);
    label = `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  }
  return label;
}

function CommentItem({ thread, comment }: { thread: ReviewThread; comment: ReviewComment }) {
  const { drafts, draftMap, actions } = useCommentsUi();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editKey = draftKey({ kind: 'edit', path: thread.path, commentId: comment.id });
  const editing = draftMap.has(editKey);
  const pending = comment.state === 'pending';
  const own = pending && comment.viewerDidAuthor;
  const remove = () =>
    actions.deleteComment(comment.id).catch((e: Error) => {
      setError(e.message);
      setConfirmDelete(false);
    });
  return (
    <div className={`comment${pending ? ' is-pending' : ''}`}>
      <div className="comment__meta">
        {comment.authorAvatarUrl && (
          <img className="comment__avatar" src={comment.authorAvatarUrl} alt="" />
        )}
        <strong>{comment.author ?? 'ghost'}</strong>
        <a
          className="muted"
          href={pending ? undefined : comment.url}
          target="_blank"
          rel="noreferrer"
          title={new Date(comment.createdAt).toLocaleString()}
        >
          {timeAgo(comment.createdAt)}
        </a>
        {comment.lastEditedAt && <span className="muted">· edited</span>}
        {pending && (
          <span
            className="chip chip--draft"
            title="Part of your pending review, visible only to you"
          >
            Draft
          </span>
        )}
        <span className="spacer" />
        {own && !editing && comment.viewerCanUpdate && (
          <button
            type="button"
            className="link-button"
            onClick={() =>
              drafts.open({ kind: 'edit', path: thread.path, commentId: comment.id }, comment.body)
            }
          >
            Edit
          </button>
        )}
        {own &&
          comment.viewerCanDelete &&
          (confirmDelete ? (
            <>
              <span className="muted">Delete draft?</span>
              <button type="button" className="link-button danger" onClick={() => void remove()}>
                Delete
              </button>
              <button type="button" className="link-button" onClick={() => setConfirmDelete(false)}>
                Keep
              </button>
            </>
          ) : (
            <button type="button" className="link-button" onClick={() => setConfirmDelete(true)}>
              Delete
            </button>
          ))}
      </div>
      {editing ? (
        <CommentEditor
          draftKey={editKey}
          submitLabel="Update comment"
          onSubmit={(body) => actions.updateComment(comment.id, body)}
        />
      ) : (
        <GitHubHtml html={comment.bodyHTML} />
      )}
      {error && <div className="comment-editor__error">{error}</div>}
    </div>
  );
}

export function ThreadCard({
  thread,
  showLocation,
}: {
  thread: ReviewThread;
  /** Show where the thread is (when it is not placed at its line). */
  showLocation?: boolean;
}) {
  const { drafts, draftMap, actions, blocker } = useCommentsUi();
  const [expanded, setExpanded] = useState(!thread.isResolved);
  const [error, setError] = useState<string | null>(null);
  const replyTarget = { kind: 'reply', path: thread.path, threadId: thread.id } as const;
  const replyKey = draftKey(replyTarget);
  const resolve = (resolved: boolean) => {
    setError(null);
    actions.setResolved({ threadId: thread.id, resolved }).then(
      () => setExpanded(!resolved),
      (e: Error) => setError(e.message),
    );
  };
  const first = thread.comments[0];
  return (
    <div
      className={`thread comment-ui${thread.isResolved ? ' is-resolved' : ''}${thread.isOutdated ? ' is-outdated' : ''}`}
    >
      <button
        type="button"
        className="thread__header"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <span className="thread__chevron">{expanded ? '▾' : '▸'}</span>
        {showLocation && <span className="thread__location">{threadLabel(thread)}</span>}
        {thread.isResolved && (
          <span className="chip chip--resolved">
            resolved{thread.resolvedBy ? ` by ${thread.resolvedBy}` : ''}
          </span>
        )}
        {thread.isOutdated && <span className="chip chip--outdated">outdated</span>}
        {!expanded && first && (
          <span className="thread__summary">
            <strong>{first.author}</strong> {first.body.replace(/\s+/g, ' ').slice(0, 120)}
          </span>
        )}
        <span className="spacer" />
        <span className="muted">
          {thread.comments.length} comment{thread.comments.length === 1 ? '' : 's'}
        </span>
      </button>
      {expanded && (
        <>
          {thread.comments.map((comment) => (
            <CommentItem key={comment.id} thread={thread} comment={comment} />
          ))}
          {draftMap.has(replyKey) ? (
            <CommentEditor
              draftKey={replyKey}
              submitLabel="Add reply to review"
              placeholder="Reply (added to your pending review)"
              onSubmit={(body) => actions.addReply({ threadId: thread.id, body })}
            />
          ) : (
            <div className="thread__actions">
              {thread.viewerCanReply && (
                <button
                  type="button"
                  className="thread__reply"
                  disabled={!!blocker}
                  title={blocker ?? 'Reply; the reply is added to your pending review'}
                  onClick={() => drafts.open(replyTarget)}
                >
                  Reply…
                </button>
              )}
              {thread.viewerCanResolve && !thread.isResolved && (
                <button
                  type="button"
                  className="button"
                  disabled={!!blocker}
                  title={blocker ?? undefined}
                  onClick={() => resolve(true)}
                >
                  Resolve
                </button>
              )}
              {thread.viewerCanUnresolve && thread.isResolved && (
                <button
                  type="button"
                  className="button"
                  disabled={!!blocker}
                  title={blocker ?? undefined}
                  onClick={() => resolve(false)}
                >
                  Unresolve
                </button>
              )}
            </div>
          )}
          {error && <div className="comment-editor__error">{error}</div>}
        </>
      )}
    </div>
  );
}

/** Editor of a new thread or a permalink comment, by draft key. */
export function NewCommentEditor({ draft }: { draft: Draft }) {
  const { actions, notify } = useCommentsUi();
  const { target } = draft;
  if (target.kind === 'thread') {
    return (
      <div className="new-comment comment-ui">
        <div className="new-comment__title">
          New comment on {anchorLabel(target.anchor)}
          <span className="muted"> · added to your pending review</span>
        </div>
        <CommentEditor
          draftKey={draft.key}
          submitLabel={target.anchor ? 'Add review comment' : 'Add file comment'}
          onSubmit={(body) => actions.addThread({ path: target.path, body, anchor: target.anchor })}
        />
      </div>
    );
  }
  if (target.kind !== 'permalink') return null;
  const { lines, side } = target.reference;
  const where = lines
    ? lines.start === lines.end
      ? `line ${lines.start}`
      : `lines ${lines.start}–${lines.end}`
    : 'this file';
  return (
    <div className="new-comment new-comment--public comment-ui">
      <div className="new-comment__title">
        PR comment on {where}
        {side === 'base' ? ' (base version)' : ''}
        <span className="muted"> · outside the diff, so it cannot be a review comment</span>
      </div>
      <CommentEditor
        draftKey={draft.key}
        submitLabel="Post PR comment…"
        confirm="Posts immediately and is visible to everyone. Continue?"
        note={
          <>
            Posted at once as a top-level PR comment (not a draft), with a permalink to the code at
            this commit.
          </>
        }
        onSubmit={async (body) => {
          const url = await actions.postPermalink({ body, reference: target.reference });
          notify('PR comment posted', url);
        }}
      />
    </div>
  );
}

/** Threads and new-comment editors at one diff line. */
export function LineComments({ items }: { items: LineItems }) {
  const { draftMap } = useCommentsUi();
  return (
    <div className="line-comments">
      {items.threads.map((thread) => (
        <ThreadCard key={thread.id} thread={thread} />
      ))}
      {items.drafts.map((draft) => {
        const live = draftMap.get(draft.key);
        return live ? <NewCommentEditor key={draft.key} draft={live} /> : null;
      })}
    </div>
  );
}
