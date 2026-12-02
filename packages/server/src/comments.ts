import type {
  AddReplyRequest,
  AddThreadRequest,
  CommentsStateResponse,
  Comparison,
  FileDiff,
  PendingReviewInfo,
  ResolveThreadRequest,
  ReviewComment,
  ReviewSyncStatus,
  ReviewThread,
  SubmitReviewRequest,
} from '@graph-review/core';
import { lineAnchorError, permalink, permalinkCommentBody } from '@graph-review/core';
import type {
  PullRequestRef,
  RemoteReviewThreads,
  ReviewCommentsClient,
} from '@graph-review/github';
import { BadRequestError, NotFoundError } from './errors.js';

export interface CommentsTrackerOptions {
  client: ReviewCommentsClient;
  pr: PullRequestRef;
  /** The full PR comparison: anchors are validated against its diff, comments use its head. */
  scope: Comparison;
  /** Shown to the UI; the client itself rejects writes. */
  readOnly: boolean;
  /** Background refetch period; null disables it. */
  refreshIntervalMs: number | null;
  onChange(): void;
}

/** The part of the comments state that does not depend on the session. */
export type CommentsState = Omit<CommentsStateResponse, 'version' | 'unavailable'>;

/**
 * Review threads of one PR plus the viewer's pending review. Reads are refetched on demand and
 * periodically; writes go to GitHub one at a time (so the pending review is created only
 * once), and their results are merged locally right away. Write errors reject; nothing is
 * retried behind the user's back, because a timed-out write may still have been applied.
 */
export class CommentsTracker {
  private status: ReviewSyncStatus = 'loading';
  private error: string | null = null;
  private fetchedAt: string | null = null;
  private remote: RemoteReviewThreads | null = null;
  private fetching: Promise<void> | null = null;
  private writes: Promise<unknown> = Promise.resolve();
  /** Bumped by every applied write; a fetch that overlaps a write is stale. */
  private writeSeq = 0;
  private readonly timer: ReturnType<typeof setInterval> | null;
  private readonly files: ReadonlyMap<string, FileDiff>;

  constructor(private readonly options: CommentsTrackerOptions) {
    const [only, ...rest] = options.scope.changeSets;
    this.files = new Map(only && rest.length === 0 ? only.files.map((f) => [f.path, f]) : []);
    this.timer =
      options.refreshIntervalMs === null
        ? null
        : setInterval(() => void this.refresh(), options.refreshIntervalMs);
    this.timer?.unref();
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
  }

  state(): CommentsState {
    const { pr, scope, readOnly } = this.options;
    return {
      readOnly,
      status: this.status,
      error: this.error,
      fetchedAt: this.fetchedAt,
      viewer: this.remote?.viewer ?? null,
      pullRequestAuthor: this.remote?.author ?? null,
      repository: { host: pr.host, owner: pr.owner, name: pr.name },
      headSha: scope.headSha,
      remoteHeadSha: this.remote?.headSha ?? null,
      pendingReview: this.remote?.pendingReview ?? null,
      threads: this.remote?.threads ?? [],
    };
  }

  /** Refetches threads; concurrent calls share one request. Never rejects. */
  refresh(): Promise<void> {
    this.fetching ??= this.fetch().finally(() => {
      this.fetching = null;
    });
    return this.fetching;
  }

  /** Settles pending traffic (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.fetching) await this.fetching;
    await this.writes.catch(() => undefined);
  }

  addThread(request: AddThreadRequest): Promise<void> {
    const file = this.files.get(request.path);
    if (!file) throw new NotFoundError(`${request.path} is not part of the pull request`);
    if (request.anchor) {
      const problem = lineAnchorError(file, request.anchor);
      if (problem) throw new BadRequestError(problem);
    } else if (file.status === 'deleted' && file.hunks.length === 0) {
      throw new BadRequestError('this file cannot take comments');
    }
    const body = requireBody(request.body);
    return this.write(async (remote) => {
      const review = await this.ensurePendingReview(remote);
      const thread = await this.options.client.addThread(this.options.pr, review.id, {
        path: request.path,
        body,
        anchor: request.anchor,
      });
      remote.threads = [...remote.threads, thread];
    });
  }

  addReply(request: AddReplyRequest): Promise<void> {
    const body = requireBody(request.body);
    return this.write(async (remote) => {
      const thread = this.thread(remote, request.threadId);
      if (!thread.viewerCanReply) throw new BadRequestError('you cannot reply to this thread');
      const review = await this.ensurePendingReview(remote);
      const comment = await this.options.client.addReply(
        this.options.pr,
        review.id,
        thread.id,
        body,
      );
      this.updateThread(remote, thread.id, (t) => ({ ...t, comments: [...t.comments, comment] }));
    });
  }

  updateComment(commentId: string, text: string): Promise<void> {
    const body = requireBody(text);
    return this.write(async (remote) => {
      const { thread } = this.draft(remote, commentId, 'viewerCanUpdate');
      const updated = await this.options.client.updateComment(this.options.pr, commentId, body);
      this.updateThread(remote, thread.id, (t) => ({
        ...t,
        comments: t.comments.map((c) => (c.id === commentId ? updated : c)),
      }));
    });
  }

  deleteComment(commentId: string): Promise<void> {
    return this.write(async (remote) => {
      const { thread } = this.draft(remote, commentId, 'viewerCanDelete');
      await this.options.client.deleteComment(this.options.pr, commentId);
      const comments = thread.comments.filter((c) => c.id !== commentId);
      remote.threads =
        comments.length === 0
          ? remote.threads.filter((t) => t.id !== thread.id)
          : remote.threads.map((t) => (t.id === thread.id ? { ...t, comments } : t));
    });
  }

  setResolved(request: ResolveThreadRequest): Promise<void> {
    return this.write(async (remote) => {
      const thread = this.thread(remote, request.threadId);
      const allowed = request.resolved ? thread.viewerCanResolve : thread.viewerCanUnresolve;
      if (!allowed) {
        throw new BadRequestError(
          `you cannot ${request.resolved ? 'resolve' : 'unresolve'} this thread`,
        );
      }
      await this.options.client.setThreadResolved(this.options.pr, thread.id, request.resolved);
      this.updateThread(remote, thread.id, (t) => ({
        ...t,
        isResolved: request.resolved,
        resolvedBy: request.resolved ? remote.viewer : null,
        viewerCanResolve: !request.resolved,
        viewerCanUnresolve: request.resolved,
      }));
    });
  }

  /** Submits the pending review (or a new one without inline comments); returns its URL. */
  submit(request: SubmitReviewRequest): Promise<string | null> {
    return this.write(async (remote) => {
      const { client, pr, scope } = this.options;
      const review = remote.pendingReview ?? (await client.findPendingReview(pr));
      if (!review && request.verdict !== 'APPROVE' && !request.body.trim()) {
        throw new BadRequestError('write a summary or add comments before submitting');
      }
      const { url } = await client.submitReview(pr, {
        pullRequestId: remote.pullRequestId,
        reviewId: review?.id ?? null,
        commitSha: scope.headSha,
        verdict: request.verdict,
        body: request.body,
      });
      remote.pendingReview = null;
      remote.threads = remote.threads.map((t) => ({
        ...t,
        comments: t.comments.map(submitted),
      }));
      void this.refresh();
      return url;
    });
  }

  /** Posts a top-level PR comment that links `lines` of `path` at `sha`; returns its URL. */
  postWithPermalink(
    sha: string,
    path: string,
    lines: { start: number; end: number } | undefined,
    text: string,
  ): Promise<string | null> {
    const body = requireBody(text);
    return this.write(async (remote) => {
      const link = permalink(this.options.pr, sha, path, lines);
      const { url } = await this.options.client.addPullRequestComment(
        this.options.pr,
        remote.pullRequestId,
        permalinkCommentBody(link, body),
      );
      return url;
    });
  }

  renderMarkdown(text: string): Promise<string> {
    return this.options.client.renderMarkdown(this.options.pr, text);
  }

  private async fetch(): Promise<void> {
    this.status = 'loading';
    this.options.onChange();
    const seq = this.writeSeq;
    try {
      const remote = await this.options.client.fetchThreads(this.options.pr);
      if (seq === this.writeSeq) {
        this.remote = remote;
        this.fetchedAt = new Date().toISOString();
      }
      this.status = 'ok';
      this.error = null;
    } catch (error) {
      this.status = 'error';
      this.error = (error as Error).message;
    }
    this.options.onChange();
  }

  /** Runs `action` after earlier writes on a copy of the remote state, then publishes it. */
  private write<T>(action: (remote: RemoteReviewThreads) => Promise<T>): Promise<T> {
    if (this.options.readOnly) {
      return Promise.reject(new BadRequestError('GitHub writes are disabled (--read-only-github)'));
    }
    const run = this.writes.then(async () => {
      if (!this.remote) await this.refresh();
      if (!this.remote) throw new BadRequestError(this.error ?? 'pull request not loaded');
      const draft: RemoteReviewThreads = { ...this.remote };
      const publish = () => {
        this.remote = draft;
        this.writeSeq++;
        this.options.onChange();
      };
      try {
        const result = await action(draft);
        publish();
        return result;
      } catch (error) {
        // Keep partial progress (a pending review created before a failing comment is real)
        // and resync, e.g. when the cached pending review was submitted on github.com.
        if (error instanceof NotFoundError || error instanceof BadRequestError) throw error;
        draft.pendingReview = null;
        publish();
        void this.refresh();
        throw error;
      }
    });
    this.writes = run.catch(() => undefined);
    return run;
  }

  /** GitHub allows one pending review per user and PR: reuse it, or create it lazily. */
  private async ensurePendingReview(remote: RemoteReviewThreads): Promise<PendingReviewInfo> {
    if (remote.pendingReview) return remote.pendingReview;
    const { client, pr, scope } = this.options;
    remote.pendingReview =
      (await client.findPendingReview(pr)) ??
      (await client.createPendingReview(pr, remote.pullRequestId, scope.headSha));
    return remote.pendingReview;
  }

  private thread(remote: RemoteReviewThreads, id: string): ReviewThread {
    const thread = remote.threads.find((t) => t.id === id);
    if (!thread) throw new NotFoundError(`unknown thread ${id}; refresh and try again`);
    return thread;
  }

  /** Only the viewer's own unsubmitted comments may be changed from here. */
  private draft(
    remote: RemoteReviewThreads,
    commentId: string,
    permission: 'viewerCanUpdate' | 'viewerCanDelete',
  ): { thread: ReviewThread; comment: ReviewComment } {
    for (const thread of remote.threads) {
      const comment = thread.comments.find((c) => c.id === commentId);
      if (!comment) continue;
      if (comment.state !== 'pending' || !comment.viewerDidAuthor || !comment[permission]) {
        throw new BadRequestError('only your draft comments can be changed here');
      }
      return { thread, comment };
    }
    throw new NotFoundError(`unknown comment ${commentId}; refresh and try again`);
  }

  private updateThread(
    remote: RemoteReviewThreads,
    id: string,
    update: (thread: ReviewThread) => ReviewThread,
  ): void {
    remote.threads = remote.threads.map((t) => (t.id === id ? update(t) : t));
  }
}

function requireBody(text: string): string {
  const body = text.trim();
  if (!body) throw new BadRequestError('the comment is empty');
  return body;
}

function submitted(comment: ReviewComment): ReviewComment {
  return comment.state === 'pending' && comment.viewerDidAuthor
    ? { ...comment, state: 'submitted' }
    : comment;
}
