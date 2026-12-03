import type { LastReviewResponse, ReviewStateResponse, SessionInfo } from '@graph-review/core';
import { GitRepository, listCommits } from '@graph-review/git';
import type { SubmittedReview } from '@graph-review/github';
import {
  commitsSinceReview,
  createApp,
  LocalGraphService,
  ReviewSession,
  type ResolvedPullRequest,
} from '@graph-review/server';
import {
  createAnalysisHost,
  createDefaultAnalyzers,
  ProjectIndexer,
} from '@graph-review/analyzers';
import { REVIEW_SCHEMA, Store, UI_STATE_SCHEMA } from '@graph-review/store';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeCommentsClient } from '../../../test-utils/fake-comments-client.js';
import { FixtureRepo } from '../../../test-utils/fixture-repo.js';

describe('commits since the last review', () => {
  let fixture: FixtureRepo;
  let repo: GitRepository;
  const sha: Record<string, string> = {};

  beforeAll(async () => {
    fixture = FixtureRepo.create();
    sha.base = fixture.write('a.ts', 'export const a = 1;\n').commit('base');
    fixture.git('checkout', '--quiet', '-b', 'feature');
    sha.c1 = fixture.write('a.ts', 'export const a = 2;\n').commit('c1');
    sha.c2 = fixture.write('b.ts', 'export const b = 1;\n').commit('c2');
    sha.c3 = fixture.write('c.ts', 'export const c = 1;\n').commit('c3');
    sha.c4 = fixture.write('b.ts', 'export const b = 2;\n').commit('c4');
    // The branch rewritten on a moved base: c1 and c2 re-applied, c3 and c4 replaced by c5.
    fixture.git('checkout', '--quiet', 'main');
    sha.main = fixture.write('README.md', '# readme\n').commit('main moves');
    fixture.git('checkout', '--quiet', '-b', 'rewritten');
    fixture.git('cherry-pick', sha.c1!, sha.c2!);
    sha.c5 = fixture.write('d.ts', 'export const d = 1;\n').commit('c5');
    repo = await GitRepository.open(fixture.root);
  });

  afterAll(async () => {
    await repo.dispose();
    fixture.cleanup();
  });

  const since = async (
    head: string,
    review: SubmittedReview | null,
    available = true,
    base = sha.base!,
  ) =>
    commitsSinceReview({
      repo,
      commits: await listCommits(repo, base, head),
      base,
      head,
      review,
      ensureCommit: async () => available,
    });
  const at = (commit: string, submittedAt = '2024-01-01T00:00:30Z'): SubmittedReview => ({
    commitSha: commit,
    submittedAt,
  });

  it('reports a missing review', async () => {
    expect(await since(sha.c4!, null)).toMatchObject({ review: null, commits: [], basis: null });
  });

  it('selects the commits after the reviewed head', async () => {
    const result = await since(sha.c4!, at(sha.c2!));
    expect(result).toMatchObject({ commits: [sha.c3, sha.c4], basis: 'ancestry' });
    expect(result.message).toMatch(/^2 commits since your last review/);
    expect(await since(sha.c4!, at(sha.c4!))).toMatchObject({ commits: [], basis: 'ancestry' });
  });

  it('matches rewritten commits by patch id after a force-push', async () => {
    const result = await since(sha.c5!, at(sha.c4!), true, sha.main);
    const rewritten = await listCommits(repo, sha.main!, sha.c5!);
    expect(rewritten.map((c) => c.subject)).toEqual(['c1', 'c2', 'c5']);
    expect(result).toMatchObject({ commits: [sha.c5], basis: 'patch-id' });
    expect(result.message).toMatch(/no longer on the branch/);
  });

  it('falls back to commit dates when the reviewed commit cannot be fetched', async () => {
    const commits = await listCommits(repo, sha.main!, sha.c5!);
    const cutoff = commits[1]!.committer.date;
    const result = await since(sha.c5!, at('f'.repeat(40), cutoff), false, sha.main);
    expect(result).toMatchObject({ commits: [sha.c5], basis: 'date' });
    expect(result.message).toMatch(/could not be fetched/);
  });
});

describe('reload and last review in a PR session', () => {
  let fixture: FixtureRepo;
  let repo: GitRepository;
  let head: string;
  const sha: Record<string, string> = {};

  beforeAll(async () => {
    fixture = FixtureRepo.create();
    sha.base = fixture.write('a.ts', 'export const a = 1;\n').commit('base');
    fixture.git('checkout', '--quiet', '-b', 'feature');
    sha.c1 = fixture.write('a.ts', 'export const a = 2;\n').commit('c1');
    sha.c2 = fixture.write('b.ts', 'export const b = 1;\n').commit('c2');
    head = sha.c2;
    repo = await GitRepository.open(fixture.root);
  });

  afterAll(async () => {
    await repo.dispose();
    fixture.cleanup();
  });

  async function start() {
    const client = new FakeCommentsClient();
    const resolvePullRequest = async (): Promise<ResolvedPullRequest> => ({
      pr: {
        number: 1,
        title: 'Feature',
        url: 'https://github.com/o/r/pull/1',
        baseRefName: 'main',
        headRefName: 'feature',
        baseSha: sha.base!,
        headSha: head,
      },
      spec: { kind: 'refs', base: sha.base!, head, mode: 'three-dot' },
    });
    const session = await ReviewSession.create(
      repo,
      { kind: 'pr', number: 1 },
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
        commentsClient: client,
        commentsRefreshMs: null,
        resolvePullRequest,
      },
    );
    const app = await createApp({ session });
    const call = async <T>(method: 'GET' | 'POST', url: string, payload?: object) => {
      const response = await app.inject({
        method,
        url,
        headers: { host: '127.0.0.1' },
        ...(payload ? { payload } : {}),
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json<T>();
    };
    return { app, client, call };
  }

  it('reloads new commits in place, keeps a commit subset and flags changed files', async () => {
    head = sha.c2!;
    const { app, call } = await start();
    await call('POST', '/api/review/viewed', { changeSet: 'all', paths: ['b.ts'], viewed: true });
    await call('POST', '/api/comparison', { kind: 'commits', shas: [sha.c1] });

    sha.c3 = fixture.write('b.ts', 'export const b = 2;\n').commit('c3');
    head = sha.c3;
    const subset = await call<SessionInfo>('POST', '/api/reload');
    expect(subset.scope.headSha).toBe(sha.c3);
    expect(subset.comparison).toMatchObject({ isFullScope: false, commits: [sha.c1] });

    const full = await call<SessionInfo>('POST', '/api/comparison', { kind: 'scope' });
    expect(full.comparison.commits).toEqual([sha.c1, sha.c2, sha.c3]);
    const review = await call<ReviewStateResponse>('GET', '/api/review');
    expect(review.changeSets[0]?.files['b.ts']?.status).toBe('changed-since-viewed');
    await app.close();
  });

  it('serves the commits since the last review', async () => {
    const { app, client, call } = await start();
    expect(await call<LastReviewResponse>('GET', '/api/last-review')).toMatchObject({
      review: null,
      commits: [],
    });
    client.lastReview = { commitSha: sha.c1!, submittedAt: '2024-01-02T00:00:00Z' };
    const result = await call<LastReviewResponse>('GET', '/api/last-review');
    expect(result.commits).toEqual([sha.c2, sha.c3]);
    await app.close();
  });
});
