import {
  createAnalysisHost,
  createDefaultAnalyzers,
  ProjectIndexer,
} from '@graph-review/analyzers';
import {
  decodeGraph,
  type GraphPhase,
  type GraphResponse,
  type ReviewGraph,
} from '@graph-review/core';
import { GitRepository } from '@graph-review/git';
import { createApp, LocalGraphService, ReviewSession } from '@graph-review/server';
import { REVIEW_SCHEMA, Store, UI_STATE_SCHEMA } from '@graph-review/store';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGraphFixture, type GraphFixture } from '../../../test-utils/graph-fixture.js';

const PAGE = 'web/routes/orders/page.tsx';
const HOOK = 'web/src/hooks/useSubmitOrder.ts';
const SERVICE_TS = 'web/src/api/orders.service.ts';
const CLIENT = 'web/generated/api.ts';
const ENDPOINTS = 'api/Endpoints/OrderEndpoints.cs';
const USE_CASE = 'api/UseCases/SubmitOrderUseCase.cs';
const INTERFACE = 'api/Services/IOrderService.cs';
const SERVICE = 'api/Services/OrderService.cs';
const STORE = 'api/Stores/OrderStore.cs';
const CHAIN = ['a', 'b', 'c', 'd'].map((n) => `web/src/format/${n}.ts`);

describe('graph API on the fixture repository', () => {
  let fixture: GraphFixture;
  let repo: GitRepository;
  let store: Store;
  let first: GraphResponse;
  let graph: ReviewGraph;
  let phases: GraphPhase[];

  /** Analyses are cached in `store`; graphs in `graphStore` when given. */
  const requestGraph = async (graphStore: Store | null = store) => {
    const host = createAnalysisHost({ threads: 0 });
    const indexer = new ProjectIndexer(createDefaultAnalyzers(host), store.cache('analysis'));
    const graphs = new LocalGraphService(repo, indexer, graphStore?.cache('graph') ?? null);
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
    const seen: GraphPhase[] = [];
    session.onGraphProgress((progress) => seen.push(progress.phase));
    const app = await createApp({ session });
    try {
      const response = await app.inject({
        url: '/api/graph?changeSet=all',
        headers: { host: 'localhost' },
      });
      expect(response.statusCode, response.body).toBe(200);
      return { graph: response.json<GraphResponse>(), phases: seen };
    } finally {
      await app.close();
    }
  };

  beforeAll(async () => {
    fixture = createGraphFixture();
    repo = await GitRepository.open(fixture.repo.root);
    store = Store.open(':memory:');
    ({ graph: first, phases } = await requestGraph());
    graph = decodeGraph(first.graph);
  });

  afterAll(async () => {
    store.close();
    await repo.dispose();
    fixture.repo.cleanup();
  });

  it('lays out the changed stack left to right with layer bands and side groups', () => {
    const nodes = graph.nodes.map((node) =>
      node.kind === 'collapsed'
        ? [node.id, 'flow', node.column, node.paths.join(' ')]
        : [
            node.id,
            node.group,
            node.column,
            node.collapsedInto ?? node.subject ?? (node.entryPoint ? 'entry' : ''),
          ],
    );
    expect(nodes).toEqual([
      [PAGE, 'flow', 0, 'entry'],
      [HOOK, 'flow', 1, ''],
      [`collapsed:${CHAIN[0]}`, 'flow', 2, CHAIN.join(' ')],
      [SERVICE_TS, 'flow', 2, ''],
      [CHAIN[0], 'flow', 2, `collapsed:${CHAIN[0]}`],
      [CLIENT, 'flow', 3, ''],
      [CHAIN[1], 'flow', 3, `collapsed:${CHAIN[0]}`],
      [ENDPOINTS, 'flow', 4, ''],
      [CHAIN[2], 'flow', 4, `collapsed:${CHAIN[0]}`],
      [USE_CASE, 'flow', 5, ''],
      [CHAIN[3], 'flow', 5, `collapsed:${CHAIN[0]}`],
      [INTERFACE, 'flow', 6, ''],
      ['web/src/telemetry.ts', 'flow', 6, ''],
      [SERVICE, 'flow', 7, ''],
      [STORE, 'flow', 8, ''],
      ['api/Tests/SubmitOrderUseCaseTests.cs', 'test', null, USE_CASE],
      ['web/generated/version.ts', 'generated', null, ''],
      ['docs/notes.md', 'unconnected', null, ''],
    ]);
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    expect(byId.get(CLIENT)).toMatchObject({ category: 'generated', changed: true, layer: null });
    expect(byId.get(CHAIN[1]!)).toMatchObject({ changed: false, status: null, preview: [] });
    expect(byId.get(STORE)).toMatchObject({
      layer: 'store',
      status: 'modified',
      additions: 3,
      deletions: 1,
    });
  });

  it('connects the chain from call sites to callees with confidences', () => {
    const crossFile = graph.edges
      .filter((e) => e.from.path !== e.to.path)
      .map((e) => `${e.from.symbolId} -> ${e.to.symbolId} ${e.kind}/${e.confidence}`);
    const ns = 'Shop.Api';
    expect(crossFile).toEqual([
      `${ENDPOINTS}#${ns}.Endpoints.OrderEndpoints.HandleSubmitAsync -> ${USE_CASE}#${ns}.UseCases.SubmitOrderUseCase.ExecuteAsync call/exact`,
      `${ENDPOINTS}#${ns}.Endpoints.OrderEndpoints.HandleSubmitAsync -> ${USE_CASE}#${ns}.UseCases.SubmitOrderUseCase reference/exact`,
      `${INTERFACE}#${ns}.Services.IOrderService -> ${SERVICE}#${ns}.Services.OrderService implement/exact`,
      `${INTERFACE}#${ns}.Services.IOrderService.ListAsync -> ${SERVICE}#${ns}.Services.OrderService.ListAsync implement/exact`,
      `${INTERFACE}#${ns}.Services.IOrderService.SubmitAsync -> ${SERVICE}#${ns}.Services.OrderService.SubmitAsync implement/exact`,
      `${SERVICE}#${ns}.Services.OrderService -> ${STORE}#${ns}.Stores.OrderStore reference/exact`,
      // Resolved at the base revision: the deleted method keeps its caller.
      `${SERVICE}#${ns}.Services.OrderService.ListAsync -> ${STORE}#${ns}.Stores.OrderStore.LegacyLoadAsync call/exact`,
      `${SERVICE}#${ns}.Services.OrderService.ListAsync -> ${STORE}#${ns}.Stores.OrderStore.LoadAsync call/exact`,
      `${SERVICE}#${ns}.Services.OrderService.SubmitAsync -> ${STORE}#${ns}.Stores.OrderStore.SaveAsync call/exact`,
      `api/Tests/SubmitOrderUseCaseTests.cs#${ns}.Tests.SubmitOrderUseCaseTests.Submits -> ${USE_CASE}#${ns}.UseCases.SubmitOrderUseCase construct/exact`,
      `${USE_CASE}#${ns}.UseCases.SubmitOrderUseCase -> ${INTERFACE}#${ns}.Services.IOrderService reference/exact`,
      `${USE_CASE}#${ns}.UseCases.SubmitOrderUseCase.ExecuteAsync -> ${INTERFACE}#${ns}.Services.IOrderService.SubmitAsync call/exact`,
      `${CLIENT}#paths.GET /api/orders -> ${ENDPOINTS}#${ns}.Endpoints.OrderEndpoints.Map/GET api/orders bridge/exact`,
      `${CLIENT}#paths.POST /api/orders/{id}/submit -> ${ENDPOINTS}#${ns}.Endpoints.OrderEndpoints.Map/POST api/orders/{id}/submit bridge/exact`,
      `${PAGE}#OrdersPage -> ${HOOK}#useSubmitOrder call/exact`,
      `${SERVICE_TS}#submitOrder -> ${CLIENT}#paths.POST /api/orders/{id}/submit call/exact`,
      `${CHAIN[0]}#formatOrderId -> ${CHAIN[1]}#padB call/exact`,
      `${CHAIN[1]}#padB -> ${CHAIN[2]}#padC call/exact`,
      `${CHAIN[2]}#padC -> ${CHAIN[3]}#padD call/exact`,
      `${CHAIN[3]}#padD -> web/src/telemetry.ts#track call/exact`,
      `${HOOK}#useSubmitOrder -> ${SERVICE_TS}#submitOrder call/exact`,
      `${HOOK}#useSubmitOrder -> ${CHAIN[0]}#formatOrderId call/exact`,
    ]);
    const endpoint = `${ENDPOINTS}#${ns}.Endpoints.OrderEndpoints.Map/POST api/orders/{id}/submit`;
    expect(graph.edges.find((e) => e.from.symbolId === endpoint)).toMatchObject({
      kind: 'call',
      confidence: 'exact',
      to: { symbolId: `${ENDPOINTS}#${ns}.Endpoints.OrderEndpoints.HandleSubmitAsync` },
      from: { line: 14 },
    });
  });

  it('maps hunks to added, modified and deleted symbols', () => {
    const { changes, symbols } = graph;
    expect(changes[`${STORE}#Shop.Api.Stores.OrderStore.LegacyLoadAsync`]).toEqual({
      status: 'deleted',
      additions: 0,
      deletions: 1,
    });
    expect(symbols[`${STORE}#Shop.Api.Stores.OrderStore.LegacyLoadAsync`]?.kind).toBe('method');
    expect(changes[`${SERVICE}#Shop.Api.Services.OrderService.ListAsync`]).toEqual({
      status: 'modified',
      additions: 1,
      deletions: 1,
    });
    expect(changes[`${CLIENT}#paths.POST /api/orders/{id}/submit`]?.status).toBe('added');
    expect(changes[`${CLIENT}#paths.GET /api/orders`]).toBeUndefined();
    expect(symbols[`${CLIENT}#paths.POST /api/orders/{id}/submit`]).toMatchObject({
      kind: 'endpoint',
      parentId: `${CLIENT}#paths`,
    });
  });

  it('reports progress and is deterministic, re-parsing nothing on a warm cache', async () => {
    expect(phases[0]).toBe('listing');
    expect(phases).toContain('parsing');
    expect(phases.at(-1)).toBe('building');
    expect(first.stats).toMatchObject({ cached: false });
    expect(first.stats.parsedFiles).toBeGreaterThan(0);
    const recomputed = await requestGraph(null);
    expect(recomputed.graph.stats).toMatchObject({ parsedFiles: 0, cached: false });
    expect(recomputed.graph.graph).toEqual(first.graph);
  });

  it('answers an identical request from the graph cache', async () => {
    const cached = await requestGraph();
    expect(cached.phases).toEqual([]);
    expect(cached.graph).toEqual({ ...first, stats: { ...first.stats, cached: true } });
  });
});
