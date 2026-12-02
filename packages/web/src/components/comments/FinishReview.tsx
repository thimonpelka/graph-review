import type { ReviewVerdict } from '@graph-review/core/comments';
import { useEffect, useState } from 'react';
import { useAction } from '../../keymap/KeymapProvider.js';
import { draftCommentCount, unsentDrafts } from '../../lib/comments.js';
import { draftKey } from '../../lib/drafts.js';
import { CommentEditor } from './CommentEditor.js';
import { useCommentsUi } from './CommentsContext.js';

const VERDICTS: { value: ReviewVerdict; label: string; description: string }[] = [
  {
    value: 'COMMENT',
    label: 'Comment',
    description: 'General feedback without explicit approval.',
  },
  { value: 'APPROVE', label: 'Approve', description: 'Approve merging these changes.' },
  {
    value: 'REQUEST_CHANGES',
    label: 'Request changes',
    description: 'Feedback that must be addressed before merging.',
  },
];

const SUMMARY_KEY = draftKey({ kind: 'summary' });

/** Submits the pending review (or a review without inline comments) to GitHub. */
export function FinishReview({ onClose }: { onClose(): void }) {
  const { comments, actions, drafts, draftMap, blocker, notify } = useCommentsUi();
  const [verdict, setVerdict] = useState<ReviewVerdict>('COMMENT');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useAction('finish.close', onClose);

  useEffect(() => {
    drafts.open({ kind: 'summary' });
  }, [drafts]);

  const count = draftCommentCount(comments);
  const unsent = unsentDrafts(draftMap.values());
  const ownPullRequest = !!comments?.viewer && comments.viewer === comments.pullRequestAuthor;
  const body = draftMap.get(SUMMARY_KEY)?.body ?? '';
  const pending = comments?.pendingReview;

  const submit = async (text: string) => {
    if (verdict === 'COMMENT' && count === 0 && !text.trim()) {
      const message = 'Write a summary or add comments before submitting a comment review.';
      setError(message);
      throw new Error(message);
    }
    setBusy(true);
    setError(null);
    try {
      const url = await actions.submit({ verdict, body: text });
      notify('Review submitted', url);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      throw e;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="help-backdrop" onMouseDown={onClose}>
      <div
        className="finish-review"
        role="dialog"
        aria-label="Finish review"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2>Finish your review</h2>
        <p className="muted">
          {count === 0
            ? 'No draft comments; the review consists of the summary and verdict.'
            : `${count} draft comment${count === 1 ? '' : 's'} will be published with this review.`}
        </p>
        {unsent.length > 0 && (
          <div className="banner banner--warning">
            {unsent.length} comment{unsent.length === 1 ? ' is' : 's are'} typed but not added to
            the review yet; they stay local and are not submitted.
          </div>
        )}
        {pending && comments?.headSha && pending.commitSha !== comments.headSha && (
          <div className="banner banner--warning">
            Your pending review was started at commit {pending.commitSha.slice(0, 8)}, not at the
            reviewed head {comments.headSha.slice(0, 8)}.
          </div>
        )}
        <CommentEditor
          draftKey={SUMMARY_KEY}
          submitLabel="Submit review"
          placeholder="Summary (optional for Approve and with draft comments)"
          bare
          allowEmpty
          onSubmit={submit}
        />
        <fieldset className="finish-review__verdicts">
          {VERDICTS.map((option) => {
            const blocked = ownPullRequest && option.value !== 'COMMENT';
            return (
              <label
                key={option.value}
                className={blocked ? 'is-disabled' : ''}
                title={blocked ? 'GitHub does not allow this on your own pull request' : undefined}
              >
                <input
                  type="radio"
                  name="verdict"
                  value={option.value}
                  checked={verdict === option.value}
                  disabled={blocked}
                  onChange={() => setVerdict(option.value)}
                />
                <span>
                  <strong>{option.label}</strong>
                  <span className="muted"> {option.description}</span>
                </span>
              </label>
            );
          })}
          {ownPullRequest && (
            <div className="muted">This is your pull request: you can only comment.</div>
          )}
        </fieldset>
        {error && (
          <div className="comment-editor__error" role="alert">
            {error}
          </div>
        )}
        <div className="finish-review__actions">
          <span className="muted">Ctrl+Enter submits · Esc closes</span>
          <button type="button" className="button" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="button button--primary"
            disabled={busy || !!blocker}
            title={blocker ?? undefined}
            onClick={() =>
              submit(body.trim()).then(
                () => drafts.discard(SUMMARY_KEY),
                () => undefined,
              )
            }
          >
            {busy ? 'Submitting…' : 'Submit review'}
          </button>
        </div>
      </div>
    </div>
  );
}
