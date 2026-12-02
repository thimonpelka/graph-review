import type {
  DiffSide,
  LineAnchor,
  PendingReviewInfo,
  ReviewComment,
  ReviewThread,
  ReviewVerdict,
} from '@graph-review/core';
import { GhError } from './gh.js';
import { GitHubApiError, GitHubGraphQL, type GraphQLClientOptions } from './graphql.js';
import type { PullRequestRef } from './viewed-state.js';

export interface RemoteReviewThreads {
  /** GraphQL node id of the pull request, needed for writes. */
  pullRequestId: string;
  headSha: string;
  viewer: string;
  author: string | null;
  pendingReview: PendingReviewInfo | null;
  threads: ReviewThread[];
}

/** A review the viewer submitted (comment, approval, change request or a dismissed one). */
export interface SubmittedReview {
  /** The PR head the review was made on. */
  commitSha: string;
  submittedAt: string;
}

export interface NewThread {
  path: string;
  body: string;
  /** Null comments on the whole file. */
  anchor: LineAnchor | null;
}

export interface SubmitReviewInput {
  pullRequestId: string;
  /** The pending review to submit; null files a new review without inline comments. */
  reviewId: string | null;
  commitSha: string;
  verdict: ReviewVerdict;
  body: string;
}

/**
 * Review threads, pending reviews and PR comments of the authenticated user; faked in tests.
 * Every method takes the PR so the client can talk to the right GitHub host.
 */
export interface ReviewCommentsClient {
  fetchThreads(pr: PullRequestRef): Promise<RemoteReviewThreads>;
  /** The viewer's pending review (GitHub allows one per user and PR). */
  findPendingReview(pr: PullRequestRef): Promise<PendingReviewInfo | null>;
  /** The viewer's most recently submitted review of the PR; null when there is none. */
  lastSubmittedReview(pr: PullRequestRef): Promise<SubmittedReview | null>;
  createPendingReview(
    pr: PullRequestRef,
    pullRequestId: string,
    commitSha: string,
  ): Promise<PendingReviewInfo>;
  addThread(pr: PullRequestRef, reviewId: string, thread: NewThread): Promise<ReviewThread>;
  addReply(
    pr: PullRequestRef,
    reviewId: string,
    threadId: string,
    body: string,
  ): Promise<ReviewComment>;
  updateComment(pr: PullRequestRef, commentId: string, body: string): Promise<ReviewComment>;
  deleteComment(pr: PullRequestRef, commentId: string): Promise<void>;
  setThreadResolved(pr: PullRequestRef, threadId: string, resolved: boolean): Promise<void>;
  submitReview(pr: PullRequestRef, input: SubmitReviewInput): Promise<{ url: string | null }>;
  /** Top-level PR comment; visible at once. */
  addPullRequestComment(
    pr: PullRequestRef,
    pullRequestId: string,
    body: string,
  ): Promise<{ url: string | null }>;
  /** Renders Markdown like GitHub does in the PR's repository (read-only). */
  renderMarkdown(pr: PullRequestRef, text: string): Promise<string>;
}

const COMMENT_FIELDS = `fragment CommentFields on PullRequestReviewComment {
  id body bodyHTML createdAt lastEditedAt url state viewerDidAuthor viewerCanUpdate viewerCanDelete
  author { login avatarUrl(size: 48) }
  originalCommit { oid }
}`;

const THREAD_FIELDS = `fragment ThreadFields on PullRequestReviewThread {
  id path subjectType isResolved isOutdated diffSide line startDiffSide startLine
  originalLine originalStartLine viewerCanReply viewerCanResolve viewerCanUnresolve
  resolvedBy { login }
  comments(first: 50) { pageInfo { hasNextPage endCursor } nodes { ...CommentFields } }
}
${COMMENT_FIELDS}`;

const PENDING_REVIEWS = `reviews(states: [PENDING], first: 10) {
  nodes { id viewerDidAuthor commit { oid } }
}`;

const THREADS_QUERY = `query ($owner: String!, $name: String!, $number: Int!, $after: String) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id headRefOid author { login }
      ${PENDING_REVIEWS}
      reviewThreads(first: 50, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { ...ThreadFields }
      }
    }
  }
}
${THREAD_FIELDS}`;

const MORE_COMMENTS_QUERY = `query ($id: ID!, $after: String) {
  node(id: $id) {
    ... on PullRequestReviewThread {
      comments(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { ...CommentFields }
      }
    }
  }
}
${COMMENT_FIELDS}`;

const PENDING_QUERY = `query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${PENDING_REVIEWS} } }
}`;

/** GitHub lists reviews oldest first; the viewer's latest is among the last ones. */
const SUBMITTED_QUERY = `query ($owner: String!, $name: String!, $number: Int!, $before: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviews(states: [COMMENTED, APPROVED, CHANGES_REQUESTED, DISMISSED], last: 100, before: $before) {
        pageInfo { hasPreviousPage startCursor }
        nodes { viewerDidAuthor submittedAt commit { oid } }
      }
    }
  }
}`;

const CREATE_REVIEW = `mutation ($pr: ID!, $commit: GitObjectID!) {
  addPullRequestReview(input: { pullRequestId: $pr, commitOID: $commit }) {
    pullRequestReview { id commit { oid } }
  }
}`;

const ADD_THREAD = `mutation ($input: AddPullRequestReviewThreadInput!) {
  addPullRequestReviewThread(input: $input) { thread { ...ThreadFields } }
}
${THREAD_FIELDS}`;

const ADD_REPLY = `mutation ($input: AddPullRequestReviewThreadReplyInput!) {
  addPullRequestReviewThreadReply(input: $input) { comment { ...CommentFields } }
}
${COMMENT_FIELDS}`;

const UPDATE_COMMENT = `mutation ($id: ID!, $body: String!) {
  updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $id, body: $body }) {
    pullRequestReviewComment { ...CommentFields }
  }
}
${COMMENT_FIELDS}`;

const DELETE_COMMENT = `mutation ($id: ID!) {
  deletePullRequestReviewComment(input: { id: $id }) { clientMutationId }
}`;

const RESOLVE = `mutation ($id: ID!) { resolveReviewThread(input: { threadId: $id }) { clientMutationId } }`;
const UNRESOLVE = `mutation ($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { clientMutationId } }`;

const SUBMIT_PENDING = `mutation ($id: ID!, $event: PullRequestReviewEvent!, $body: String) {
  submitPullRequestReview(input: { pullRequestReviewId: $id, event: $event, body: $body }) {
    pullRequestReview { url }
  }
}`;

const SUBMIT_NEW = `mutation ($pr: ID!, $commit: GitObjectID!, $event: PullRequestReviewEvent!, $body: String) {
  addPullRequestReview(input: { pullRequestId: $pr, commitOID: $commit, event: $event, body: $body }) {
    pullRequestReview { url }
  }
}`;

const ADD_COMMENT = `mutation ($subject: ID!, $body: String!) {
  addComment(input: { subjectId: $subject, body: $body }) { commentEdge { node { url } } }
}`;

interface Page<T> {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: T[];
}

interface CommentNode {
  id: string;
  body: string;
  bodyHTML: string;
  createdAt: string;
  lastEditedAt: string | null;
  url: string;
  state: 'PENDING' | 'SUBMITTED';
  viewerDidAuthor: boolean;
  viewerCanUpdate: boolean;
  viewerCanDelete: boolean;
  author: { login: string; avatarUrl: string } | null;
  originalCommit: { oid: string } | null;
}

interface ThreadNode {
  id: string;
  path: string;
  subjectType: 'LINE' | 'FILE' | null;
  isResolved: boolean;
  isOutdated: boolean;
  diffSide: DiffSide | null;
  line: number | null;
  startDiffSide: DiffSide | null;
  startLine: number | null;
  originalLine: number | null;
  originalStartLine: number | null;
  viewerCanReply: boolean;
  viewerCanResolve: boolean;
  viewerCanUnresolve: boolean;
  resolvedBy: { login: string } | null;
  comments: Page<CommentNode>;
}

interface PendingNodes {
  nodes: { id: string; viewerDidAuthor: boolean; commit: { oid: string } | null }[];
}

interface SubmittedReviews {
  pageInfo: { hasPreviousPage: boolean; startCursor: string | null };
  nodes: { viewerDidAuthor: boolean; submittedAt: string | null; commit: { oid: string } | null }[];
}

interface ThreadsPage {
  viewer: { login: string };
  repository: {
    pullRequest: {
      id: string;
      headRefOid: string;
      author: { login: string } | null;
      reviews: PendingNodes;
      reviewThreads: Page<ThreadNode>;
    } | null;
  } | null;
}

function mapComment(node: CommentNode): ReviewComment {
  return {
    id: node.id,
    author: node.author?.login ?? null,
    authorAvatarUrl: node.author?.avatarUrl ?? null,
    body: node.body,
    bodyHTML: node.bodyHTML,
    createdAt: node.createdAt,
    lastEditedAt: node.lastEditedAt,
    url: node.url,
    state: node.state === 'PENDING' ? 'pending' : 'submitted',
    viewerDidAuthor: node.viewerDidAuthor,
    viewerCanUpdate: node.viewerCanUpdate,
    viewerCanDelete: node.viewerCanDelete,
  };
}

/** GraphQL thread → domain thread. File threads and outdated threads carry no current line. */
function mapThread(node: ThreadNode, comments: readonly CommentNode[]): ReviewThread {
  const file = node.subjectType === 'FILE';
  const current = !file && !node.isOutdated && node.line !== null;
  // GitHub reports single-line threads with startLine === line; only real ranges keep a start.
  const ranged =
    current &&
    node.startLine !== null &&
    (node.startLine !== node.line || (node.startDiffSide ?? node.diffSide) !== node.diffSide);
  const originalRanged =
    !file && node.originalStartLine !== null && node.originalStartLine !== node.originalLine;
  return {
    id: node.id,
    path: node.path,
    subject: file ? 'file' : 'line',
    side: current ? node.diffSide : null,
    line: current ? node.line : null,
    startSide: ranged ? (node.startDiffSide ?? node.diffSide) : null,
    startLine: ranged ? node.startLine : null,
    originalLine: file ? null : node.originalLine,
    originalStartLine: originalRanged ? node.originalStartLine : null,
    originalCommitSha: comments[0]?.originalCommit?.oid ?? null,
    isResolved: node.isResolved,
    isOutdated: node.isOutdated,
    resolvedBy: node.resolvedBy?.login ?? null,
    viewerCanReply: node.viewerCanReply,
    viewerCanResolve: node.viewerCanResolve,
    viewerCanUnresolve: node.viewerCanUnresolve,
    comments: comments.map(mapComment),
  };
}

function pendingOf(reviews: PendingNodes): PendingReviewInfo | null {
  const own = reviews.nodes.find((r) => r.viewerDidAuthor && r.commit);
  return own?.commit ? { id: own.id, commitSha: own.commit.oid } : null;
}

/** {@link ReviewCommentsClient} over the GraphQL API. */
export class GitHubReviewCommentsClient implements ReviewCommentsClient {
  private readonly clients = new Map<string, GitHubGraphQL>();

  constructor(private readonly options: Omit<GraphQLClientOptions, 'host'> = {}) {}

  async fetchThreads(pr: PullRequestRef): Promise<RemoteReviewThreads> {
    const client = this.client(pr);
    const threads: ReviewThread[] = [];
    let after: string | null = null;
    let first: {
      viewer: string;
      pull: NonNullable<ThreadsPage['repository']>['pullRequest'] & object;
    } | null = null;
    do {
      const page: ThreadsPage = await client.request<ThreadsPage>(THREADS_QUERY, {
        owner: pr.owner,
        name: pr.name,
        number: pr.number,
        after,
      });
      const pull = page.repository?.pullRequest;
      if (!pull) throw new GhError(`PR ${pr.owner}/${pr.name}#${pr.number} not found`);
      first ??= { viewer: page.viewer.login, pull };
      for (const node of pull.reviewThreads.nodes) {
        threads.push(mapThread(node, await this.allComments(client, node)));
      }
      after = pull.reviewThreads.pageInfo.hasNextPage
        ? pull.reviewThreads.pageInfo.endCursor
        : null;
    } while (after);
    const { pull, viewer } = first;
    return {
      pullRequestId: pull.id,
      headSha: pull.headRefOid,
      viewer,
      author: pull.author?.login ?? null,
      pendingReview: pendingOf(pull.reviews),
      threads,
    };
  }

  async findPendingReview(pr: PullRequestRef): Promise<PendingReviewInfo | null> {
    const data = await this.client(pr).request<{
      repository: { pullRequest: { reviews: PendingNodes } | null } | null;
    }>(PENDING_QUERY, { owner: pr.owner, name: pr.name, number: pr.number });
    const pull = data.repository?.pullRequest;
    if (!pull) throw new GhError(`PR ${pr.owner}/${pr.name}#${pr.number} not found`);
    return pendingOf(pull.reviews);
  }

  async lastSubmittedReview(pr: PullRequestRef): Promise<SubmittedReview | null> {
    let before: string | null = null;
    for (;;) {
      const data: {
        repository: { pullRequest: { reviews: SubmittedReviews } | null } | null;
      } = await this.client(pr).request(SUBMITTED_QUERY, {
        owner: pr.owner,
        name: pr.name,
        number: pr.number,
        before,
      });
      const reviews = data.repository?.pullRequest?.reviews;
      if (!reviews) throw new GhError(`PR ${pr.owner}/${pr.name}#${pr.number} not found`);
      const latest = reviews.nodes
        .filter((r) => r.viewerDidAuthor && r.submittedAt && r.commit)
        .sort((a, b) => (a.submittedAt ?? '').localeCompare(b.submittedAt ?? ''))
        .at(-1);
      if (latest?.commit && latest.submittedAt) {
        return { commitSha: latest.commit.oid, submittedAt: latest.submittedAt };
      }
      if (!reviews.pageInfo.hasPreviousPage) return null;
      before = reviews.pageInfo.startCursor;
    }
  }

  async createPendingReview(
    pr: PullRequestRef,
    pullRequestId: string,
    commitSha: string,
  ): Promise<PendingReviewInfo> {
    const data = await this.client(pr).request<{
      addPullRequestReview: { pullRequestReview: { id: string; commit: { oid: string } | null } };
    }>(CREATE_REVIEW, { pr: pullRequestId, commit: commitSha });
    const review = data.addPullRequestReview.pullRequestReview;
    return { id: review.id, commitSha: review.commit?.oid ?? commitSha };
  }

  async addThread(pr: PullRequestRef, reviewId: string, thread: NewThread): Promise<ReviewThread> {
    const { anchor } = thread;
    const input = {
      pullRequestReviewId: reviewId,
      path: thread.path,
      body: thread.body,
      subjectType: anchor ? 'LINE' : 'FILE',
      ...(anchor ? { line: anchor.line, side: anchor.side } : {}),
      ...(anchor?.startLine !== undefined
        ? { startLine: anchor.startLine, startSide: anchor.startSide ?? anchor.side }
        : {}),
    };
    const data = await this.client(pr).request<{
      addPullRequestReviewThread: { thread: ThreadNode | null };
    }>(ADD_THREAD, { input });
    const node = data.addPullRequestReviewThread.thread;
    if (!node) throw new GitHubApiError('GitHub did not create the comment thread', false);
    return mapThread(node, node.comments.nodes);
  }

  async addReply(
    pr: PullRequestRef,
    reviewId: string,
    threadId: string,
    body: string,
  ): Promise<ReviewComment> {
    const data = await this.client(pr).request<{
      addPullRequestReviewThreadReply: { comment: CommentNode | null };
    }>(ADD_REPLY, {
      input: { pullRequestReviewThreadId: threadId, pullRequestReviewId: reviewId, body },
    });
    const comment = data.addPullRequestReviewThreadReply.comment;
    if (!comment) throw new GitHubApiError('GitHub did not create the reply', false);
    return mapComment(comment);
  }

  async updateComment(pr: PullRequestRef, commentId: string, body: string) {
    const data = await this.client(pr).request<{
      updatePullRequestReviewComment: { pullRequestReviewComment: CommentNode };
    }>(UPDATE_COMMENT, { id: commentId, body });
    return mapComment(data.updatePullRequestReviewComment.pullRequestReviewComment);
  }

  async deleteComment(pr: PullRequestRef, commentId: string): Promise<void> {
    await this.client(pr).request(DELETE_COMMENT, { id: commentId });
  }

  async setThreadResolved(pr: PullRequestRef, threadId: string, resolved: boolean) {
    await this.client(pr).request(resolved ? RESOLVE : UNRESOLVE, { id: threadId });
  }

  async submitReview(pr: PullRequestRef, input: SubmitReviewInput) {
    const body = input.body.trim() || null;
    if (input.reviewId) {
      const data = await this.client(pr).request<{
        submitPullRequestReview: { pullRequestReview: { url: string } | null };
      }>(SUBMIT_PENDING, { id: input.reviewId, event: input.verdict, body });
      return { url: data.submitPullRequestReview.pullRequestReview?.url ?? null };
    }
    const data = await this.client(pr).request<{
      addPullRequestReview: { pullRequestReview: { url: string } | null };
    }>(SUBMIT_NEW, {
      pr: input.pullRequestId,
      commit: input.commitSha,
      event: input.verdict,
      body,
    });
    return { url: data.addPullRequestReview.pullRequestReview?.url ?? null };
  }

  async addPullRequestComment(pr: PullRequestRef, pullRequestId: string, body: string) {
    const data = await this.client(pr).request<{
      addComment: { commentEdge: { node: { url: string } | null } | null };
    }>(ADD_COMMENT, { subject: pullRequestId, body });
    return { url: data.addComment.commentEdge?.node?.url ?? null };
  }

  async renderMarkdown(pr: PullRequestRef, text: string): Promise<string> {
    return this.client(pr).restText('/markdown', {
      text,
      mode: 'gfm',
      context: `${pr.owner}/${pr.name}`,
    });
  }

  private async allComments(client: GitHubGraphQL, thread: ThreadNode): Promise<CommentNode[]> {
    const comments = [...thread.comments.nodes];
    let page = thread.comments.pageInfo;
    while (page.hasNextPage) {
      const data: { node: { comments: Page<CommentNode> } | null } = await client.request(
        MORE_COMMENTS_QUERY,
        { id: thread.id, after: page.endCursor },
      );
      if (!data.node) break;
      comments.push(...data.node.comments.nodes);
      page = data.node.comments.pageInfo;
    }
    return comments;
  }

  private client(pr: PullRequestRef): GitHubGraphQL {
    let client = this.clients.get(pr.host);
    if (!client) {
      client = new GitHubGraphQL({ ...this.options, host: pr.host });
      this.clients.set(pr.host, client);
    }
    return client;
  }
}

export class GitHubWritesDisabledError extends GitHubApiError {
  override name = 'GitHubWritesDisabledError';
  constructor() {
    super('GitHub writes are disabled (--read-only-github)', false);
  }
}

/**
 * Passes reads through and rejects every write, so a session can show real threads without
 * any chance of changing the PR.
 */
export class ReadOnlyReviewCommentsClient implements ReviewCommentsClient {
  constructor(private readonly inner: ReviewCommentsClient) {}

  fetchThreads(pr: PullRequestRef) {
    return this.inner.fetchThreads(pr);
  }
  findPendingReview(pr: PullRequestRef) {
    return this.inner.findPendingReview(pr);
  }
  lastSubmittedReview(pr: PullRequestRef) {
    return this.inner.lastSubmittedReview(pr);
  }
  renderMarkdown(pr: PullRequestRef, text: string) {
    return this.inner.renderMarkdown(pr, text);
  }
  createPendingReview(): Promise<PendingReviewInfo> {
    return Promise.reject(new GitHubWritesDisabledError());
  }
  addThread(): Promise<ReviewThread> {
    return Promise.reject(new GitHubWritesDisabledError());
  }
  addReply(): Promise<ReviewComment> {
    return Promise.reject(new GitHubWritesDisabledError());
  }
  updateComment(): Promise<ReviewComment> {
    return Promise.reject(new GitHubWritesDisabledError());
  }
  deleteComment(): Promise<void> {
    return Promise.reject(new GitHubWritesDisabledError());
  }
  setThreadResolved(): Promise<void> {
    return Promise.reject(new GitHubWritesDisabledError());
  }
  submitReview(): Promise<{ url: string | null }> {
    return Promise.reject(new GitHubWritesDisabledError());
  }
  addPullRequestComment(): Promise<{ url: string | null }> {
    return Promise.reject(new GitHubWritesDisabledError());
  }
}
