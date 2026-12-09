/**
 * TEMPORARY fixture of `GET /api/impact` (M7 WP3), used by the web tests and, while
 * `USE_IMPACT_FIXTURE` in `useImpact.ts` is on, instead of the server. All paths are invented.
 *
 * The graph is static: a query only changes the echoed focus, depths and toggles, so re-focusing
 * moves the accent ring but not the badges. The real endpoint (WP2) replaces it in WP4.
 */
import type { FileNode, GraphSymbol, ReviewGraph, SymbolKind } from '@graph-review/core';
import {
  encodeGraph,
  type ImpactMeta,
  type ImpactNodeInfo,
  type ImpactQuery,
  type ImpactResponse,
} from '@graph-review/core/protocol';

export const FIXTURE_CHANGE_SET = 'cs-fixture';

export const FIXTURE_PATHS = {
  page: 'web/src/pages/checkout/CheckoutPage.tsx',
  client: 'web/src/generated/api/OrdersClient.ts',
  endpoints: 'src/Api/Endpoints/OrderEndpoints.cs',
  handler: 'src/Application/Orders/PlaceOrderHandler.cs',
  service: 'src/Application/Orders/OrderService.cs',
  repositoryInterface: 'src/Application/Orders/IOrderRepository.cs',
  order: 'src/Domain/Orders/Order.cs',
  repository: 'src/Infrastructure/Orders/OrderRepository.cs',
  test: 'tests/Application.Tests/OrderServiceTests.cs',
} as const;

const P = FIXTURE_PATHS;
const symbols: GraphSymbol[] = [];

function sym(
  path: string,
  name: string,
  kind: SymbolKind,
  parentId: string | null,
  line: number,
): string {
  const id = `${path}#${parentId ? `${parentId.slice(parentId.indexOf('#') + 1)}.` : ''}${name}`;
  symbols.push({
    id,
    name,
    qualifiedName: name,
    kind,
    path,
    parentId,
    signature: null,
    range: { startLine: line, endLine: line + 4 },
  });
  return id;
}

const pageComponent = sym(P.page, 'CheckoutPage', 'component', null, 3);
const pageSubmit = sym(P.page, 'submitOrder', 'function', null, 20);
const pageSummary = sym(P.page, 'renderSummary', 'function', null, 40);
const clientClass = sym(P.client, 'OrdersClient', 'class', null, 1);
const clientPlace = sym(P.client, 'placeOrder', 'method', clientClass, 10);
const endpointsClass = sym(P.endpoints, 'OrderEndpoints', 'class', null, 5);
const endpointsPost = sym(P.endpoints, 'PostOrder', 'method', endpointsClass, 12);
const endpointsGet = sym(P.endpoints, 'GetOrders', 'method', endpointsClass, 30);
const handlerClass = sym(P.handler, 'PlaceOrderHandler', 'class', null, 4);
const handlerHandle = sym(P.handler, 'Handle', 'method', handlerClass, 9);
const serviceClass = sym(P.service, 'OrderService', 'class', null, 6);
const servicePlace = sym(P.service, 'PlaceOrder', 'method', serviceClass, 14);
const serviceCancel = sym(P.service, 'CancelOrder', 'method', serviceClass, 40);
const repoInterface = sym(P.repositoryInterface, 'IOrderRepository', 'interface', null, 3);
const repoInterfaceSave = sym(P.repositoryInterface, 'Save', 'method', repoInterface, 5);
const orderClass = sym(P.order, 'Order', 'class', null, 3);
const orderPlace = sym(P.order, 'Place', 'method', orderClass, 20);
const repoClass = sym(P.repository, 'OrderRepository', 'class', null, 7);
const repoSave = sym(P.repository, 'Save', 'method', repoClass, 15);
const repoLoad = sym(P.repository, 'Load', 'method', repoClass, 40);
const testClass = sym(P.test, 'OrderServiceTests', 'class', null, 8);
const testPlaces = sym(P.test, 'PlacesOrder', 'method', testClass, 12);

const symbolsOf = (path: string) => symbols.filter((s) => s.path === path).map((s) => s.id);

function node(path: string, column: number | null, extra: Partial<FileNode> = {}): FileNode {
  return {
    kind: 'file',
    id: path,
    path,
    changed: false,
    status: null,
    additions: 0,
    deletions: 0,
    category: 'source',
    group: column === null ? 'test' : 'flow',
    layer: null,
    column,
    entryPoint: false,
    language: path.endsWith('.cs') ? 'csharp' : 'typescript',
    symbolIds: symbolsOf(path),
    collapsedInto: null,
    subject: null,
    preview: [],
    ...extra,
  };
}

let edgeCount = 0;
function edge(
  from: string,
  to: string,
  kind: 'call' | 'bridge' | 'implement' = 'call',
): ReviewGraph['edges'][number] {
  const source = symbols.find((s) => s.id === from);
  const target = symbols.find((s) => s.id === to);
  if (!source || !target) throw new Error(`fixture edge ${from} -> ${to}`);
  edgeCount++;
  return {
    id: `fixture-edge-${edgeCount}`,
    kind,
    confidence: kind === 'bridge' ? 'likely' : 'exact',
    from: { symbolId: from, path: source.path, line: source.range.startLine + 1 },
    to: { symbolId: to, path: target.path },
  };
}

/** The impact graph of `OrderService.cs` (focus) with depths up 2 / down 1, decoded. */
export const FIXTURE_GRAPH: ReviewGraph = {
  nodes: [
    node(P.page, 0, { layer: 'page', entryPoint: true }),
    node(P.client, 1, { category: 'generated' }),
    node(P.endpoints, 2, { layer: 'endpoint' }),
    node(P.handler, 2, { layer: 'usecase' }),
    node(P.service, 3, {
      layer: 'service',
      changed: true,
      status: 'modified',
      additions: 12,
      deletions: 3,
      preview: [
        { kind: 'add', text: '    var order = Order.Place(request.Items);' },
        { kind: 'del', text: '    var order = new Order(request.Items);' },
      ],
    }),
    node(P.repositoryInterface, 4, { layer: 'service' }),
    node(P.order, 4, { changed: true, status: 'modified', additions: 9, deletions: 0 }),
    node(P.repository, 5, { layer: 'store' }),
    node(P.test, null, { category: 'test', subject: P.service }),
  ],
  edges: [
    edge(pageSubmit, clientPlace),
    edge(clientPlace, endpointsPost, 'bridge'),
    edge(endpointsPost, servicePlace),
    edge(handlerHandle, servicePlace),
    edge(servicePlace, repoInterfaceSave),
    edge(repoInterfaceSave, repoSave, 'implement'),
    edge(servicePlace, orderPlace),
    edge(testPlaces, servicePlace),
  ],
  symbols: Object.fromEntries(symbols.map((s) => [s.id, s])),
  changes: {
    [servicePlace]: { status: 'modified', additions: 12, deletions: 3 },
    [orderPlace]: { status: 'added', additions: 9, deletions: 0 },
  },
};

function info(
  distance: number,
  onPath: string[],
  extra: Partial<ImpactNodeInfo> = {},
): ImpactNodeInfo {
  return {
    distance,
    direction: distance < 0 ? 'up' : distance > 0 ? 'down' : 'focus',
    passThrough: false,
    symbols: onPath,
    stubs: { callers: 0, callees: 0 },
    ...extra,
  };
}

/** Metadata matching {@link FIXTURE_GRAPH}; `shown < total` so the budget banner shows. */
export const FIXTURE_META: ImpactMeta = {
  focus: { path: P.service, symbolId: null },
  seeds: [servicePlace],
  fallback: false,
  note: null,
  up: 2,
  down: 1,
  typeUses: false,
  guesses: false,
  nodes: {
    [P.page]: info(-2, [pageSubmit], { stubs: { callers: 2, callees: 0 } }),
    // The generated client is a free hop: same distance as the endpoint it bridges to.
    [P.client]: info(-1, [clientPlace], { passThrough: true }),
    [P.endpoints]: info(-1, [endpointsPost]),
    [P.handler]: info(-1, [handlerHandle], { stubs: { callers: 4, callees: 0 } }),
    [P.service]: info(0, [servicePlace], { stubs: { callers: 1, callees: 0 } }),
    [P.repositoryInterface]: info(1, [repoInterfaceSave], { passThrough: true }),
    [P.order]: info(1, [orderPlace]),
    [P.repository]: info(1, [repoSave], { stubs: { callers: 0, callees: 3 } }),
    [P.test]: info(-1, [testPlaces]),
  },
  shown: 9,
  total: 14,
  tests: 1,
};

/**
 * A fixture response for `query`: the static graph, with the query's focus, depths and toggles
 * echoed in the metadata (absent depths: the fixture's 2 / 1, like a config default would be).
 */
export function impactFixtureResponse(query?: Partial<ImpactQuery>): ImpactResponse {
  const meta: ImpactMeta = {
    ...FIXTURE_META,
    focus: query?.path
      ? { path: query.path, symbolId: query.symbol ?? null }
      : { ...FIXTURE_META.focus },
    up: query?.up ? Number(query.up) : FIXTURE_META.up,
    down: query?.down ? Number(query.down) : FIXTURE_META.down,
    typeUses: query?.typeUses === 'true',
    guesses: query?.guesses === 'true',
  };
  return {
    changeSetId: query?.changeSet ?? FIXTURE_CHANGE_SET,
    graph: encodeGraph(FIXTURE_GRAPH),
    impact: meta,
  };
}

/** Exposed for tests: symbol ids of the fixture. */
export const FIXTURE_SYMBOLS = {
  pageComponent,
  pageSubmit,
  pageSummary,
  clientPlace,
  endpointsPost,
  endpointsGet,
  handlerHandle,
  serviceClass,
  servicePlace,
  serviceCancel,
  repoInterfaceSave,
  orderPlace,
  repoSave,
  repoLoad,
  testPlaces,
} as const;
