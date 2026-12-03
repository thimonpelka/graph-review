import type { Layout } from './layout.js';
import type { GraphView } from './model.js';

/** A tinted column band behind the flow cards of one layer. */
export interface LayerBand {
  layer: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export const BAND = {
  /** Room left and right of the outermost cards (columns are 110 px apart). */
  padding: 36,
  /** Room above the flow for the band label. */
  label: 34,
  /** Room below the flow. */
  bottom: 16,
} as const;

/**
 * Bands for the flow's layered cards, in `layers` order: per layer the x-range of its cards,
 * all spanning the full flow height. Layers occupy disjoint column ranges (see
 * `computeColumns` in core), so bands do not overlap; padding is trimmed where neighbours
 * would touch. Cards in side groups (framed below the flow) and chains have no band.
 */
export function layerBands(
  view: GraphView,
  layout: Layout,
  layers: readonly string[],
): LayerBand[] {
  const ranges = new Map<string, { left: number; right: number }>();
  let top = Infinity;
  let bottom = -Infinity;
  for (const card of view.cards) {
    if (card.kind === 'file' && card.node.group !== 'flow') continue;
    if (layout.parents.has(card.id)) continue;
    const position = layout.positions.get(card.id);
    if (!position) continue;
    top = Math.min(top, position.y);
    bottom = Math.max(bottom, position.y + card.height);
    const layer = card.kind === 'file' ? card.node.layer : null;
    if (layer === null || !layers.includes(layer)) continue;
    const range = ranges.get(layer);
    const right = position.x + card.width;
    if (range) {
      range.left = Math.min(range.left, position.x);
      range.right = Math.max(range.right, right);
    } else {
      ranges.set(layer, { left: position.x, right });
    }
  }
  if (ranges.size === 0) return [];

  const ordered = [...ranges.entries()]
    .map(([layer, range]) => ({
      layer,
      left: range.left - BAND.padding,
      right: range.right + BAND.padding,
    }))
    .sort((a, b) => a.left - b.left || layers.indexOf(a.layer) - layers.indexOf(b.layer));
  for (let i = 1; i < ordered.length; i++) {
    const previous = ordered[i - 1];
    const current = ordered[i];
    if (!previous || !current || previous.right <= current.left) continue;
    // Padding overlap only; split the gap between the cards in the middle.
    const middle = (previous.right - BAND.padding + current.left + BAND.padding) / 2;
    if (middle > previous.left && middle < current.right) {
      previous.right = middle;
      current.left = middle;
    }
  }
  const y = top - BAND.label;
  const height = bottom - top + BAND.label + BAND.bottom;
  return ordered
    .map(({ layer, left, right }) => ({ layer, x: left, y, width: right - left, height }))
    .sort((a, b) => layers.indexOf(a.layer) - layers.indexOf(b.layer));
}
