import type { GraphEdge as SymbolEdge } from '@graph-review/core';
import type { ImpactMeta } from '@graph-review/core/protocol';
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
  type Viewport,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useAction } from '../keymap/KeymapProvider.js';
import { layerStyle, useLayers, type LayerHighlight } from '../lib/layers.js';
import { layerBands, type LayerBand } from './bands.js';
import { bundleEdges, edgeScale, type RenderedEdge } from './bundle.js';
import { fitStep, fittingViewport, shouldApplyFocus, type Box } from './focus.js';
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

/**
 * Where a canvas left its viewport, so a remounted canvas (back from the impact view) shows the
 * same part of the graph instead of fitting it again. Kept by the parent across remounts.
 */
export interface ViewportMemory {
  /** The viewport last left with this `fitKey`, if any. */
  get(fitKey: string): Viewport | null;
  set(fitKey: string, viewport: Viewport): void;
}

/** A {@link ViewportMemory} for one canvas slot. */
export function viewportMemory(): ViewportMemory {
  let saved: { fitKey: string; viewport: Viewport } | null = null;
  return {
    get: (fitKey) => (saved?.fitKey === fitKey ? saved.viewport : null),
    set: (fitKey, viewport) => {
      saved = { fitKey, viewport };
    },
  };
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
  /** Reports the cards in visual order with their files (see `GraphOrder`); drives `j` / `k`. */
  onOrder(cards: string[][]): void;
  /** Selection by clicking (no panning). */
  onSelect(path: string, symbolId: string | null): void;
  /** Selection by keyboard or links (pans to the target). */
  onNavigate(path: string, symbolId: string | null): void;
  /** Impact view: metadata of the impact graph `model` holds (badges, focus ring, stubs). */
  impact?: ImpactMeta | null;
  /** Impact view: re-focus on a card or symbol (double-click, "+N more" stubs). */
  onRefocus?(path: string, symbolId: string | null): void;
  /** Restores the viewport of an earlier mount with the same `fitKey`. */
  viewportMemory?: ViewportMemory;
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
    impact = null,
    onRefocus,
    viewportMemory,
  } = props;
  const [expandedChains, setExpandedChains] = useState<ReadonlySet<string>>(new Set());
  const [expandedFiles, setExpandedFiles] = useState<ReadonlySet<string>>(new Set());
  const [laid, setLaid] = useState<Laid | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]);
  const containerRef = useRef<HTMLDivElement>(null);
  const flow = useReactFlow<FlowNode>();
  const fitted = useRef<string | null>(null);
  // A canvas that restores a remembered viewport ignores the pan request it mounts with
  // (made while another view was shown).
  const [restoring] = useState(() => !!viewportMemory?.get(fitKey));
  const handledFocus = useRef<number>(restoring && focus ? focus.seq : -1);

  const state = useMemo(
    () => ({ expandedChains, expandedFiles, reviewed, impact }),
    [expandedChains, expandedFiles, reviewed, impact],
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

  const selectionCard = selection && laid ? cardOf(model, selection.path, state) : null;
  const selectedCard = laid?.view.cards.some((c) => c.id === selectionCard) ? selectionCard : null;
  // Type uses and links into the side groups (tests above all) would bury the call flow;
  // they are drawn for the selected card only. The impact view draws only traversed edges, so
  // its type uses (with the "Type uses" toggle) are part of the paths and always drawn.
  // The rest is bundled per card pair, except for the selected card's own edges (see bundle.ts).
  const showWeak = !!impact;
  const rendered = useMemo<RenderedEdge[]>(
    () =>
      bundleEdges(
        (laid?.view.edges ?? []).filter(
          (edge) =>
            ((showWeak || edge.style !== 'weak') &&
              !laid?.layout.parents.has(edge.source) &&
              !laid?.layout.parents.has(edge.target)) ||
            edge.source === selectedCard ||
            edge.target === selectedCard,
        ),
        selectedCard,
      ),
    [laid, selectedCard, showWeak],
  );
  const edges = useMemo<Edge[]>(
    () =>
      rendered.map((edge) => {
        const scale = edgeScale(edge.count);
        const adjacent = edge.source === selectedCard || edge.target === selectedCard;
        return {
          id: edge.id,
          source: edge.source,
          target: edge.target,
          sourceHandle: edge.sourceHandle,
          targetHandle: edge.targetHandle,
          className: [
            'edge',
            `edge--${edge.style}`,
            `edge--${edge.confidence}`,
            edge.bundled ? 'edge--bundled' : '',
            adjacent ? 'is-adjacent' : '',
          ].join(' '),
          // Thicker lines for more calls; the arrow (sized in stroke widths) grows more slowly.
          style: { '--edge-scale': String(scale) } as CSSProperties,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 14 / Math.sqrt(scale),
            height: 14 / Math.sqrt(scale),
            color: EDGE_COLORS[edge.style],
          },
          ...(edge.count >= 2 ? { label: `×${edge.count}`, labelBgPadding: [3, 1] } : {}),
          focusable: false,
          data: { symbolEdges: edge.edges, bundled: edge.bundled },
        } satisfies Edge;
      }),
    [rendered, selectedCard],
  );

  // Symbol edge id → id of the line drawing it, for tracing on hover.
  const edgeViewOf = useMemo(() => {
    const map = new Map<string, string>();
    for (const edge of rendered)
      for (const symbolEdge of edge.edges) map.set(symbolEdge.id, edge.id);
    return map;
  }, [rendered]);

  // Edges not touching the selected card fade. Toggled on the DOM like `is-tracing`, which
  // a React-rendered className would wipe.
  useEffect(() => {
    containerRef.current?.classList.toggle('has-selection', !!selectedCard);
  }, [selectedCard]);

  const traced = useRef<ReadonlySet<SymbolEdge> | null>(null);
  const highlight = useCallback(
    (chain: ReadonlySet<SymbolEdge> | null) => {
      traced.current = chain;
      const root = containerRef.current;
      if (!root) return;
      for (const element of root.querySelectorAll('.is-traced'))
        element.classList.remove('is-traced');
      const active = !!chain && chain.size > 0;
      root.classList.toggle('is-tracing', active);
      if (!active) return;
      const viewIds = new Set<string>();
      const symbols = new Set<string>();
      for (const edge of chain) {
        const id = edgeViewOf.get(edge.id);
        if (id) viewIds.add(id);
        symbols.add(edge.from.symbolId);
        symbols.add(edge.to.symbolId);
      }
      const cards = new Set<string>();
      for (const edge of rendered) {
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
    [edgeViewOf, rendered],
  );
  // New lines (a selection splits or re-forms bundles) lose the trace classes: re-apply the
  // trace once React Flow has drawn them. A hovered line that went away (a clicked bundle splits)
  // never gets its mouse leave, so its trace ends here instead of sticking.
  const hoveredEdge = useRef<string | null>(null);
  useEffect(() => {
    if (!traced.current) return undefined;
    const hovered = hoveredEdge.current;
    const gone = hovered !== null && !rendered.some((edge) => edge.id === hovered);
    if (gone) hoveredEdge.current = null;
    const frame = requestAnimationFrame(() => highlight(gone ? null : traced.current));
    return () => cancelAnimationFrame(frame);
  }, [highlight, rendered]);

  const actions = useMemo<GraphActions>(
    () => ({
      select: onSelect,
      toggleChain: (id) => setExpandedChains((prev) => toggle(prev, id)),
      toggleFile: (path) => setExpandedFiles((prev) => toggle(prev, path)),
      trace: (symbolId) => highlight(symbolId ? model.trace({ symbols: [symbolId] }) : null),
      ...(onRefocus ? { refocus: onRefocus } : {}),
    }),
    [onSelect, highlight, model, onRefocus],
  );

  // A focus target inside a collapsed chain expands it (adjusted during render, not in an effect).
  const [expandedFor, setExpandedFor] = useState(-1);
  if (focus && focus.seq !== expandedFor) {
    setExpandedFor(focus.seq);
    const chain = model.files.get(focus.path)?.collapsedInto;
    if (chain && !expandedChains.has(chain)) setExpandedChains(new Set([...expandedChains, chain]));
  }

  // Pan to focus requests once the target's card is laid out for the current view.
  useEffect(() => {
    if (!focus || !laid) return;
    if (!shouldApplyFocus(focus.seq, handledFocus.current, laid.view, view)) return;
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
  }, [focus, laid, view, model, state, flow]);

  useEffect(() => {
    if (!laid || nodes.length === 0) return;
    const remembered = viewportMemory?.get(fitKey) ?? null;
    const step = fitStep({
      fitted: fitted.current,
      fitKey,
      laidView: laid.view,
      currentView: view,
      cardsVisible: () => anyCardVisible(laid, flow.getViewport(), containerRef.current),
      remembered: !!remembered,
    });
    if (step === 'wait' || step === 'keep') return;
    if (step === 'restore' && remembered) {
      fitted.current = fitKey;
      void flow.setViewport(remembered);
      return;
    }
    // The impact view swaps whole graphs: fit to the layout's own bounds. `fitView` waits for
    // React Flow to measure nodes, and cards outside the viewport are never rendered (measured).
    const fit = impact ? fittingViewport(layoutBoxes(laid), containerRef.current, 0.06) : null;
    // Marked fitted only once the fit ran: the nodes rebuilt for this layout re-run the effect,
    // which cancels this frame and must schedule the fit again.
    const frame = requestAnimationFrame(() => {
      fitted.current = fitKey;
      if (fit) void flow.setViewport(fit);
      else void flow.fitView({ padding: 0.06, maxZoom: 1 });
    });
    return () => cancelAnimationFrame(frame);
  }, [laid, view, fitKey, nodes.length, flow, viewportMemory, impact]);

  // Remember the viewport when the canvas goes away (e.g. replaced by the impact view).
  useEffect(() => {
    if (!viewportMemory) return undefined;
    return () => {
      if (fitted.current === fitKey) viewportMemory.set(fitKey, flow.getViewport());
    };
  }, [viewportMemory, fitKey, flow]);

  const layers = useLayers();
  const bands = useMemo(
    () =>
      // Impact columns are distances, not layers: cards there carry a layer halo instead.
      laid && layers.enabled && !impact
        ? layerBands(
            laid.view,
            laid.layout,
            layers.layers.map((l) => l.name),
          )
        : [],
    [laid, layers, impact],
  );
  useEffect(() => {
    const order = laid ? visualOrder(laid) : [];
    onOrder(order.map((id) => model.chains.get(id)?.paths ?? [id]));
  }, [laid, model, onOrder]);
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
            zoomOnDoubleClick={!onRefocus}
            disableKeyboardA11y
            deleteKeyCode={null}
            selectionKeyCode={null}
            multiSelectionKeyCode={null}
            onNodeClick={(_, node) => {
              if (node.type === 'file') onSelect(node.id, null);
            }}
            onEdgeClick={(_, edge) => {
              const data = edge.data as { symbolEdges: SymbolEdge[]; bundled: boolean };
              const symbolEdge = data.symbolEdges[0];
              // A bundle stands for several calls: go to the target card, not one of its rows.
              if (symbolEdge)
                onNavigate(symbolEdge.to.path, data.bundled ? null : symbolEdge.to.symbolId);
            }}
            onEdgeMouseEnter={(_, edge) => {
              const symbolEdges = (edge.data as { symbolEdges: SymbolEdge[] }).symbolEdges;
              hoveredEdge.current = edge.id;
              if (symbolEdges.length > 0) highlight(model.trace({ edges: symbolEdges }));
            }}
            onEdgeMouseLeave={() => {
              hoveredEdge.current = null;
              highlight(null);
            }}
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

/** Cards left to right, top to bottom: the order for next / previous file. */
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

/** Top-level boxes of a layout in flow coordinates: group frames and ungrouped cards. */
function layoutBoxes({ view, layout }: Laid): Box[] {
  return [
    ...layout.frames,
    ...view.cards.flatMap((card) => {
      const position = layout.parents.has(card.id) ? undefined : layout.positions.get(card.id);
      return position ? [{ ...position, width: card.width, height: card.height }] : [];
    }),
  ];
}

/** Whether a flow card or group frame intersects the visible part of the canvas. */
function anyCardVisible(
  laid: Laid,
  viewport: { x: number; y: number; zoom: number },
  container: HTMLElement | null,
): boolean {
  if (!container) return false;
  const left = -viewport.x / viewport.zoom;
  const top = -viewport.y / viewport.zoom;
  const right = left + container.clientWidth / viewport.zoom;
  const bottom = top + container.clientHeight / viewport.zoom;
  return layoutBoxes(laid).some(
    (box) =>
      box.x < right && box.x + box.width > left && box.y < bottom && box.y + box.height > top,
  );
}
