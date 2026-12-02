import {
  GitHubApiError,
  GitHubReviewCommentsClient,
  GitHubWritesDisabledError,
  ReadOnlyReviewCommentsClient,
  type PullRequestRef,
} from '@graph-review/github';
import { describe, expect, it } from 'vitest';

const pr: PullRequestRef = { host: 'github.com', owner: 'acme', name: 'app', number: 7 };

interface Call {
  url: string;
  body: { query?: string; variables?: Record<string, unknown> } & Record<string, unknown>;
}

function fakeFetch(responses: (() => Response)[]) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) as Call['body'] });
    const next = responses.shift();
    if (!next) throw new Error('unexpected request');
    return next();
  };
  return { calls, client: new GitHubReviewCommentsClient({ fetch, token: async () => 't' }) };
}

const json = (data: unknown) => () =>
  new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });

const commentNode = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  body: `body ${id}`,
  bodyHTML: `<p>body ${id}</p>`,
  createdAt: '2026-01-01T00:00:00Z',
  lastEditedAt: null,
  url: `https://github.com/acme/app/pull/7#discussion_${id}`,
  state: 'SUBMITTED',
  viewerDidAuthor: false,
  viewerCanUpdate: false,
  viewerCanDelete: false,
  author: { login: 'alice', avatarUrl: 'https://avatars/alice' },
  originalCommit: { oid: 'orig1' },
  ...patch,
});

const threadNode = (
  id: string,
  patch: Record<string, unknown> = {},
  comments = [commentNode(`${id}-c1`)],
  next: string | null = null,
) => ({
  id,
  path: 'src/a.ts',
  subjectType: 'LINE',
  isResolved: false,
  isOutdated: false,
  diffSide: 'RIGHT',
  line: 12,
  startDiffSide: 'RIGHT',
  startLine: 12,
  originalLine: 10,
  originalStartLine: null,
  viewerCanReply: true,
  viewerCanResolve: true,
  viewerCanUnresolve: false,
  resolvedBy: null,
  comments: { pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes: comments },
  ...patch,
});

const threadsPage = (nodes: unknown[], endCursor: string | null, pending: unknown[] = []) =>
  json({
    viewer: { login: 'me' },
    repository: {
      pullRequest: {
        id: 'PR_7',
        headRefOid: 'head1',
        author: { login: 'bob' },
        reviews: { nodes: pending },
        reviewThreads: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes },
      },
    },
  });

describe('GitHub review comments', () => {
  it('reads all thread pages and comment pages and maps their state', async () => {
    const { calls, client } = fakeFetch([
      threadsPage(
        [
          threadNode('T1', {}, [commentNode('c1')], 'cc1'),
          threadNode('T2', {
            isOutdated: true,
            isResolved: true,
            line: null,
            startLine: null,
            originalLine: 30,
            originalStartLine: 28,
            resolvedBy: { login: 'bob' },
          }),
        ],
        'tc1',
        [{ id: 'R_1', viewerDidAuthor: true, commit: { oid: 'head0' } }],
      ),
      json({
        node: {
          comments: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [commentNode('c2', { state: 'PENDING', viewerDidAuthor: true })],
          },
        },
      }),
      threadsPage(
        [
          threadNode('T3', {
            subjectType: 'FILE',
            line: null,
            startLine: null,
            originalLine: null,
            diffSide: 'RIGHT',
          }),
          threadNode('T4', { startLine: 8, diffSide: 'LEFT', startDiffSide: 'LEFT' }),
        ],
        null,
      ),
    ]);
    const result = await client.fetchThreads(pr);
    expect(calls.map((c) => c.body.variables?.after ?? null)).toEqual([null, 'cc1', 'tc1']);
    expect(calls[0]!.url).toBe('https://api.github.com/graphql');
    expect(result).toMatchObject({
      pullRequestId: 'PR_7',
      headSha: 'head1',
      viewer: 'me',
      author: 'bob',
      pendingReview: { id: 'R_1', commitSha: 'head0' },
    });
    const [t1, t2, t3, t4] = result.threads;
    // Single-line threads come back with startLine === line; they are not ranges.
    expect(t1).toMatchObject({
      subject: 'line',
      side: 'RIGHT',
      line: 12,
      startLine: null,
      startSide: null,
      originalCommitSha: 'orig1',
    });
    expect(t1!.comments.map((c) => [c.id, c.state, c.viewerDidAuthor])).toEqual([
      ['c1', 'submitted', false],
      ['c2', 'pending', true],
    ]);
    expect(t2).toMatchObject({
      isOutdated: true,
      isResolved: true,
      resolvedBy: 'bob',
      side: null,
      line: null,
      originalLine: 30,
      originalStartLine: 28,
    });
    expect(t3).toMatchObject({ subject: 'file', side: null, line: null, originalLine: null });
    expect(t4).toMatchObject({ side: 'LEFT', line: 12, startSide: 'LEFT', startLine: 8 });
  });

  it('creates threads, replies and reviews with the right inputs', async () => {
    const { calls, client } = fakeFetch([
      json({
        addPullRequestReview: { pullRequestReview: { id: 'R_2', commit: { oid: 'head1' } } },
      }),
      json({ addPullRequestReviewThread: { thread: threadNode('T9', { startLine: 10 }) } }),
      json({ addPullRequestReviewThread: { thread: threadNode('T10', { subjectType: 'FILE' }) } }),
      json({ addPullRequestReviewThreadReply: { comment: commentNode('c9') } }),
      json({ submitPullRequestReview: { pullRequestReview: { url: 'https://r/1' } } }),
      json({ addPullRequestReview: { pullRequestReview: { url: 'https://r/2' } } }),
      json({ addComment: { commentEdge: { node: { url: 'https://c/1' } } } }),
      () => new Response('<p>hi</p>'),
    ]);
    expect(await client.createPendingReview(pr, 'PR_7', 'head1')).toEqual({
      id: 'R_2',
      commitSha: 'head1',
    });
    expect(calls[0]!.body.variables).toEqual({ pr: 'PR_7', commit: 'head1' });

    const thread = await client.addThread(pr, 'R_2', {
      path: 'src/a.ts',
      body: 'range',
      anchor: { side: 'RIGHT', line: 12, startSide: 'LEFT', startLine: 10 },
    });
    expect(thread.startLine).toBe(10);
    expect(calls[1]!.body.variables).toEqual({
      input: {
        pullRequestReviewId: 'R_2',
        path: 'src/a.ts',
        body: 'range',
        subjectType: 'LINE',
        line: 12,
        side: 'RIGHT',
        startLine: 10,
        startSide: 'LEFT',
      },
    });
    await client.addThread(pr, 'R_2', { path: 'src/a.ts', body: 'file', anchor: null });
    expect(calls[2]!.body.variables).toEqual({
      input: { pullRequestReviewId: 'R_2', path: 'src/a.ts', body: 'file', subjectType: 'FILE' },
    });

    await client.addReply(pr, 'R_2', 'T1', 'reply');
    expect(calls[3]!.body.variables).toEqual({
      input: { pullRequestReviewThreadId: 'T1', pullRequestReviewId: 'R_2', body: 'reply' },
    });

    const verdict = { pullRequestId: 'PR_7', commitSha: 'head1', body: ' ' } as const;
    expect(
      await client.submitReview(pr, { ...verdict, reviewId: 'R_2', verdict: 'REQUEST_CHANGES' }),
    ).toEqual({ url: 'https://r/1' });
    expect(calls[4]!.body.query).toContain('submitPullRequestReview');
    expect(calls[4]!.body.variables).toEqual({ id: 'R_2', event: 'REQUEST_CHANGES', body: null });
    await client.submitReview(pr, { ...verdict, reviewId: null, verdict: 'APPROVE' });
    expect(calls[5]!.body.variables).toEqual({
      pr: 'PR_7',
      commit: 'head1',
      event: 'APPROVE',
      body: null,
    });

    expect(await client.addPullRequestComment(pr, 'PR_7', 'see')).toEqual({ url: 'https://c/1' });
    expect(await client.renderMarkdown(pr, '**hi**')).toBe('<p>hi</p>');
    expect(calls[7]).toEqual({
      url: 'https://api.github.com/markdown',
      body: { text: '**hi**', mode: 'gfm', context: 'acme/app' },
    });
  });

  it("surfaces GitHub's refusal as a permanent error", async () => {
    const { client } = fakeFetch([
      () =>
        new Response(
          JSON.stringify({ errors: [{ message: 'Can not approve your own pull request' }] }),
        ),
    ]);
    const error = await client
      .submitReview(pr, {
        pullRequestId: 'PR_7',
        reviewId: null,
        commitSha: 'h',
        verdict: 'APPROVE',
        body: '',
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubApiError);
    expect((error as GitHubApiError).transient).toBe(false);
    expect((error as Error).message).toBe('Can not approve your own pull request');
  });

  it("finds the viewer's latest submitted review, paging back past other reviewers", async () => {
    const review = (viewerDidAuthor: boolean, submittedAt: string, oid: string) => ({
      viewerDidAuthor,
      submittedAt,
      commit: { oid },
    });
    const page = (nodes: unknown[], hasPreviousPage: boolean) =>
      json({
        repository: {
          pullRequest: {
            reviews: { pageInfo: { hasPreviousPage, startCursor: 'c1' }, nodes },
          },
        },
      });
    const { calls, client } = fakeFetch([
      page([review(false, '2026-03-02T00:00:00Z', 'other')], true),
      page(
        [
          review(true, '2026-03-01T00:00:00Z', 'mine2'),
          review(true, '2026-02-01T00:00:00Z', 'mine1'),
        ],
        false,
      ),
      page([], false),
    ]);
    expect(await client.lastSubmittedReview(pr)).toEqual({
      commitSha: 'mine2',
      submittedAt: '2026-03-01T00:00:00Z',
    });
    expect(calls[1]?.body.variables?.before).toBe('c1');
    expect(await client.lastSubmittedReview(pr)).toBeNull();
  });

  it('blocks every write in read-only mode but still reads', async () => {
    const { calls, client } = fakeFetch([threadsPage([threadNode('T1')], null)]);
    const readOnly = new ReadOnlyReviewCommentsClient(client);
    expect((await readOnly.fetchThreads(pr)).threads).toHaveLength(1);
    const writes = [
      readOnly.createPendingReview(),
      readOnly.addThread(),
      readOnly.addReply(),
      readOnly.updateComment(),
      readOnly.deleteComment(),
      readOnly.setThreadResolved(),
      readOnly.submitReview(),
      readOnly.addPullRequestComment(),
    ];
    for (const write of writes)
      await expect(write).rejects.toBeInstanceOf(GitHubWritesDisabledError);
    expect(calls).toHaveLength(1);
  });
});
