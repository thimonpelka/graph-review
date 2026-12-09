import { CONFIDENCE_RANK, HEADER_HANDLE, styleRank, type EdgeView } from './model.js';

/** A line drawn on the canvas: one edge view, or several bundled into a card-to-card line. */
export interface RenderedEdge extends EdgeView {
  /** Ids of the edge views this line draws (just its own id when not bundled). */
  viewIds: string[];
  /** Calls drawn by the line; a test link (no symbol edges) counts as one. */
  count: number;
  /** Whether several edge views were merged into this line. */
  bundled: boolean;
}

/**
 * Bundles edge views per card pair, so two files with many calls between them get one line.
 *
 * Views touching the `detailed` card (the selected one) stay per symbol row: that is where the
 * reviewer reads which row calls which. Every other card pair with two or more views is merged
 * into one header-to-header line, styled by its strongest view (bridge > flow > weak > test) and
 * its strongest confidence (exact > likely > guess). A pair with a single view keeps its row
 * handles: there is nothing to merge, and the line still shows which rows it connects.
 *
 * Runs at render time on the laid-out views: the layout keeps its per-row ports and does not
 * re-run when the selection changes. Lines keep the order of their first view.
 */
export function bundleEdges(edges: readonly EdgeView[], detailed: string | null): RenderedEdge[] {
  const groups = new Map<string, EdgeView[]>();
  const order: (EdgeView | string)[] = [];
  for (const view of edges) {
    if (view.source === detailed || view.target === detailed) {
      order.push(view);
      continue;
    }
    const key = bundleId(view.source, view.target);
    const group = groups.get(key);
    if (group) group.push(view);
    else {
      groups.set(key, [view]);
      order.push(key);
    }
  }
  return order.map((entry) => {
    const group = typeof entry === 'string' ? (groups.get(entry) ?? []) : [entry];
    const first = group[0] as EdgeView;
    if (group.length === 1) {
      return { ...first, viewIds: [first.id], count: callCount(first), bundled: false };
    }
    let style = first.style;
    let confidence = first.confidence;
    for (const view of group) {
      if (styleRank(view.style) < styleRank(style)) style = view.style;
      if (CONFIDENCE_RANK[view.confidence] < CONFIDENCE_RANK[confidence])
        confidence = view.confidence;
    }
    return {
      id: entry as string,
      source: first.source,
      target: first.target,
      sourceHandle: HEADER_HANDLE,
      targetHandle: HEADER_HANDLE,
      style,
      confidence,
      edges: group.flatMap((view) => view.edges),
      viewIds: group.map((view) => view.id),
      count: group.reduce((sum, view) => sum + callCount(view), 0),
      bundled: true,
    };
  });
}

/** Id of the bundled line between two cards; distinct from edge view ids. */
export function bundleId(source: string, target: string): string {
  return `bundle|${source}|${target}`;
}

/** Stroke-width factor of a line drawing `count` calls: 1 for one call, growing slowly up to 3. */
export function edgeScale(count: number): number {
  return count <= 1 ? 1 : Math.min(3, 1 + 0.6 * Math.log2(count));
}

function callCount(view: EdgeView): number {
  return Math.max(1, view.edges.length);
}
