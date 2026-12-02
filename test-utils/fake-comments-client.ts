import type {
  PendingReviewInfo,
  ReviewComment,
  ReviewThread,
  ReviewVerdict,
} from '@graph-review/core';
import { GitHubApiError } from '@graph-review/github';
import type {
  NewThread,
  PullRequestRef,
  RemoteReviewThreads,
  ReviewCommentsClient,
  SubmitReviewInput,
  SubmittedReview,
} from '@graph-review/github';

/** In-memory GitHub PR with review threads; records every write. */
export class FakeCommentsClient implements ReviewCommentsClient {
  viewer = 'me';
  author = 'bob';
  headSha = 'head';
  threads: ReviewThread[] = [];
  pending: PendingReviewInfo | null = null;
  /** The viewer's last submitted review. */
  lastReview: SubmittedReview | null = null;
  /** Pending reviews created through this client. */
  created: PendingReviewInfo[] = [];
  submitted: { reviewId: string | null; verdict: ReviewVerdict; body: string }[] = [];
  prComments: string[] = [];
  fetches = 0;
  /** Thrown by the next write, if set. */
  failNextWrite: Error | null = null;
  /** Lets tests hold a call open to provoke overlaps. */
  gate: Promise<void> = Promise.resolve();
  private seq = 0;

  async fetchThreads(_pr: PullRequestRef): Promise<RemoteReviewThreads> {
    this.fetches++;
    await this.gate;
    return {
      pullRequestId: 'PR_1',
      headSha: this.headSha,
      viewer: this.viewer,
      author: this.author,
      pendingReview: this.pending,
      threads: structuredClone(this.threads),
    };
  }

  async findPendingReview(): Promise<PendingReviewInfo | null> {
    return this.pending;
  }

  async lastSubmittedReview(): Promise<SubmittedReview | null> {
    return this.lastReview;
  }

  async createPendingReview(_pr: PullRequestRef, pullRequestId: string, commitSha: string) {
    this.write();
    if (pullRequestId !== 'PR_1') throw new Error(`unexpected PR ${pullRequestId}`);
    if (this.pending)
      throw new GitHubApiError('User can only have one pending review per pull request', false);
    await this.gate;
    this.pending = { id: `R_${++this.seq}`, commitSha };
    this.created.push(this.pending);
    return this.pending;
  }

  async addThread(_pr: PullRequestRef, reviewId: string, input: NewThread) {
    this.write();
    this.expectPending(reviewId);
    const { anchor } = input;
    const thread: ReviewThread = {
      id: `T_${++this.seq}`,
      path: input.path,
      subject: anchor ? 'line' : 'file',
      side: anchor?.side ?? null,
      line: anchor?.line ?? null,
      startSide: anchor?.startLine !== undefined ? (anchor.startSide ?? anchor.side) : null,
      startLine: anchor?.startLine ?? null,
      originalLine: anchor?.line ?? null,
      originalStartLine: anchor?.startLine ?? null,
      originalCommitSha: this.headSha,
      isResolved: false,
      isOutdated: false,
      resolvedBy: null,
      viewerCanReply: true,
      viewerCanResolve: true,
      viewerCanUnresolve: false,
      comments: [this.draft(input.body)],
    };
    this.threads.push(thread);
    return structuredClone(thread);
  }

  async addReply(_pr: PullRequestRef, reviewId: string, threadId: string, body: string) {
    this.write();
    this.expectPending(reviewId);
    const comment = this.draft(body);
    this.thread(threadId).comments.push(comment);
    return structuredClone(comment);
  }

  async updateComment(_pr: PullRequestRef, commentId: string, body: string) {
    this.write();
    for (const thread of this.threads) {
      const comment = thread.comments.find((c) => c.id === commentId);
      if (comment) {
        Object.assign(comment, { body, bodyHTML: `<p>${body}</p>` });
        return structuredClone(comment);
      }
    }
    throw new Error(`no comment ${commentId}`);
  }

  async deleteComment(_pr: PullRequestRef, commentId: string) {
    this.write();
    for (const thread of this.threads) {
      thread.comments = thread.comments.filter((c) => c.id !== commentId);
    }
    this.threads = this.threads.filter((t) => t.comments.length > 0);
  }

  async setThreadResolved(_pr: PullRequestRef, threadId: string, resolved: boolean) {
    this.write();
    this.thread(threadId).isResolved = resolved;
  }

  async submitReview(_pr: PullRequestRef, input: SubmitReviewInput) {
    this.write();
    if (input.verdict !== 'COMMENT' && this.author === this.viewer) {
      throw new GitHubApiError('Can not approve your own pull request', false);
    }
    if (input.reviewId) this.expectPending(input.reviewId);
    this.submitted.push({ reviewId: input.reviewId, verdict: input.verdict, body: input.body });
    for (const thread of this.threads) {
      for (const c of thread.comments) if (c.state === 'pending') c.state = 'submitted';
    }
    this.pending = null;
    return { url: `https://github.com/o/r/pull/1#review-${this.submitted.length}` };
  }

  async addPullRequestComment(_pr: PullRequestRef, _id: string, body: string) {
    this.write();
    this.prComments.push(body);
    return { url: `https://github.com/o/r/pull/1#issuecomment-${this.prComments.length}` };
  }

  async renderMarkdown(_pr: PullRequestRef, text: string) {
    return `<p>${text}</p>`;
  }

  /** A submitted single-comment thread by someone else on line 2 (RIGHT). */
  seedThread(patch: Partial<ReviewThread> = {}): ReviewThread {
    const id = `T_${++this.seq}`;
    return {
      id,
      path: 'src/a.ts',
      subject: 'line',
      side: 'RIGHT',
      line: 2,
      startSide: null,
      startLine: null,
      originalLine: 2,
      originalStartLine: null,
      originalCommitSha: this.headSha,
      isResolved: false,
      isOutdated: false,
      resolvedBy: null,
      viewerCanReply: true,
      viewerCanResolve: true,
      viewerCanUnresolve: false,
      comments: [this.comment(`${id}_C`)],
      ...patch,
    };
  }

  /** A submitted comment by someone else, for seeding threads. */
  comment(id: string, patch: Partial<ReviewComment> = {}): ReviewComment {
    return {
      id,
      author: 'alice',
      authorAvatarUrl: null,
      body: id,
      bodyHTML: `<p>${id}</p>`,
      createdAt: '2026-01-01T00:00:00Z',
      lastEditedAt: null,
      url: `https://github.com/o/r/pull/1#discussion_${id}`,
      state: 'submitted',
      viewerDidAuthor: false,
      viewerCanUpdate: false,
      viewerCanDelete: false,
      ...patch,
    };
  }

  private draft(body: string): ReviewComment {
    return this.comment(`C_${++this.seq}`, {
      author: this.viewer,
      body,
      bodyHTML: `<p>${body}</p>`,
      state: 'pending',
      viewerDidAuthor: true,
      viewerCanUpdate: true,
      viewerCanDelete: true,
    });
  }

  private write(): void {
    const failure = this.failNextWrite;
    this.failNextWrite = null;
    if (failure) throw failure;
  }

  private expectPending(reviewId: string): void {
    if (this.pending?.id !== reviewId) throw new Error(`review ${reviewId} is not pending`);
  }

  private thread(id: string): ReviewThread {
    const thread = this.threads.find((t) => t.id === id);
    if (!thread) throw new Error(`no thread ${id}`);
    return thread;
  }
}
