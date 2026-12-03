import type {
  CommentDraft,
  DraftListResponse,
  PreferencesResponse,
  ServerEvent,
} from '@graph-review/core';
import {
  createAnalysisHost,
  createDefaultAnalyzers,
  ProjectIndexer,
} from '@graph-review/analyzers';
import { GitRepository } from '@graph-review/git';
import { createApp, LocalGraphService, ReviewSession } from '@graph-review/server';
import { REVIEW_SCHEMA, Store, UI_STATE_SCHEMA } from '@graph-review/store';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FixtureRepo } from '../../../test-utils/fixture-repo.js';

const draft = (body: string, updatedAt: number): CommentDraft => ({
  key: 'reply:T1',
  target: { kind: 'reply', path: 'src/a.ts', threadId: 'T1' },
  body,
  updatedAt,
});

describe('drafts and preferences API', () => {
  let fixture: FixtureRepo;
  let repo: GitRepository;
  let app: FastifyInstance;
  let session: ReviewSession;
  let store: Store;
  let featureSha: string;

  const request = (method: 'GET' | 'PUT' | 'DELETE' | 'POST', url: string, payload?: unknown) =>
    app.inject({
      method,
      url,
      headers: { host: 'localhost' },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
  const get = async <T>(url: string): Promise<T> => {
    const response = await request('GET', url);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<T>();
  };

  beforeAll(async () => {
    fixture = FixtureRepo.create();
    fixture.write('src/a.ts', 'export const a = 1;\n').commit('base');
    fixture.git('checkout', '--quiet', '-b', 'feature');
    featureSha = fixture.write('src/a.ts', 'export const a = 2;\n').commit('one');
    repo = await GitRepository.open(fixture.root);
    store = Store.open(':memory:', [REVIEW_SCHEMA, UI_STATE_SCHEMA]);
    session = await ReviewSession.create(
      repo,
      { kind: 'refs', base: 'main', head: 'feature', mode: 'three-dot' },
      {
        version: 'test',
        remote: 'origin',
        maxBlobBytes: 1024,
        graphs: new LocalGraphService(
          repo,
          new ProjectIndexer(createDefaultAnalyzers(createAnalysisHost({ threads: 0 })), null),
          null,
        ),
        reviewStore: store,
        viewedClient: null,
        commentsClient: null,
      },
    );
    app = await createApp({ session });
    // Graph indexing starts with the session; slow under a parallel test run.
  }, 60_000);

  afterAll(async () => {
    await app.close();
    store.close();
    await repo.dispose();
    fixture.cleanup();
  });

  it('stores, lists and deletes drafts of the review scope and announces changes', async () => {
    const events: ServerEvent[] = [];
    const stop = session.onReviewEvent((event) => events.push(event));
    expect(await get<DraftListResponse>('/api/drafts')).toEqual({
      scope: 'refs:main...feature',
      drafts: [],
    });

    const put = await request('PUT', '/api/drafts', { draft: draft('hello', 10), origin: 'w1' });
    expect(put.statusCode, put.body).toBe(200);
    expect(put.json()).toEqual({ ok: true });
    expect(events).toEqual([
      {
        type: 'draft-changed',
        scope: 'refs:main...feature',
        key: 'reply:T1',
        draft: draft('hello', 10),
        origin: 'w1',
      },
    ]);

    // An older write (e.g. from a window that lagged behind) neither wins nor is announced.
    await request('PUT', '/api/drafts', { draft: draft('stale', 5), origin: 'w2' });
    expect(events).toHaveLength(1);
    expect((await get<DraftListResponse>('/api/drafts')).drafts).toEqual([draft('hello', 10)]);

    const deleted = await request('DELETE', '/api/drafts?key=reply%3AT1&origin=w2');
    expect(deleted.statusCode, deleted.body).toBe(200);
    expect(events[1]).toMatchObject({ type: 'draft-changed', key: 'reply:T1', draft: null });
    expect((await get<DraftListResponse>('/api/drafts')).drafts).toEqual([]);
    // Deleting what is gone changes nothing.
    await request('DELETE', '/api/drafts?key=reply%3AT1&origin=w2');
    expect(events).toHaveLength(2);
    stop();
  });

  it('keeps drafts per review scope', async () => {
    await request('PUT', '/api/drafts', { draft: draft('for the branch', 20), origin: 'w1' });
    const other = await request('POST', '/api/comparison', {
      kind: 'spec',
      spec: { kind: 'commits', shas: [featureSha] },
    });
    expect(other.statusCode, other.body).toBe(200);
    expect(await get<DraftListResponse>('/api/drafts')).toEqual({
      scope: `commits:${featureSha}`,
      drafts: [],
    });
    await request('POST', '/api/comparison', {
      kind: 'spec',
      spec: { kind: 'refs', base: 'main', head: 'feature', mode: 'three-dot' },
    });
    expect((await get<DraftListResponse>('/api/drafts')).drafts).toEqual([
      draft('for the branch', 20),
    ]);
  });

  it('rejects invalid drafts', async () => {
    const bad = [
      { draft: { ...draft('x', 1), target: { kind: 'nope' } }, origin: 'w1' },
      { draft: draft('x', -1), origin: 'w1' },
      { draft: draft('x', 1), origin: '' },
      { draft: { ...draft('x', 1), key: '' }, origin: 'w1' },
    ];
    for (const payload of bad) {
      expect((await request('PUT', '/api/drafts', payload)).statusCode).toBe(400);
    }
    expect((await request('DELETE', '/api/drafts?origin=w1')).statusCode).toBe(400);
  });

  it('stores preferences and announces changes', async () => {
    const events: ServerEvent[] = [];
    const stop = session.onReviewEvent((event) => events.push(event));
    expect(await get<PreferencesResponse>('/api/preferences')).toEqual({ values: {} });
    for (const [key, value] of [
      ['theme', 'dark'],
      ['diffWrap', true],
      ['layerHighlight', { tests: false }],
    ] as const) {
      const response = await request('PUT', '/api/preferences', { key, value, origin: 'w1' });
      expect(response.statusCode, response.body).toBe(200);
    }
    expect(await get<PreferencesResponse>('/api/preferences')).toEqual({
      values: { theme: 'dark', diffWrap: true, layerHighlight: { tests: false } },
    });
    expect(events[0]).toEqual({
      type: 'preference-changed',
      key: 'theme',
      value: 'dark',
      origin: 'w1',
    });
    expect(
      (await request('PUT', '/api/preferences', { key: '', value: 1, origin: 'w1' })).statusCode,
    ).toBe(400);
    expect((await request('PUT', '/api/preferences', { key: 'x', origin: 'w1' })).statusCode).toBe(
      400,
    );
    stop();
  });
});
