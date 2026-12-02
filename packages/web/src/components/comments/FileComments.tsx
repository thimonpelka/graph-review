import { useState } from 'react';
import type { FileThreads } from '../../lib/comments.js';
import { useCommentsUi } from './CommentsContext.js';
import { NewCommentEditor, ThreadCard } from './Threads.js';

export interface FileCommentsProps {
  threads: FileThreads;
  /** Why line threads are listed here instead of at their lines; null when they are inline. */
  notInlineReason: string | null;
  /** Offer "Comment on file" (the file is changed by the PR). */
  canCommentOnFile: boolean;
  onCommentOnFile(): void;
}

/** Above the diff: file-level threads, threads that cannot be placed, outdated ones, drafts. */
export function FileComments({
  threads,
  notInlineReason,
  canCommentOnFile,
  onCommentOnFile,
}: FileCommentsProps) {
  const { comments, draftMap, blocker } = useCommentsUi();
  const [showOutdated, setShowOutdated] = useState(false);
  if (!comments || comments.unavailable) return null;
  const { listed, outdated, listedDrafts } = threads;
  const inlineCount = [...threads.inline.LEFT.values(), ...threads.inline.RIGHT.values()].reduce(
    (sum, items) => sum + items.threads.length,
    0,
  );
  const empty = inlineCount + listed.length + outdated.length + listedDrafts.length === 0;
  if (empty && !canCommentOnFile) return null;
  const open = [...listed, ...outdated].filter((t) => !t.isResolved).length;
  return (
    <section className="file-comments comment-ui" aria-label="Comments">
      <div className="file-comments__bar">
        <span>
          {inlineCount + listed.length + outdated.length} threads
          {open > 0 && <span className="muted"> · {open} open above</span>}
        </span>
        {notInlineReason && listed.length > 0 && (
          <span className="muted" title={notInlineReason}>
            · listed here: {notInlineReason}
          </span>
        )}
        <span className="spacer" />
        {canCommentOnFile && (
          <button
            type="button"
            className="link-button"
            disabled={!!blocker}
            title={blocker ?? 'Comment on the whole file (c without a selected line)'}
            onClick={onCommentOnFile}
          >
            Comment on file
          </button>
        )}
      </div>
      {listedDrafts.map((draft) => {
        const live = draftMap.get(draft.key);
        return live ? <NewCommentEditor key={draft.key} draft={live} /> : null;
      })}
      {listed.map((thread) => (
        <ThreadCard key={thread.id} thread={thread} showLocation />
      ))}
      {outdated.length > 0 && (
        <div className="file-comments__outdated">
          <button
            type="button"
            className="link-button"
            aria-expanded={showOutdated}
            onClick={() => setShowOutdated(!showOutdated)}
          >
            {showOutdated ? '▾' : '▸'} Outdated ({outdated.length})
          </button>
          {showOutdated &&
            outdated.map((thread) => <ThreadCard key={thread.id} thread={thread} showLocation />)}
        </div>
      )}
    </section>
  );
}
