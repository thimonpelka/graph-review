import type {
  ApiError,
  CommentsStateResponse,
  PublishedResponse,
  ServerEvent,
} from '@graph-review/core';
import {
  createAnalysisHost,
  createDefaultAnalyzers,
  ProjectIndexer,
} from '@graph-review/analyzers';
import { GitRepository } from '@graph-review/git';
import { ReadOnlyReviewCommentsClient } from '@graph-review/github';
import { createApp, LocalGraphService, ReviewSession } from '@graph-review/server';
import { REVIEW_SCHEMA, Store, UI_STATE_SCHEMA } from '@graph-review/store';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeCommentsClient } from '../../../test-utils/fake-comments-client.js';
import { FixtureRepo } from '../../../test-utils/fixture-repo.js';

describe('comments API', () => {
  let fixture: FixtureRepo;
  let repo: GitRepository;
  const sha: Record<string, string> = {};

  beforeAll(async () => {
    fixture = FixtureRepo.create();
    fixture.write('src/a.ts', 'one\ntwo\nthree\n').write('src/ctx.ts', 'c1\nc2\nc3\n');
    sha.base = fixture.commit('base');
    fixture.git('checkout', '--quiet', '-b', 'feature');
    sha.head = fixture.write('src/a.ts', 'one\nTWO\nthree\nfour\n').commit('change');
    repo = await GitRepository.open(fixture.root);
  });

  afterAll(async () => {
    await repo.dispose();
    fixture.cleanup();
  });

  async function start(options: { pr?: boolean; readOnly?: boolean } = {}) {
    const client = new FakeCommentsClient();
    client.headSha = sha.head!;
    const session = await ReviewSession.create(
      repo,
      options.pr === false
        ? { kind: 'refs', base: 'main', head: 'feature', mode: 'three-dot' }
        : { kind: 'pr', number: 1 },
      {
        version: 'test',
        remote: 'origin',
        maxBlobBytes: 1024,
        graphs: new LocalGraphService(
          repo,
          new ProjectIndexer(createDefaultAnalyzers(createAnalysisHost({ threads: 0 })), null),
          null,
        ),
        reviewStore: Store.open(':memory:', [REVIEW_SCHEMA, UI_STATE_SCHEMA]),
        viewedClient: null,
        commentsClient: options.readOnly ? new ReadOnlyReviewCommentsClient(client) : client,
        readOnlyGitHub: !!options.readOnly,
        commentsRefreshMs: null,
        resolvePullRequest: async () => ({
          pr: {
            number: 1,
            title: 'Feature',
            url: 'https://github.com/o/r/pull/1',
            baseRefName: 'main',
            headRefName: 'feature',
            baseSha: sha.base!,
            headSha: sha.head!,
          },
          spec: { kind: 'refs', base: sha.base!, head: sha.head!, mode: 'three-dot' },
        }),
      },
    );
    const app = await createApp({ session });
    const events: ServerEvent[] = [];
    session.onReviewEvent((event) => events.push(event));
    const call = async <T>(method: 'GET' | 'POST', url: string, payload?: unknown) => {
      const response = await app.inject({
        method,
        url,
        headers: { host: '127.0.0.1' },
        ...(payload === undefined ? {} : { payload: payload as object }),
      });
      return { status: response.statusCode, body: response.json<T>() };
    };
    await session.reviewIdle();
    return { app, session, client, events, call };
  }

  it('reports comments as unavailable outside PR mode', async () => {
    const { app, call } = await start({ pr: false });
    const { body } = await call<CommentsStateResponse>('GET', '/api/comments');
    expect(body.unavailable).toMatch(/--pr/);
    const write = await call<ApiError>('POST', '/api/comments/threads', {
      path: 'src/a.ts',
      body: 'x',
      anchor: null,
    });
    expect(write.status).toBe(400);
    await app.close();
  });

  it('creates drafts in a pending review, replies, resolves and submits', async () => {
    const { app, session, client, events, call } = await start();
    const initial = await call<CommentsStateResponse>('GET', '/api/comments');
    expect(initial.body).toMatchObject({
      unavailable: null,
      status: 'ok',
      headSha: sha.head,
      viewer: 'me',
      threads: [],
    });

    const added = await call<CommentsStateResponse>('POST', '/api/comments/threads', {
      path: 'src/a.ts',
      body: 'Why uppercase?',
      anchor: { side: 'RIGHT', line: 2, startSide: 'LEFT', startLine: 2 },
    });
    expect(added.status).toBe(200);
    expect(added.body.pendingReview).toEqual({ id: client.created[0]!.id, commitSha: sha.head });
    expect(added.body.threads[0]).toMatchObject({ line: 2, startLine: 2, startSide: 'LEFT' });
    expect(events.some((e) => e.type === 'comments-changed')).toBe(true);
    const threadId = added.body.threads[0]!.id;

    const replied = await call<CommentsStateResponse>('POST', '/api/comments/replies', {
      threadId,
      body: 'Also this',
    });
    const replyId = replied.body.threads[0]!.comments[1]!.id;
    const updated = await call<CommentsStateResponse>('POST', '/api/comments/update', {
      commentId: replyId,
      body: 'Also that',
    });
    expect(updated.body.threads[0]!.comments[1]!.body).toBe('Also that');
    const deleted = await call<CommentsStateResponse>('POST', '/api/comments/delete', {
      commentId: replyId,
    });
    expect(deleted.body.threads[0]!.comments).toHaveLength(1);
    const resolved = await call<CommentsStateResponse>('POST', '/api/comments/resolve', {
      threadId,
      resolved: true,
    });
    expect(resolved.body.threads[0]!.isResolved).toBe(true);

    const submitted = await call<PublishedResponse>('POST', '/api/comments/submit', {
      verdict: 'COMMENT',
      body: 'Looks fine',
    });
    expect(submitted.status).toBe(200);
    expect(submitted.body.url).toMatch(/#review-1$/);
    expect(client.submitted).toEqual([
      { reviewId: client.created[0]!.id, verdict: 'COMMENT', body: 'Looks fine' },
    ]);
    await session.reviewIdle();
    expect((await call<CommentsStateResponse>('GET', '/api/comments')).body.pendingReview).toBe(
      null,
    );
    await app.close();
  });

  it('rejects lines outside the diff and maps GitHub errors', async () => {
    const { app, client, call } = await start();
    const outside = await call<ApiError>('POST', '/api/comments/threads', {
      path: 'src/a.ts',
      body: 'x',
      anchor: { side: 'RIGHT', line: 40 },
    });
    expect(outside).toMatchObject({ status: 400, body: { error: 'bad_request' } });
    const invalid = await call<ApiError>('POST', '/api/comments/threads', {
      path: 'src/a.ts',
      body: 'x',
      anchor: { side: 'MIDDLE', line: 1 },
    });
    expect(invalid.status).toBe(400);

    client.author = 'me';
    const own = await call<ApiError>('POST', '/api/comments/submit', {
      verdict: 'APPROVE',
      body: '',
    });
    expect(own).toMatchObject({
      status: 502,
      body: { error: 'github_error', message: 'GitHub: Can not approve your own pull request' },
    });
    await app.close();
  });

  it('posts a permalink comment for code outside the diff', async () => {
    const { app, client, call } = await start();
    const posted = await call<PublishedResponse>('POST', '/api/comments/pr-comment', {
      body: 'Should this change too?',
      reference: {
        changeSet: 'all',
        path: 'src/ctx.ts',
        side: 'head',
        lines: { start: 2, end: 3 },
      },
    });
    expect(posted.status).toBe(200);
    expect(client.prComments).toEqual([
      `https://github.com/o/r/blob/${sha.head}/src/ctx.ts#L2-L3\n\nShould this change too?`,
    ]);
    const preview = await call<{ html: string }>('POST', '/api/comments/preview', { text: 'hi' });
    expect(preview.body.html).toBe('<p>hi</p>');
    await app.close();
  });

  it('blocks every write in read-only mode', async () => {
    const { app, client, call } = await start({ readOnly: true });
    expect((await call<CommentsStateResponse>('GET', '/api/comments')).body.readOnly).toBe(true);
    for (const [url, payload] of [
      ['/api/comments/threads', { path: 'src/a.ts', body: 'x', anchor: null }],
      ['/api/comments/submit', { verdict: 'COMMENT', body: 'x' }],
      [
        '/api/comments/pr-comment',
        { body: 'x', reference: { changeSet: 'all', path: 'src/a.ts', side: 'head' } },
      ],
    ] as const) {
      const response = await call<ApiError>('POST', url, payload);
      expect(response.status, url).toBe(400);
      expect(response.body.message).toMatch(/read-only-github/);
    }
    expect(client.created).toEqual([]);
    expect(client.prComments).toEqual([]);
    await app.close();
  });
});
