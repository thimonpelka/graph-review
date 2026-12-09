import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createAnalysisHost,
  createDefaultAnalyzers,
  ProjectIndexer,
} from '@graph-review/analyzers';
import {
  decodeGraph,
  type ApiError,
  type GraphResponse,
  type ImpactResponse,
} from '@graph-review/core';
import { GitRepository } from '@graph-review/git';
import {
  createApp,
  LocalGraphService,
  ReviewSession,
  type GraphJob,
  type GraphService,
} from '@graph-review/server';
import { REVIEW_SCHEMA, Store, UI_STATE_SCHEMA } from '@graph-review/store';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createGraphFixture, type GraphFixture } from '../../../test-utils/graph-fixture.js';

const USE_CASE = 'api/UseCases/SubmitOrderUseCase.cs';
const SERVICE = 'api/Services/OrderService.cs';
const STORE = 'api/Stores/OrderStore.cs';
const LEGACY_LOAD = `${STORE}#Shop.Api.Stores.OrderStore.LegacyLoadAsync`;

describe('impact API on the fixture repository', () => {
  let fixture: GraphFixture;
  let repo: GitRepository;
  let cacheDir: string;
  /** Analyses and graphs; a file, so a "restart" reopens it. */
  let cachePath: string;
  let store: Store;
  let indexer: ProjectIndexer;
  let app: FastifyInstance;

  const openIndexer = (cache: Store) =>
    new ProjectIndexer(
      createDefaultAnalyzers(createAnalysisHost({ threads: 0 })),
      cache.cache('analysis'),
    );

  const startApp = async (graphs: GraphService) => {
    const session = await ReviewSession.create(
      repo,
      { kind: 'refs', base: 'main', head: 'feature', mode: 'three-dot' },
      {
        version: 'test',
        remote: 'origin',
        maxBlobBytes: 1 << 20,
        graphs,
        reviewStore: Store.open(':memory:', [REVIEW_SCHEMA, UI_STATE_SCHEMA]),
        viewedClient: null,
        commentsClient: null,
      },
    );
    return createApp({ session });
  };

  const request = (server: FastifyInstance, url: string) =>
    server.inject({ method: 'GET', url, headers: { host: 'localhost' } });

  const impact = async (query: string, server = app) => {
    const response = await request(server, `/api/impact?changeSet=all&${query}`);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<ImpactResponse>();
  };

  /** The job the session builds, captured from a recording service. */
  const graphJob = async () => {
    let captured: GraphJob | undefined;
    const recording: GraphService = {
      build: async (job) => {
        captured ??= job;
        return new Promise<GraphResponse>(() => {});
      },
      impactIndex: () => new Promise(() => {}),
      dispose: async () => {},
    };
    const server = await startApp(recording);
    await vi.waitFor(() => expect(captured).toBeDefined());
    await server.close();
    return captured;
  };

  beforeAll(async () => {
    fixture = createGraphFixture();
    repo = await GitRepository.open(fixture.repo.root);
    cacheDir = mkdtempSync(join(tmpdir(), 'graph-review-impact-cache-'));
    cachePath = join(cacheDir, 'cache.sqlite');
    store = Store.open(cachePath);
    indexer = openIndexer(store);
    app = await startApp(new LocalGraphService(repo, indexer, store.cache('graph')));
  });

  afterAll(async () => {
    await app.close();
    store.close();
    await repo.dispose();
    fixture.repo.cleanup();
    rmSync(cacheDir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('rejects depths that are not integers of at least 1', async () => {
    for (const value of ['0', '-1', 'abc', '1.5', '']) {
      for (const param of ['up', 'down']) {
        const response = await request(
          app,
          `/api/impact?changeSet=all&path=${SERVICE}&${param}=${value}`,
        );
        expect(response.statusCode, `${param}=${value}`).toBe(400);
        expect(response.json<ApiError>()).toMatchObject({ error: 'bad_request' });
      }
    }
    const flag = await request(app, `/api/impact?changeSet=all&path=${SERVICE}&typeUses=yes`);
    expect(flag.statusCode).toBe(400);
    const noPath = await request(app, '/api/impact?changeSet=all');
    expect(noPath.statusCode).toBe(400);
  });

  it('answers a changed file with its callers and callees, depths from the config', async () => {
    const body = await impact(`path=${SERVICE}`);
    expect(body.changeSetId).toBe('all');
    expect(body.impact).toMatchObject({
      focus: { path: SERVICE, symbolId: null },
      fallback: false,
      note: null,
      up: 1,
      down: 1,
      typeUses: false,
      guesses: false,
    });
    expect(body.impact.seeds).toContain(`${SERVICE}#Shop.Api.Services.OrderService.SubmitAsync`);
    expect(body.impact.nodes[SERVICE]).toMatchObject({ distance: 0, direction: 'focus' });
    expect(body.impact.nodes[STORE]).toMatchObject({ distance: 1, direction: 'down' });
    // Through the interface: an `implement` hop is free.
    expect(body.impact.nodes[USE_CASE]).toMatchObject({ distance: -1, direction: 'up' });
    const graph = decodeGraph(body.graph);
    expect(graph.nodes.map((n) => n.id).sort()).toEqual(Object.keys(body.impact.nodes).sort());
    expect(body.impact.shown).toBe(graph.nodes.length);
  });

  it('applies explicit depths and toggles', async () => {
    const body = await impact(`path=${SERVICE}&up=3&down=2&typeUses=true&guesses=false`);
    expect(body.impact).toMatchObject({ up: 3, down: 2, typeUses: true, guesses: false });
    const one = await impact(`path=${SERVICE}`);
    expect(body.impact.total).toBeGreaterThan(one.impact.total);
  });

  it('seeds a deleted symbol and finds its caller through the base-side edges', async () => {
    const body = await impact(`path=${STORE}&symbol=${encodeURIComponent(LEGACY_LOAD)}`);
    expect(body.impact.focus).toEqual({ path: STORE, symbolId: LEGACY_LOAD });
    expect(body.impact.seeds).toEqual([LEGACY_LOAD]);
    expect(body.impact.nodes[SERVICE]).toMatchObject({ distance: -1, direction: 'up' });
    expect(body.impact.nodes[SERVICE]?.symbols).toContain(
      `${SERVICE}#Shop.Api.Services.OrderService.ListAsync`,
    );
  });

  it('answers 404 for an unknown change set, path or symbol', async () => {
    for (const query of [
      'changeSet=nope&path=api/Stores/OrderStore.cs',
      'changeSet=all&path=nope/missing.ts',
      `changeSet=all&path=${STORE}&symbol=${encodeURIComponent(`${STORE}#Nope`)}`,
      `changeSet=all&path=${STORE}&symbol=${encodeURIComponent(`${SERVICE}#Shop.Api.Services.OrderService`)}`,
    ]) {
      const response = await request(app, `/api/impact?${query}`);
      expect(response.statusCode, query).toBe(404);
      expect(response.json<ApiError>()).toMatchObject({ error: 'not_found' });
    }
  });

  it('serves the index from the cache after a restart, without rebuilding', async () => {
    const before = await impact(`path=${SERVICE}&up=2`);
    await app.close();
    store.close();

    store = Store.open(cachePath);
    indexer = openIndexer(store);
    const analyze = vi.spyOn(indexer, 'analyze');
    app = await startApp(new LocalGraphService(repo, indexer, store.cache('graph')));
    const graph = await request(app, '/api/graph?changeSet=all');
    expect(graph.json<GraphResponse>().stats.cached).toBe(true);
    const after = await impact(`path=${SERVICE}&up=2`);
    expect(after).toEqual(before);
    expect(analyze).not.toHaveBeenCalled();
  });

  it('does not key the graph cache on the impact config block', async () => {
    const graphs = new LocalGraphService(repo, indexer, store.cache('graph'));
    const job = (await graphJob()) as GraphJob;
    const options = { signal: new AbortController().signal, onProgress: () => {} };
    const first = await graphs.build(job, options);
    const other = {
      ...job,
      config: { ...job.config, impact: { upstream: 4, downstream: 2, maxFiles: 10 } },
    };
    const second = await graphs.build(other, options);
    expect(second.stats.cached).toBe(true);
    expect(second.graph).toEqual(first.graph);
  });

  it('waits for a building graph and fails like /api/graph', async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const real = new LocalGraphService(repo, indexer, store.cache('graph'));
    const gated: GraphService = {
      build: async (job, options) => {
        await gate;
        return real.build(job, options);
      },
      impactIndex: (job, options) => real.impactIndex(job, options),
      dispose: async () => {},
    };
    const server = await startApp(gated);
    let settled = false;
    const pending = request(server, `/api/impact?changeSet=all&path=${SERVICE}`).then((r) => {
      settled = true;
      return r;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(settled).toBe(false);
    open();
    expect((await pending).statusCode).toBe(200);
    await server.close();

    const failing: GraphService = {
      build: () => Promise.reject(new Error('indexing failed')),
      impactIndex: () => Promise.reject(new Error('not reached')),
      dispose: async () => {},
    };
    const broken = await startApp(failing);
    const graph = await request(broken, '/api/graph?changeSet=all');
    const failed = await request(broken, `/api/impact?changeSet=all&path=${SERVICE}`);
    expect(failed.statusCode).toBe(graph.statusCode);
    expect(failed.json()).toEqual(graph.json());
    expect(failed.json<ApiError>().message).toBe('indexing failed');
    await broken.close();
  });
});
