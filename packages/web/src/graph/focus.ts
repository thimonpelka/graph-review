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
