import type { FileNode, SymbolChange } from '../model/graph.js';
import type { SymbolId } from '../model/symbol.js';
import type { GraphEdge, GraphSymbol, ReviewGraph } from '../protocol/graph-wire.js';
import type { ImpactDirection, ImpactMeta, ImpactNodeInfo } from '../protocol/impact.js';
import { IMPACT_CONFIDENCES, IMPACT_EDGE_KINDS, type ImpactIndex } from './impact-index.js';
import type { ImpactSeeds } from './seeds.js';

export interface ImpactOptions {
  /** Caller depth, ≥ 1. */
  up: number;
  /** Callee depth, ≥ 1. */
  down: number;
  /** Also follow `reference` and `inherit` edges. */
  typeUses: boolean;
  /** Also follow `guess` edges. */
  guesses: boolean;
  /** Most cards shown, the focus included. */
  maxFiles: number;
}

export interface ImpactResult {
  /** Same shape as the review graph; encode it with `encodeGraph` for the wire. */
  graph: ReviewGraph;
  meta: ImpactMeta;
}

/** Free hops (interfaces, generated files) allowed in a row before one counts again. */
export const MAX_FREE_HOPS = 3;

export const FALLBACK_NOTE = 'no changed symbols, showing whole file';

const ALWAYS_FOLLOWED = ['call', 'construct', 'bridge', 'implement'];
const TYPE_USES = ['reference', 'inherit'];
const IMPLEMENT = IMPACT_EDGE_KINDS.indexOf('implement');
const GUESS = IMPACT_CONFIDENCES.indexOf('guess');

type Pass = 'up' | 'down';

interface Entry {
  symbol: number;
  /** File changes on the way here (free hops included): the card's column offset. */
  steps: number;
  /** The edge the symbol was reached through; -1 for seeds. */
  via: number;
}

interface Reach {
  symbol: number;
  /** Counted depth. */
  depth: number;
  /** Free hops in a row that led here. */
  run: number;
  steps: number;
  via: number;
}

interface PassResult {
  /** Reached symbols in the order they were settled (nearest first). */
  reached: Reach[];
  bySymbol: Map<number, Reach>;
  /** Followed edges whose step stayed within the depth. */
  edges: Set<number>;
}

/**
 * Breadth-first over symbols from the seeds, against the edges (`up`, callers) or along them
 * (`down`, callees). Every step counts 1 except free hops: a step within a file, and (at most
 * {@link MAX_FREE_HOPS} in a row) an `implement` step or a step into a generated file. Each
 * symbol is settled once, at its smallest (depth, free run); cycles therefore terminate.
 * Upstream, test files are leaves.
 */
function traverse(
  index: ImpactIndex,
  seeds: readonly number[],
  pass: Pass,
  limit: number,
  follows: (edge: number) => boolean,
  isLeaf: (symbol: number) => boolean,
): PassResult {
  const reached: Reach[] = [];
  const bySymbol = new Map<number, Reach>();
  const edges = new Set<number>();
  const generated = (file: number) => index.fileAt(file).category === 'generated';

  let levels: Entry[][] = [seeds.map((symbol) => ({ symbol, steps: 0, via: -1 }))];
  for (let depth = 0; depth <= limit; depth++) {
    const next: Entry[] = [];
    for (let run = 0; run <= MAX_FREE_HOPS; run++) {
      const queue = levels[run] ?? [];
      // Same-file steps append to the queue being walked.
      for (let i = 0; i < queue.length; i++) {
        const entry = queue[i];
        if (!entry || bySymbol.has(entry.symbol)) continue;
        const reach: Reach = { ...entry, depth, run };
        reached.push(reach);
        bySymbol.set(entry.symbol, reach);
        if (isLeaf(entry.symbol)) continue;

        const file = index.fileOf(entry.symbol);
        const candidates =
          pass === 'up' ? index.incoming(entry.symbol) : index.outgoing(entry.symbol);
        for (const edge of candidates) {
          if (!follows(edge)) continue;
          const neighbour = pass === 'up' ? index.edgeFrom(edge) : index.edgeTo(edge);
          const neighbourFile = index.fileOf(neighbour);
          let nextDepth = depth;
          let nextRun = run;
          if (neighbourFile !== file) {
            const free = index.edgeKind(edge) === IMPLEMENT || generated(neighbourFile);
            if (free && run < MAX_FREE_HOPS) nextRun = run + 1;
            else {
              nextDepth = depth + 1;
              nextRun = 0;
            }
          }
          if (nextDepth > limit) continue;
          edges.add(edge);
          if (bySymbol.has(neighbour)) continue;
          const target = nextDepth === depth ? (levels[nextRun] ??= []) : next;
          target.push({
            symbol: neighbour,
            steps: entry.steps + (neighbourFile === file ? 0 : 1),
            via: edge,
          });
        }
      }
    }
    if (next.length === 0) break;
    levels = [next];
  }
  return { reached, bySymbol, edges };
}

interface Card {
  file: number;
  direction: ImpactDirection;
  /** The nearest reached symbol of the file (in the chosen direction). */
  key: Reach;
  /** Position of `key` in its pass, for a stable nearest-first order. */
  order: number;
  test: boolean;
  /** Reached symbols per pass. */
  up: number[];
  down: number[];
}

const compareKeys = (a: Card, b: Card) =>
  a.key.depth - b.key.depth ||
  a.key.run - b.key.run ||
  (a.direction === b.direction ? 0 : a.direction === 'up' ? -1 : 1) ||
  a.order - b.order;

/**
 * The impact graph of `seeds`: callers up to `up` steps away and callees up to `down` steps
 * away, across the whole index, as file cards in the review graph's shape. Columns are the
 * signed number of file hops (callers left of the focus, callees right, normalized to start at
 * 0); test files reached upstream form the `test` group. At most `maxFiles` cards are kept,
 * nearest first. Pure.
 */
export function computeImpact(
  index: ImpactIndex,
  seeds: ImpactSeeds,
  options: ImpactOptions,
): ImpactResult {
  const focus = index.fileIndex(seeds.path);
  if (focus === undefined) throw new Error(`impact index does not know ${seeds.path}`);
  const seedSymbols = seeds.seeds
    .map((id) => index.symbolIndex(id))
    .filter((s): s is number => s !== undefined);

  const followed = new Set([...ALWAYS_FOLLOWED, ...(options.typeUses ? TYPE_USES : [])]);
  const kinds = IMPACT_EDGE_KINDS.map((kind) => followed.has(kind));
  const follows = (edge: number) =>
    (kinds[index.edgeKind(edge)] ?? false) &&
    (options.guesses || index.edgeConfidence(edge) !== GUESS);
  const isTest = (file: number) => index.fileAt(file).category === 'test';
  // Edges touching a deleted symbol are base-side: calls the change removed. They lead to the
  // former callers of deleted symbols upstream, but are no longer callees downstream.
  const deleted = (symbol: number) => index.change(symbol)?.status === 'deleted';
  const followsDown = (edge: number) =>
    follows(edge) && !deleted(index.edgeFrom(edge)) && !deleted(index.edgeTo(edge));

  const up = traverse(index, seedSymbols, 'up', options.up, follows, (symbol) => {
    const file = index.fileOf(symbol);
    return file !== focus && isTest(file);
  });
  const down = traverse(index, seedSymbols, 'down', options.down, followsDown, () => false);

  const cards = new Map<number, Card>();
  const collect = (result: PassResult, pass: Pass) => {
    result.reached.forEach((reach, order) => {
      const file = index.fileOf(reach.symbol);
      let card = cards.get(file);
      if (!card) {
        card = {
          file,
          direction: file === focus ? 'focus' : pass,
          key: reach,
          order,
          test: false,
          up: [],
          down: [],
        };
        cards.set(file, card);
      } else if (card.direction !== 'focus' && card[pass].length === 0) {
        // The nearer direction wins; tests reached upstream stay tests.
        const candidate: Card = { ...card, direction: pass, key: reach, order };
        const keepTest = card.direction === 'up' && isTest(file);
        if (!keepTest && compareKeys(candidate, card) < 0) {
          card.direction = pass;
          card.key = reach;
          card.order = order;
        }
      }
      card[pass].push(reach.symbol);
    });
  };
  collect(up, 'up');
  collect(down, 'down');
  if (!cards.has(focus)) {
    const empty: Reach = { symbol: -1, depth: 0, run: 0, steps: 0, via: -1 };
    cards.set(focus, {
      file: focus,
      direction: 'focus',
      key: empty,
      order: 0,
      test: false,
      up: [],
      down: [],
    });
  }
  for (const card of cards.values()) card.test = card.direction === 'up' && isTest(card.file);

  const others = [...cards.values()].filter((c) => c.file !== focus).sort(compareKeys);
  const focusCard = cards.get(focus);
  const shownCards = [
    ...(focusCard ? [focusCard] : []),
    ...others.slice(0, Math.max(0, options.maxFiles - 1)),
  ];
  const shown = new Set(shownCards.map((c) => c.file));

  const traversed = [...new Set([...up.edges, ...down.edges])].filter(
    (edge) =>
      shown.has(index.fileOf(index.edgeFrom(edge))) && shown.has(index.fileOf(index.edgeTo(edge))),
  );
  const implementSources = new Set(
    traversed.filter((e) => index.edgeKind(e) === IMPLEMENT).map((e) => index.edgeFrom(e)),
  );

  const unshownNeighbours = (symbols: readonly number[], pass: Pass, own: number) => {
    const files = new Set<number>();
    for (const symbol of symbols) {
      const candidates = pass === 'up' ? index.incoming(symbol) : index.outgoing(symbol);
      for (const edge of candidates) {
        if (!(pass === 'up' ? follows(edge) : followsDown(edge))) continue;
        const file = index.fileOf(pass === 'up' ? index.edgeFrom(edge) : index.edgeTo(edge));
        if (file !== own && !shown.has(file)) files.add(file);
      }
    }
    return files.size;
  };

  const signed = (card: Card, value: number) =>
    card.direction === 'up' && value > 0 ? -value : card.direction === 'down' ? value : 0;
  const minColumn = Math.min(
    0,
    ...shownCards.filter((c) => !c.test).map((c) => signed(c, c.key.steps)),
  );

  const symbols: Record<SymbolId, GraphSymbol> = {};
  const addSymbol = (symbol: number) => {
    let current: GraphSymbol | undefined = index.symbolAt(symbol);
    while (current && !symbols[current.id]) {
      symbols[current.id] = current;
      const parent: number | undefined =
        current.parentId === null ? undefined : index.symbolIndex(current.parentId);
      current = parent === undefined ? undefined : index.symbolAt(parent);
    }
  };

  const nodes: FileNode[] = [];
  const infos: Record<string, ImpactNodeInfo> = {};
  for (const card of shownCards) {
    const file = index.fileAt(card.file);
    const fileSymbols = index.symbolsOf(card.file);
    const onPath = new Set([...card.up, ...card.down]);
    const pathSymbols = fileSymbols.filter((s) => onPath.has(s));
    const listed = file.status !== null ? fileSymbols : pathSymbols;
    for (const symbol of listed) addSymbol(symbol);

    let subject: string | null = null;
    if (card.test && card.key.via >= 0) subject = index.symbolAt(index.edgeTo(card.key.via)).path;
    const passThrough =
      card.direction !== 'focus' &&
      !card.test &&
      (file.category === 'generated' ||
        (pathSymbols.length > 0 && pathSymbols.every((s) => implementSources.has(s))));

    nodes.push({
      kind: 'file',
      id: file.path,
      path: file.path,
      changed: file.status !== null,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      category: file.category,
      group: card.test ? 'test' : 'flow',
      layer: file.layer,
      column: card.test ? null : signed(card, card.key.steps) - minColumn,
      entryPoint: false,
      language: file.language,
      symbolIds: listed.map((s) => index.symbolAt(s).id),
      collapsedInto: null,
      subject,
      preview: file.preview,
    });
    infos[file.path] = {
      distance: signed(card, card.key.depth),
      direction: card.direction,
      passThrough,
      symbols: pathSymbols.map((s) => index.symbolAt(s).id),
      stubs: {
        callers:
          card.direction === 'down' || card.test ? 0 : unshownNeighbours(card.up, 'up', card.file),
        callees: card.direction === 'up' ? 0 : unshownNeighbours(card.down, 'down', card.file),
      },
    };
  }

  const edges: GraphEdge[] = traversed.map((edge) => {
    addSymbol(index.edgeFrom(edge));
    addSymbol(index.edgeTo(edge));
    return index.edge(edge);
  });
  edges.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const changes: Record<SymbolId, SymbolChange> = {};
  for (const id of Object.keys(symbols).sort()) {
    const symbol = index.symbolIndex(id);
    const change = symbol === undefined ? undefined : index.change(symbol);
    if (change) changes[id] = change;
  }

  nodes.sort(
    (a, b) =>
      (a.group === b.group ? 0 : a.group === 'flow' ? -1 : 1) ||
      (a.column ?? 0) - (b.column ?? 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  return {
    graph: { nodes, edges, symbols, changes },
    meta: {
      focus: { path: seeds.path, symbolId: seeds.symbolId },
      seeds: seedSymbols.map((s) => index.symbolAt(s).id),
      fallback: seeds.fallback,
      note: seeds.fallback ? FALLBACK_NOTE : null,
      up: options.up,
      down: options.down,
      typeUses: options.typeUses,
      guesses: options.guesses,
      nodes: infos,
      shown: shownCards.length,
      total: cards.size,
      tests: [...cards.values()].filter((c) => c.test).length,
    },
  };
}
