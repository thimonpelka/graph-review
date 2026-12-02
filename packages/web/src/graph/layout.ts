import type { ElkNode, ElkPort } from 'elkjs/lib/elk.bundled.js';
import type { LayoutRequest, LayoutResponse } from './layout.worker.js';
import { CARD, HEADER_HANDLE, rowOffset, type Card, type GraphView } from './model.js';

export interface Point {
  x: number;
  y: number;
}

export interface Frame {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Layout {
  /** Absolute positions of flow cards; frame-relative positions of grouped cards. */
  positions: Map<string, Point>;
  frames: Frame[];
  /** Grouped card id -> frame id. */
  parents: Map<string, string>;
}

const FRAME = { padding: 16, label: 34, gap: 16, spacing: 64 } as const;
const GROUP_LABELS = { test: 'Tests', generated: 'Generated', unconnected: 'Unconnected' } as const;

/** One worker per layout, so a superseded layout can be stopped instead of queueing. */
function runElk(graph: ElkNode, signal: AbortSignal): Promise<Record<string, Point>> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./layout.worker.ts', import.meta.url), { type: 'module' });
    const stop = () => {
      worker.terminate();
      reject(new DOMException('layout superseded', 'AbortError'));
    };
    signal.addEventListener('abort', stop, { once: true });
    worker.onmessage = (message: MessageEvent<LayoutResponse>) => {
      signal.removeEventListener('abort', stop);
      worker.terminate();
      if ('error' in message.data) reject(new Error(message.data.error));
      else resolve(message.data.positions);
    };
    worker.onerror = (event) => {
      signal.removeEventListener('abort', stop);
      worker.terminate();
      reject(new Error(event.message || 'layout worker failed'));
    };
    worker.postMessage({ graph } satisfies LayoutRequest);
  });
}

const isFlow = (card: Card) => card.kind === 'collapsed' || card.node.group === 'flow';
const columnOf = (card: Card) =>
  card.kind === 'collapsed' ? card.node.column : (card.node.column ?? 0);
const portId = (card: string, handle: string, side: 'in' | 'out') => `${card}::${handle}::${side}`;

/**
 * Lays out the flow left to right with ELK in a worker (columns become partitions, ports sit
 * at the symbol rows so edges cross less), then places the side groups as framed grids below.
 */
export async function layoutGraph(view: GraphView, signal: AbortSignal): Promise<Layout> {
  const flow = view.cards.filter(isFlow);
  const byId = new Map(flow.map((c) => [c.id, c]));
  // Type-use edges are drawn but do not shape the layout; they would dominate it.
  const edges = view.edges.filter(
    (e) => (e.style === 'flow' || e.style === 'bridge') && byId.has(e.source) && byId.has(e.target),
  );
  const ports = new Map<string, ElkPort[]>();
  const addPort = (card: Card, handle: string, side: 'in' | 'out') => {
    const id = portId(card.id, handle, side);
    const list = ports.get(card.id) ?? [];
    if (list.some((p) => p.id === id)) return;
    const y =
      card.kind === 'file'
        ? rowOffset(card, handle === HEADER_HANDLE ? null : handle.slice(side.length + 1))
        : CARD.header / 2;
    list.push({
      id,
      x: side === 'in' ? 0 : card.width,
      y: Math.min(y, card.height - 1),
      width: 1,
      height: 1,
      layoutOptions: { 'elk.port.side': side === 'in' ? 'WEST' : 'EAST' },
    });
    ports.set(card.id, list);
  };
  for (const edge of edges) {
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    if (source) addPort(source, edge.sourceHandle, 'out');
    if (target) addPort(target, edge.targetHandle, 'in');
  }

  const positions = new Map<string, Point>();
  if (flow.length > 0) {
    const result = await runElk(
      {
        id: 'root',
        layoutOptions: {
          'elk.algorithm': 'layered',
          'elk.direction': 'RIGHT',
          'elk.partitioning.activate': 'true',
          'elk.separateConnectedComponents': 'false',
          'elk.layered.spacing.nodeNodeBetweenLayers': '110',
          'elk.spacing.nodeNode': '28',
          'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
        },
        children: flow.map((card) => ({
          id: card.id,
          width: card.width,
          height: card.height,
          ports: ports.get(card.id) ?? [],
          layoutOptions: {
            'elk.partitioning.partition': String(columnOf(card)),
            'elk.portConstraints': 'FIXED_POS',
          },
        })),
        edges: edges.map((edge) => ({
          id: edge.id,
          sources: [portId(edge.source, edge.sourceHandle, 'out')],
          targets: [portId(edge.target, edge.targetHandle, 'in')],
        })),
      },
      signal,
    );
    for (const [id, point] of Object.entries(result)) positions.set(id, point);
  }

  const bottom = Math.max(0, ...flow.map((c) => (positions.get(c.id)?.y ?? 0) + c.height));
  const right = Math.max(1200, ...flow.map((c) => (positions.get(c.id)?.x ?? 0) + c.width));
  const frames: Frame[] = [];
  const parents = new Map<string, string>();
  let x = 0;
  let y = flow.length > 0 ? bottom + FRAME.spacing * 2 : 0;
  let rowHeight = 0;
  for (const group of sideGroups(view.cards)) {
    const columns = Math.min(group.cards.length, group.cards.length > 8 ? 4 : 3);
    let innerY = FRAME.label;
    for (let i = 0; i < group.cards.length; i += columns) {
      const row = group.cards.slice(i, i + columns);
      row.forEach((card, column) => {
        positions.set(card.id, { x: FRAME.padding + column * (CARD.width + FRAME.gap), y: innerY });
        parents.set(card.id, group.id);
      });
      innerY += Math.max(...row.map((c) => c.height)) + FRAME.gap;
    }
    const width = FRAME.padding * 2 + columns * CARD.width + (columns - 1) * FRAME.gap;
    const height = innerY + FRAME.padding - FRAME.gap;
    if (x > 0 && x + width > right) {
      x = 0;
      y += rowHeight + FRAME.spacing;
      rowHeight = 0;
    }
    frames.push({
      id: group.id,
      label: `${group.label} (${group.cards.length})`,
      x,
      y,
      width,
      height,
    });
    x += width + FRAME.spacing;
    rowHeight = Math.max(rowHeight, height);
  }
  return { positions, frames, parents };
}

/** Tests, generated files, and unconnected files split by file type. */
function sideGroups(cards: readonly Card[]): { id: string; label: string; cards: Card[] }[] {
  const groups = new Map<string, { id: string; label: string; cards: Card[] }>();
  for (const card of cards) {
    if (card.kind !== 'file' || card.node.group === 'flow') continue;
    const group = card.node.group;
    const type = group === 'unconnected' ? extension(card.node.path) : '';
    const id = `frame:${group}${type ? `:${type}` : ''}`;
    const entry = groups.get(id) ?? {
      id,
      label: `${GROUP_LABELS[group]}${type ? ` · ${type}` : ''}`,
      cards: [],
    };
    entry.cards.push(card);
    groups.set(id, entry);
  }
  const rank = (id: string) => (id === 'frame:test' ? 0 : id === 'frame:generated' ? 1 : 2);
  return [...groups.values()].sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
}

function extension(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot) : 'other';
}
