import type { PullRequestInfo } from '@graph-review/core';
import { GitHubApiError, GitHubViewedStateClient, pullRequestRef } from '@graph-review/github';
import { describe, expect, it } from 'vitest';

const pr: PullRequestInfo = {
  number: 5,
  title: 't',
  url: 'https://github.example.com/acme/app/pull/5',
  baseRefName: 'main',
  headRefName: 'x',
  baseSha: 'b',
  headSha: 'h',
};

interface Call {
  url: string;
  auth: string;
  body: { query: string; variables: Record<string, unknown> };
}

function fakeFetch(responses: (() => Response)[]) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({
      url,
      auth: new Headers(init.headers).get('authorization') ?? '',
      body: JSON.parse(String(init.body)) as Call['body'],
    });
    const next = responses.shift();
    if (!next) throw new Error('unexpected request');
    return next();
  };
  return { calls, fetch };
}

const json =
  (data: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

const page = (nodes: [string, string][], endCursor: string | null) =>
  json({
    data: {
      repository: {
        pullRequest: {
          id: 'PR_1',
          files: {
            pageInfo: { hasNextPage: endCursor !== null, endCursor },
            nodes: nodes.map(([path, viewerViewedState]) => ({ path, viewerViewedState })),
          },
        },
      },
    },
  });

describe('GitHub viewed state', () => {
  it('parses the PR reference from its URL', () => {
    expect(pullRequestRef(pr)).toEqual({
      host: 'github.example.com',
      owner: 'acme',
      name: 'app',
      number: 5,
    });
  });

  it('reads all pages and writes with the PR node id', async () => {
    const { calls, fetch } = fakeFetch([
      page([['a.ts', 'VIEWED']], 'c1'),
      page(
        [
          ['b.ts', 'DISMISSED'],
          ['c.ts', 'UNVIEWED'],
        ],
        null,
      ),
      json({ data: { markFileAsViewed: { clientMutationId: null } } }),
    ]);
    const client = new GitHubViewedStateClient({ fetch, token: async () => 'tok' });
    const state = await client.fetchViewedState(pullRequestRef(pr));
    expect(state.pullRequestId).toBe('PR_1');
    expect(Object.fromEntries(state.files)).toEqual({
      'a.ts': 'viewed',
      'b.ts': 'dismissed',
      'c.ts': 'unviewed',
    });
    expect(calls[0]!.url).toBe('https://github.example.com/api/graphql');
    expect(calls[0]!.auth).toBe('bearer tok');
    expect(calls[1]!.body.variables).toMatchObject({ owner: 'acme', number: 5, after: 'c1' });

    await client.setViewed('PR_1', 'a.ts', true);
    expect(calls[2]!.body.query).toContain('markFileAsViewed');
    expect(calls[2]!.body.variables).toEqual({ id: 'PR_1', path: 'a.ts' });
  });

  it('classifies failures as transient or permanent', async () => {
    const { fetch } = fakeFetch([
      json({ message: 'boom' }, 502),
      json({ errors: [{ message: 'Could not resolve to a node' }] }),
    ]);
    const client = new GitHubViewedStateClient({ fetch, token: async () => 'tok' });
    const ref = { ...pullRequestRef(pr), host: 'github.com' };
    const transient = await client.fetchViewedState(ref).catch((e: unknown) => e);
    expect(transient).toBeInstanceOf(GitHubApiError);
    expect((transient as GitHubApiError).transient).toBe(true);
    const permanent = await client.fetchViewedState(ref).catch((e: unknown) => e);
    expect((permanent as GitHubApiError).transient).toBe(false);
    expect((permanent as Error).message).toContain('Could not resolve');
  });
});
