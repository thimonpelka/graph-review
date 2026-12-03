import { stepFile, type FileRef } from './file-groups.js';

/**
 * The graph's cards in visual order (columns left to right, then the side groups), each with
 * the files it shows: one for a file card, several for a collapsed chain.
 */
export type GraphOrder = readonly (readonly string[])[];

/** The graph order of one change set; null outside graph mode. */
export interface GraphFileOrder {
  changeSetId: string;
  cards: GraphOrder;
}

/**
 * The neighbouring file for next / previous file (`j` / `k`), the same in every pane: graph
 * mode walks the cards in visual order (a chain counts once, entered at its first file), the
 * file list (or a file the graph does not show) walks the list order. Clamped at the ends.
 */
export function stepInOrder(
  listOrder: readonly FileRef[],
  graph: GraphFileOrder | null,
  current: FileRef | null,
  delta: number,
): FileRef | null {
  const cards = graph?.cards ?? [];
  if (graph && cards.length > 0 && (!current || current.changeSetId === graph.changeSetId)) {
    const index = current ? cards.findIndex((card) => card.includes(current.path)) : -1;
    if (index >= 0 || !current) {
      const card = cards[index < 0 ? 0 : Math.max(0, Math.min(cards.length - 1, index + delta))];
      const path = card?.[0];
      if (path !== undefined) return { changeSetId: graph.changeSetId, path };
    }
  }
  return stepFile(listOrder, current, delta);
}

/**
 * The order `n` searches for the next unreviewed file: in graph mode the cards in visual order
 * first, then the list order for everything else (other change sets, files without a card).
 */
export function reviewSequence(
  listOrder: readonly FileRef[],
  graph: GraphFileOrder | null,
): FileRef[] {
  if (!graph) return [...listOrder];
  const paths = graph.cards.flat();
  const seen = new Set(paths);
  return [
    ...paths.map((path) => ({ changeSetId: graph.changeSetId, path })),
    ...listOrder.filter((ref) => ref.changeSetId !== graph.changeSetId || !seen.has(ref.path)),
  ];
}
