/**
 * Whether a focus request (pan to a card) should be applied now.
 *
 * A request is applied once, and only against the layout computed for the current view: a
 * change of the view (a file marked viewed, a chain expanded for the target) starts a new layout
 * in a worker, and panning with the previous layout would land on the card's old position. The
 * request stays pending until the matching layout lands.
 */
export function shouldApplyFocus<View>(
  focusSeq: number | null,
  handledSeq: number,
  laidView: View | null,
  currentView: View,
): boolean {
  return focusSeq !== null && focusSeq !== handledSeq && laidView === currentView;
}

/** What the canvas does with its viewport when its graph or layout changes. */
export type FitStep = 'wait' | 'keep' | 'restore' | 'fit';

/**
 * The viewport step for a layout: a new `fitKey` fits the whole graph (or restores the viewport
 * remembered for it), but only with the layout of the current view, not the previous graph's;
 * a fitted key keeps the viewport unless none of its cards would be visible.
 *
 * The fit runs in the next frame, so the key counts as fitted only once it has run: until then
 * every re-run (e.g. the nodes rebuilt for the layout) answers `fit` again.
 */
export function fitStep<View>({
  fitted,
  fitKey,
  laidView,
  currentView,
  cardsVisible,
  remembered,
}: {
  /** The key the viewport was last fitted (or restored) for. */
  fitted: string | null;
  fitKey: string;
  laidView: View;
  currentView: View;
  /** Whether a card of the layout intersects the current viewport. */
  cardsVisible(): boolean;
  /** Whether a viewport is remembered for `fitKey`. */
  remembered: boolean;
}): FitStep {
  if (fitted === fitKey) return cardsVisible() ? 'keep' : 'fit';
  if (laidView !== currentView) return 'wait';
  return remembered ? 'restore' : 'fit';
}

/** A rectangle in flow coordinates. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The viewport that shows all `boxes` centred in a container of the given size, with `padding`
 * (a fraction of the container) on each side and zoom at most 1; null without boxes or size.
 */
export function fittingViewport(
  boxes: readonly Box[],
  container: { clientWidth: number; clientHeight: number } | null,
  padding: number,
): { x: number; y: number; zoom: number } | null {
  if (!container || boxes.length === 0) return null;
  const { clientWidth: w, clientHeight: h } = container;
  if (w === 0 || h === 0) return null;
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  const width = Math.max(...boxes.map((b) => b.x + b.width)) - left;
  const height = Math.max(...boxes.map((b) => b.y + b.height)) - top;
  const zoom = Math.min(1, (w * (1 - 2 * padding)) / width, (h * (1 - 2 * padding)) / height);
  return { x: (w - width * zoom) / 2 - left * zoom, y: (h - height * zoom) / 2 - top * zoom, zoom };
}
