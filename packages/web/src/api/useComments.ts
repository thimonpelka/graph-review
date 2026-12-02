import type {
  AddReplyRequest,
  AddThreadRequest,
  CommentsStateResponse,
  PullRequestCommentRequest,
  ResolveThreadRequest,
  SubmitReviewRequest,
} from '@graph-review/core/protocol';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './client.js';
import { subscribeToEvents } from './events.js';

export interface CommentActions {
  /** Refetches threads from GitHub. */
  refresh(): void;
  addThread(request: AddThreadRequest): Promise<void>;
  addReply(request: AddReplyRequest): Promise<void>;
  updateComment(commentId: string, body: string): Promise<void>;
  deleteComment(commentId: string): Promise<void>;
  setResolved(request: ResolveThreadRequest): Promise<void>;
  /** Resolves to the review's URL. */
  submit(request: SubmitReviewRequest): Promise<string | null>;
  /** Resolves to the posted comment's URL. */
  postPermalink(request: PullRequestCommentRequest): Promise<string | null>;
  preview(text: string): Promise<string>;
}

export interface CommentsHook {
  comments: CommentsStateResponse | null;
  /** The state could not be loaded. Write errors reject instead, so editors can show them. */
  loadError: string | null;
  actions: CommentActions;
}

/**
 * Review threads and the pending review, kept current by push events (refreshes every 60 s on
 * the server). `revision` changes (another comparison) refetch.
 */
export function useComments(revision: string | null): CommentsHook {
  const [comments, setComments] = useState<CommentsStateResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const accept = useCallback((next: CommentsStateResponse) => {
    setComments((current) => {
      if (current && current.version > next.version) return current;
      // Periodic refreshes mostly change nothing; keep the threads identical so open editors
      // and the diff's inline rows are not re-rendered.
      const same = current && JSON.stringify(current.threads) === JSON.stringify(next.threads);
      return same ? { ...next, threads: current.threads } : next;
    });
    setLoadError(null);
  }, []);

  useEffect(() => {
    if (!revision) return;
    api('GET /api/comments').then(accept, (e: Error) => setLoadError(e.message));
  }, [revision, accept]);

  useEffect(
    () =>
      subscribeToEvents((event) => {
        if (event.type === 'comments-changed') accept(event.comments);
      }),
    [accept],
  );

  const actions = useMemo<CommentActions>(
    () => ({
      refresh: () => {
        api('POST /api/comments/refresh').then(accept, (e: Error) => setLoadError(e.message));
      },
      addThread: async (body) => accept(await api('POST /api/comments/threads', { body })),
      addReply: async (body) => accept(await api('POST /api/comments/replies', { body })),
      updateComment: async (commentId, text) =>
        accept(await api('POST /api/comments/update', { body: { commentId, body: text } })),
      deleteComment: async (commentId) =>
        accept(await api('POST /api/comments/delete', { body: { commentId } })),
      setResolved: async (body) => accept(await api('POST /api/comments/resolve', { body })),
      submit: async (body) => {
        const result = await api('POST /api/comments/submit', { body });
        accept(result.comments);
        return result.url;
      },
      postPermalink: async (body) => {
        const result = await api('POST /api/comments/pr-comment', { body });
        accept(result.comments);
        return result.url;
      },
      preview: async (text) => (await api('POST /api/comments/preview', { body: { text } })).html,
    }),
    [accept],
  );

  return { comments, loadError, actions };
}
