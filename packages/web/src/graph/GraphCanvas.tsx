import type { GraphEdge as SymbolEdge } from '@graph-review/core';
import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  useNodesState,
  useReactFlow,
  ViewportPortal,
  type Edge,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAction } from '../keymap/KeymapProvider.js';
import { layerStyle, useLayers, type LayerHighlight } from '../lib/layers.js';
import { layerBands, type LayerBand } from './bands.js';
import { layoutGraph, type Layout } from './layout.js';
import {
  cardOf,
  rowOffset,
  viewGraph,
  type Card,
  type EdgeStyle,
  type GraphModel,
  type GraphView,
} from './model.js';
import {
  GraphActionsContext,
  GraphReviewContext,
  NODE_TYPES,
  type ChainFlowNode,
  type FileFlowNode,
  type FrameFlowNode,
  type GraphActions,
  type GraphReview,
} from './nodes.js';

export interface GraphSelection {
  path: string;
  symbolId: string | null;
}

/** A request to pan to a file / symbol; a new `seq` pans again to the same target. */
export interface GraphFocus extends GraphSelection {
  seq: number;
}

export interface GraphCanvasProps {
  model: GraphModel;
  /** The view fits the whole graph when this changes, not on every new model (reloads). */
  fitKey: string;
  selection: GraphSelection | null;
  focus: GraphFocus | null;
  theme: 'light' | 'dark';
  /** Viewed files, drawn slim; a stable set so unrelated review changes do not relayout. */
  reviewed: ReadonlySet<string>;
  review: GraphReview | null;
  /** Reports changed files in visual order (columns left to right, then side groups). */
  onOrder(paths: string[]): void;
  /** Selection by clicking (no panning). */
  onSelect(path: string, symbolId: string | null): void;
  /** Selection by keyboard or links (pans to the target). */
  onNavigate(path: string, symbolId: string | null): void;
}

type FlowNode = FileFlowNode | ChainFlowNode | FrameFlowNode;

const EDGE_COLORS: Record<EdgeStyle, string> = {
  flow: 'var(--edge-flow)',
  bridge: 'var(--edge-bridge)',
  weak: 'var(--edge-weak)',
  test: 'var(--edge-test)',
};

interface Laid {
  view: GraphView;
  layout: Layout;
}

export function GraphCanvas(props: GraphCanvasProps) {
  const {
    model,
    fitKey,
    selection,
    focus,
    theme,
    reviewed,
    review,
    onOrder,
    onSelect,
    onNavigate,
  } = props;
  const [expandedChains, setExpandedChains] = useState<ReadonlySet<string>>(new Set());
  const [expandedFiles, setExpandedFiles] = useState<ReadonlySet<string>>(new Set());
  const [laid, setLaid] = useState<Laid | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]);
  const containerRef = useRef<HTMLDivElement>(null);
  const flow = useReactFlow<FlowNode>();
  const fitted = useRef<string | null>(null);
  const handledFocus = useRef<number>(-1);

  const state = useMemo(
    () => ({ expandedChains, expandedFiles, reviewed }),
    [expandedChains, expandedFiles, reviewed],
  );
  const view = useMemo(() => viewGraph(model, state), [model, state]);

  useEffect(() => {
    const controller = new AbortController();
    layoutGraph(view, controller.signal).then(
      (layout) => {
        setLaid({ view, layout });
        setLayoutError(null);
      },
      (error: Error) => !controller.signal.aborted && setLayoutError(error.message),
    );
    return () => controller.abort();
  }, [view]);

  // Rebuild nodes only when the layout changes, so dragged positions survive selection changes.
  useEffect(() => {
    if (!laid) return;
    setNodes(buildNodes(laid));
  }, [laid, setNodes]);

  useEffect(() => {
    setNodes((current) =>
      current.map((node) => {
        if (node.type !== 'file') return node;
        const selected = node.id === selection?.path;
        const selectedSymbol = selected ? (selection?.symbolId ?? null) : null;
        if (node.selected === selected && node.data.selectedSymbol === selectedSymbol) return node;
        return { ...node, selected, data: { ...node.data, selectedSymbol } };
      }),
    );
  }, [selection, setNodes, laid]);

  const edgeViewOf = useMemo(() => {
    const map = new Map<string, string>();
    for (const edgeView of laid?.view.edges ?? [])
      for (const edge of edgeView.edges) map.set(edge.id, edgeView.id);
    return map;
  }, [laid]);

  const selectedCard = selection && laid ? cardOf(model, selection.path, state) : null;
  // Type uses and links into the side groups (tests above all) would bury the call flow;
  // they are drawn for the selected card only.
  const edges = useMemo<Edge[]>(
    () =>
      (laid?.view.edges ?? [])
        .filter(
          (edge) =>
            (edge.style !== 'weak' &&
              !laid?.layout.parents.has(edge.source) &&
              !laid?.layout.parents.has(edge.target)) ||
            edge.source === selectedCard ||
            edge.target === selectedCard,
        )
        .map((edge) => ({
          id: edge.id,
          source: edge.source,
          target: edge.target,
          sourceHandle: edge.sourceHandle,
          targetHandle: edge.targetHandle,
          className: `edge edge--${edge.style} edge--${edge.confidence}`,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 14,
            height: 14,
            color: EDGE_COLORS[edge.style],
          },
          focusable: false,
          data: { symbolEdges: edge.edges },
        })),
    [laid, selectedCard],
  );

  const highlight = useCallback(
    (traced: ReadonlySet<SymbolEdge> | null) => {
      const root = containerRef.current;
      if (!root) return;
      for (const element of root.querySelectorAll('.is-traced'))
        element.classList.remove('is-traced');
      const active = !!traced && traced.size > 0;
      root.classList.toggle('is-tracing', active);
      if (!active) return;
      const viewIds = new Set<string>();
      const symbols = new Set<string>();
      for (const edge of traced) {
        const id = edgeViewOf.get(edge.id);
        if (id) viewIds.add(id);
        symbols.add(edge.from.symbolId);
        symbols.add(edge.to.symbolId);
      }
      const cards = new Set<string>();
      for (const edge of laid?.view.edges ?? []) {
        if (!viewIds.has(edge.id)) continue;
        cards.add(edge.source);
        cards.add(edge.target);
      }
      for (const element of root.querySelectorAll<HTMLElement>(
        '.react-flow__edge, .react-flow__node',
      )) {
        const id = element.dataset.id ?? '';
        if (viewIds.has(id) || cards.has(id)) element.classList.add('is-traced');
      }
      for (const element of root.querySelectorAll<HTMLElement>('[data-symbol]')) {
        if (symbols.has(element.dataset.symbol ?? '')) element.classList.add('is-traced');
      }
    },
    [edgeViewOf, laid],
  );

  const actions = useMemo<GraphActions>(
    () => ({
      select: onSelect,
      toggleChain: (id) => setExpandedChains((prev) => toggle(prev, id)),
      toggleFile: (path) => setExpandedFiles((prev) => toggle(prev, path)),
      trace: (symbolId) => highlight(symbolId ? model.trace({ symbols: [symbolId] }) : null),
    }),
    [onSelect, highlight, model],
  );

  // A focus target inside a collapsed chain expands it (adjusted during render, not in an effect).
  const [expandedFor, setExpandedFor] = useState(-1);
  if (focus && focus.seq !== expandedFor) {
    setExpandedFor(focus.seq);
    const chain = model.files.get(focus.path)?.collapsedInto;
    if (chain && !expandedChains.has(chain)) setExpandedChains(new Set([...expandedChains, chain]));
  }

  // Pan to focus requests once the target's card is laid out.
  useEffect(() => {
    if (!focus || !laid || handledFocus.current === focus.seq) return;
    const cardId = cardOf(model, focus.path, state);
    const card = laid.view.cards.find((c) => c.id === cardId);
    const position = card ? absolutePosition(laid.layout, card.id) : null;
    if (!card || !position) return;
    handledFocus.current = focus.seq;
    const offset = card.kind === 'file' ? rowOffset(card, focus.symbolId) : card.height / 2;
    void flow.setCenter(position.x + card.width / 2, position.y + offset, {
      zoom: Math.max(flow.getZoom(), 0.85),
      duration: 300,
    });
  }, [focus, laid, model, state, flow]);

  useEffect(() => {
    if (!laid || nodes.length === 0) return;
    // A reloaded graph keeps the viewport unless none of its cards would be visible.
    if (fitted.current === fitKey && anyCardVisible(laid, flow.getViewport(), containerRef.current))
      return;
    fitted.current = fitKey;
    const frame = requestAnimationFrame(() => void flow.fitView({ padding: 0.06, maxZoom: 1 }));
    return () => cancelAnimationFrame(frame);
  }, [laid, fitKey, nodes.length, flow]);

  const layers = useLayers();
  const bands = useMemo(
    () =>
      laid && layers.enabled
        ? layerBands(
            laid.view,
            laid.layout,
            layers.layers.map((l) => l.name),
          )
        : [],
    [laid, layers],
  );

  const order = useMemo(() => (laid ? visualOrder(laid) : []), [laid]);
  useEffect(() => {
    onOrder(order.filter((id) => model.files.get(id)?.changed));
  }, [order, model, onOrder]);
  const step = (delta: number) => {
    if (order.length === 0) return;
    const current = selection ? cardOf(model, selection.path, state) : null;
    const index = current ? order.indexOf(current) : -1;
    const next = order[index < 0 ? 0 : Math.max(0, Math.min(order.length - 1, index + delta))];
    if (!next) return;
    const chain = model.chains.get(next);
    onNavigate(chain ? (chain.paths[0] ?? next) : next, null);
  };
  const follow = (direction: 'callers' | 'callees') => {
    if (!selection) return;
    const ofSymbol = model[direction](selection.path, selection.symbolId);
    const edges =
      ofSymbol.length > 0 || !selection.symbolId
        ? ofSymbol
        : model[direction](selection.path, null);
    const edge = edges[0];
    if (!edge) return;
    const target = direction === 'callees' ? edge.to : edge.from;
    onNavigate(target.path, target.symbolId);
  };
  useAction('overview.down', () => step(1));
  useAction('overview.up', () => step(-1));
  useAction('graph.callees', () => follow('callees'));
  useAction('graph.callers', () => follow('callers'));

  return (
    <GraphActionsContext.Provider value={actions}>
      <GraphReviewContext.Provider value={review}>
        <div className="graph-canvas" ref={containerRef}>
          {layoutError && <div className="notice notice--error">Layout failed: {layoutError}</div>}
          <ReactFlow<FlowNode>
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            onNodesChange={onNodesChange}
            forceColorMode={theme}
            minZoom={0.05}
            maxZoom={2}
            onlyRenderVisibleElements
            nodesConnectable={false}
            disableKeyboardA11y
            deleteKeyCode={null}
            selectionKeyCode={null}
            multiSelectionKeyCode={null}
            onNodeClick={(_, node) => {
              if (node.type === 'file') onSelect(node.id, null);
            }}
            onEdgeClick={(_, edge) => {
              const symbolEdge = (edge.data as { symbolEdges: SymbolEdge[] }).symbolEdges[0];
              if (symbolEdge) onNavigate(symbolEdge.to.path, symbolEdge.to.symbolId);
            }}
            onEdgeMouseEnter={(_, edge) => {
              const symbolEdges = (edge.data as { symbolEdges: SymbolEdge[] }).symbolEdges;
              if (symbolEdges.length > 0) highlight(model.trace({ edges: symbolEdges }));
            }}
            onEdgeMouseLeave={() => highlight(null)}
          >
            {bands.length > 0 && (
              <ViewportPortal>
                <LayerBands bands={bands} layers={layers} />
              </ViewportPortal>
            )}
            <Background gap={24} size={1} />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable nodeClassName={minimapClass} />
          </ReactFlow>
        </div>
      </GraphReviewContext.Provider>
    </GraphActionsContext.Provider>
  );
}

/**
 * Layer bands in flow coordinates, drawn in the viewport (so they pan and zoom with it) below
 * edges and cards: a handful of plain divs regardless of the number of cards.
 */
function LayerBands({ bands, layers }: { bands: LayerBand[]; layers: LayerHighlight }) {
  return (
    <div className="layer-bands" aria-hidden="true">
      {bands.map((band) => (
        <div
          key={band.layer}
          className="layer-band"
          style={{
            ...layerStyle(layers.colorOf(band.layer)),
            transform: `translate(${band.x}px, ${band.y}px)`,
            width: band.width,
            height: band.height,
          }}
        >
          <span className="layer-band__label">{band.layer}</span>
        </div>
      ))}
    </div>
  );
}

function toggle(set: ReadonlySet<string>, value: string): ReadonlySet<string> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

function minimapClass(node: Node): string {
  if (node.type === 'frame') return 'minimap-frame';
  if (node.type === 'chain') return 'minimap-context';
  const card = (node.data as { card?: Card }).card;
  if (card?.kind !== 'file') return '';
  return card.node.changed ? `minimap-${card.node.group}` : 'minimap-context';
}

function buildNodes({ view, layout }: Laid): FlowNode[] {
  const frames: FrameFlowNode[] = layout.frames.map((frame) => ({
    id: frame.id,
    type: 'frame',
    position: { x: frame.x, y: frame.y },
    data: {
      label: frame.label,
      width: frame.width,
      height: frame.height,
      group: frame.id.split(':')[1] ?? '',
      paths: view.cards.filter((c) => layout.parents.get(c.id) === frame.id).map((c) => c.id),
    },
    style: { width: frame.width, height: frame.height },
    selectable: false,
    zIndex: -1,
  }));
  const cards: FlowNode[] = view.cards.map((card) => {
    const parentId = layout.parents.get(card.id);
    const common = {
      id: card.id,
      position: layout.positions.get(card.id) ?? { x: 0, y: 0 },
      width: card.width,
      height: card.height,
      ...(parentId ? { parentId } : {}),
    };
    return card.kind === 'file'
      ? { ...common, type: 'file' as const, data: { card, selectedSymbol: null } }
      : { ...common, type: 'chain' as const, data: { card } };
  });
  return [...frames, ...cards];
}

function absolutePosition(layout: Layout, id: string): { x: number; y: number } | null {
  const position = layout.positions.get(id);
  if (!position) return null;
  const frame = layout.frames.find((f) => f.id === layout.parents.get(id));
  return frame ? { x: frame.x + position.x, y: frame.y + position.y } : position;
}

/** Cards left to right, top to bottom: the order for ↑/↓ stepping. */
function visualOrder({ view, layout }: Laid): string[] {
  return view.cards
    .map((card) => ({
      id: card.id,
      at: absolutePosition(layout, card.id) ?? { x: 0, y: 0 },
      grouped: layout.parents.has(card.id),
    }))
    .sort(
      (a, b) =>
        Number(a.grouped) - Number(b.grouped) ||
        (a.grouped ? a.at.y - b.at.y || a.at.x - b.at.x : a.at.x - b.at.x || a.at.y - b.at.y),
    )
    .map((c) => c.id);
}

/** Whether a flow card or group frame intersects the visible part of the canvas. */
function anyCardVisible(
  { view, layout }: Laid,
  viewport: { x: number; y: number; zoom: number },
  container: HTMLElement | null,
): boolean {
  if (!container) return false;
  const left = -viewport.x / viewport.zoom;
  const top = -viewport.y / viewport.zoom;
  const right = left + container.clientWidth / viewport.zoom;
  const bottom = top + container.clientHeight / viewport.zoom;
  const boxes = [
    ...layout.frames,
    ...view.cards.flatMap((card) => {
      const position = layout.parents.has(card.id) ? undefined : layout.positions.get(card.id);
      return position ? [{ ...position, width: card.width, height: card.height }] : [];
    }),
  ];
  return boxes.some(
    (box) =>
      box.x < right && box.x + box.width > left && box.y < bottom && box.y + box.height > top,
  );
}
