import { decodeGraph } from '@graph-review/core/protocol';
import { describe, expect, it, vi } from 'vitest';
import {
  FIXTURE_CHANGE_SET,
  FIXTURE_META,
  FIXTURE_PATHS as P,
  FIXTURE_SYMBOLS as S,
  impactFixtureResponse,
} from '../src/api/impact-fixture.js';
import { fetchImpact } from '../src/api/useImpact.js';
import {
  clampDepth,
  distanceBadge,
  focusAt,
  focusLabel,
  impactQuery,
  markFocus,
  queryKey,
  stepDepth,
  truncationText,
  type ImpactFocus,
} from '../src/graph/impact.js';
import { CARD, GraphModel, viewGraph, type FileCard } from '../src/graph/model.js';
import { ACTIONS } from '../src/keymap/actions.js';
import { KeymapRegistry } from '../src/keymap/registry.js';
import type { FileRef } from '../src/lib/file-groups.js';
import { back, EMPTY_HISTORY, forward, visit } from '../src/lib/history.js';

describe('impact view model', () => {
  const response = impactFixtureResponse();
  const model = new GraphModel(decodeGraph(response.graph));
  const view = viewGraph(model, {
    expandedChains: new Set(),
    expandedFiles: new Set(),
    reviewed: new Set([P.service, P.order]),
    impact: response.impact,
  });
  const card = (path: string) => view.cards.find((c) => c.id === path) as FileCard;
  const rows = (path: string) => card(path).rows.map((r) => r.symbol.id);

  it('maps every node of the response to a card with its impact info', () => {
    expect(view.cards.map((c) => c.id)).toEqual(Object.values(P));
    expect(card(P.service).impact?.direction).toBe('focus');
    expect(card(P.page).impact?.distance).toBe(-2);
    expect(card(P.repository).impact?.direction).toBe('down');
    // Columns come from the graph (callers left, focus middle, callees right), tests have none.
    expect(card(P.page).node.column).toBeLessThan(card(P.service).node.column!);
    expect(card(P.repository).node.column).toBeGreaterThan(card(P.service).node.column!);
    expect(card(P.test).node.group).toBe('test');
    expect(card(P.test).node.column).toBeNull();
  });

  it('lists only on-path symbols on unchanged cards, plus changed symbols on changed cards', () => {
    expect(rows(P.page)).toEqual([S.pageSubmit]);
    expect(rows(P.endpoints)).toEqual([S.endpointsPost]);
    expect(rows(P.repository)).toEqual([S.repoSave]);
    expect(card(P.repository).hiddenRows).toBeGreaterThan(0);
    expect(rows(P.service)).toEqual([S.servicePlace]);
  });

  it('keeps the focus card full size even when viewed; other viewed cards go slim', () => {
    expect(card(P.service).reviewed).toBe(false);
    expect(card(P.order).reviewed).toBe(true);
    expect(card(P.order).height).toBe(CARD.reviewedHeight);
  });

  it('draws pass-through cards narrow and without a diff preview', () => {
    expect(card(P.client).width).toBe(CARD.passThroughWidth);
    expect(card(P.repositoryInterface).width).toBe(CARD.passThroughWidth);
    expect(card(P.endpoints).width).toBe(CARD.width);
  });

  it('adds a stub row to cards with neighbours cut off', () => {
    const plain = card(P.endpoints);
    const stubbed = card(P.handler);
    expect(stubbed.impact?.stubs.callers).toBe(4);
    expect(stubbed.height - plain.height).toBe(CARD.row);
  });

  it('draws only the traversed edges', () => {
    const flows = view.edges.filter((e) => e.style !== 'test');
    expect(flows).toHaveLength(response.graph.edges.length);
    expect(view.edges.find((e) => e.source === P.client)?.style).toBe('bridge');
  });

  it('leaves the review graph unchanged without impact metadata', () => {
    const plain = viewGraph(model, {
      expandedChains: new Set(),
      expandedFiles: new Set(),
      reviewed: new Set(),
    });
    const page = plain.cards.find((c) => c.id === P.page) as FileCard;
    expect(page.impact).toBeNull();
    expect(page.width).toBe(CARD.width);
  });

  it('labels badges, truncation and the focus', () => {
    expect(distanceBadge(FIXTURE_META.nodes[P.page]!)).toBe('↑2');
    expect(distanceBadge(FIXTURE_META.nodes[P.order]!)).toBe('↓1');
    expect(distanceBadge(FIXTURE_META.nodes[P.service]!)).toBeNull();
    expect(truncationText(FIXTURE_META)).toBe('Showing 9 of ~14 affected files');
    expect(truncationText({ shown: 4, total: 4 })).toBeNull();
    expect(focusLabel(P.service, model.symbol(S.servicePlace))).toBe(
      'OrderService.cs › PlaceOrder()',
    );
    expect(focusLabel(P.service, model.symbol(S.serviceClass))).toBe(
      'OrderService.cs › OrderService',
    );
    expect(focusLabel(P.service, null)).toBe('OrderService.cs');
  });
});

describe('impact depths and query', () => {
  it('never goes below 1', () => {
    expect(clampDepth(0)).toBe(1);
    expect(clampDepth(-4)).toBe(1);
    expect(clampDepth(Number.NaN)).toBe(1);
    expect(clampDepth(2.4)).toBe(2);
    expect(stepDepth(1, null, -1)).toBe(1);
    expect(stepDepth(null, 1, -1)).toBe(1);
    expect(stepDepth(null, null, -1)).toBe(1);
  });

  it('steps from the override, else the depth the graph was computed with', () => {
    expect(stepDepth(null, 3, 1)).toBe(4);
    expect(stepDepth(2, 3, 1)).toBe(3);
    expect(stepDepth(null, 3, -1)).toBe(2);
    expect(stepDepth(null, null, 1)).toBe(2);
    // No upper bound.
    expect(stepDepth(40, null, 1)).toBe(41);
  });

  it('omits unset depths so the server applies the config defaults', () => {
    const focus = { path: P.service, symbolId: null };
    const toggles = { typeUses: false, guesses: true };
    expect(impactQuery('cs', { focus, up: null, down: null }, toggles)).toEqual({
      changeSet: 'cs',
      path: P.service,
      typeUses: 'false',
      guesses: 'true',
    });
    const withDepths = impactQuery(
      'cs',
      { focus: { path: P.service, symbolId: S.servicePlace }, up: 3, down: 0 },
      toggles,
    );
    expect(withDepths).toMatchObject({ symbol: S.servicePlace, up: '3', down: '1' });
    expect(queryKey(withDepths)).not.toBe(
      queryKey(impactQuery('cs', { focus, up: 3, down: 1 }, toggles)),
    );
  });

  it('answers from the fixture while the switch is on, echoing the query', async () => {
    vi.useFakeTimers();
    const pending = fetchImpact({
      changeSet: FIXTURE_CHANGE_SET,
      path: P.handler,
      up: '3',
      typeUses: 'true',
    });
    await vi.runAllTimersAsync();
    const response = await pending;
    vi.useRealTimers();
    expect(response.impact.focus).toEqual({ path: P.handler, symbolId: null });
    expect(response.impact.up).toBe(3);
    expect(response.impact.down).toBe(FIXTURE_META.down);
    expect(response.impact.typeUses).toBe(true);
    expect(response.impact.guesses).toBe(false);
  });
});

describe('impact keys', () => {
  const bound = (...ids: string[]) => {
    const registry = new KeymapRegistry(ACTIONS);
    for (const id of ids) registry.bind(id, () => {});
    return registry;
  };

  it('binds i, Escape and the depth keys', () => {
    const registry = bound();
    for (const context of ['overview', 'diff'] as const) {
      expect(registry.resolve('i', context)?.id).toBe('impact.toggle');
      expect(registry.resolve('Escape', context)?.id).toBe('impact.leave');
      expect(registry.resolve('[', context)?.id).toBe('impact.upLess');
      expect(registry.resolve(']', context)?.id).toBe('impact.upMore');
      expect(registry.resolve('{', context)?.id).toBe('impact.downLess');
      expect(registry.resolve('}', context)?.id).toBe('impact.downMore');
    }
    expect(registry.resolve('i', 'help')).toBeUndefined();
    expect(registry.resolve('[', 'editor')).toBeUndefined();
  });

  it('gives Enter to the bound action: open the diff, or re-focus in the impact view', () => {
    expect(bound('overview.open').resolve('Enter', 'overview')?.id).toBe('overview.open');
    expect(bound('impact.refocus').resolve('Enter', 'overview')?.id).toBe('impact.refocus');
    // Nothing bound: the first context binding, as before.
    expect(bound().resolve('Enter', 'overview')?.id).toBe('overview.open');
    expect(bound('impact.refocus').resolve('Enter', 'picker')?.id).toBe('picker.apply');

    const registry = new KeymapRegistry(ACTIONS);
    const opened = vi.fn();
    const refocused = vi.fn();
    const unbindOpen = registry.bind('overview.open', opened);
    registry.dispatch('Enter', 'overview');
    expect(opened).toHaveBeenCalledOnce();
    // Entering the impact view swaps the bindings (see App).
    unbindOpen();
    registry.bind('impact.refocus', refocused);
    expect(registry.dispatch('Enter', 'overview')).toBe(true);
    expect(refocused).toHaveBeenCalledOnce();
    expect(opened).toHaveBeenCalledOnce();
  });

  it('shows impact hints only while the view binds them', () => {
    const labels = (registry: KeymapRegistry) =>
      registry.hints('overview').map((hint) => hint.label);
    const closed = bound('impact.toggle', 'overview.open');
    expect(labels(closed)).toContain('impact');
    expect(labels(closed)).not.toContain('callers depth');
    expect(labels(closed)).not.toContain('re-focus');

    const open = bound(
      'impact.toggle',
      'impact.leave',
      'impact.refocus',
      'impact.upLess',
      'impact.upMore',
      'impact.downLess',
      'impact.downMore',
    );
    const hints = open.hints('overview');
    expect(hints.map((hint) => hint.label)).toEqual(
      expect.arrayContaining(['impact', 'leave impact', 're-focus', 'callers depth']),
    );
    expect(hints.find((hint) => hint.label === 'callers depth')?.keys).toEqual([['['], [']']]);
    expect(hints.find((hint) => hint.label === 'callees depth')?.keys).toEqual([['{'], ['}']]);
  });
});

describe('impact re-focus history', () => {
  const ref = (path: string): FileRef => ({ changeSetId: 'cs', path });
  const focus = (path: string, symbolId: string | null = null): ImpactFocus => ({
    path,
    symbolId,
  });

  /** What the app does on entering (`i`) and re-focusing (Enter / double-click / stub). */
  function scenario() {
    // Enter the impact view on the service.
    let history = visit(EMPTY_HISTORY, ref(P.service));
    let trail = markFocus([], history, focus(P.service));
    // j to the handler (a plain visit), then Enter re-focuses on it.
    history = visit(history, ref(P.handler));
    trail = markFocus(trail, history, focus(P.handler, S.handlerHandle));
    // j to the page, plain visit without re-focus.
    history = visit(history, ref(P.page));
    return { history, trail };
  }

  it('records re-focus targets against history entries', () => {
    const { history, trail } = scenario();
    expect(history.entries.map((e) => e.path)).toEqual([P.service, P.handler, P.page]);
    expect(focusAt(trail, history)).toBeNull();
    const toHandler = back(history)!;
    expect(focusAt(trail, toHandler.history)).toEqual(focus(P.handler, S.handlerHandle));
    const toService = back(toHandler.history)!;
    expect(focusAt(trail, toService.history)).toEqual(focus(P.service));
    // Forward again re-focuses on the handler.
    expect(focusAt(trail, forward(toService.history)!.history)).toEqual(
      focus(P.handler, S.handlerHandle),
    );
  });

  it('re-focusing on the current file replaces its mark', () => {
    const history = visit(EMPTY_HISTORY, ref(P.service));
    const first = markFocus([], history, focus(P.service));
    const second = markFocus(first, history, focus(P.service, S.servicePlace));
    expect(second).toHaveLength(1);
    expect(focusAt(second, history)).toEqual(focus(P.service, S.servicePlace));
  });

  it('ignores marks whose history entry was replaced by another file', () => {
    const { history, trail } = scenario();
    // Back to the service, then visit another file: the handler entry is dropped and replaced.
    const atService = back(back(history)!.history)!.history;
    const branched = visit(atService, ref(P.order));
    expect(branched.entries.map((e) => e.path)).toEqual([P.service, P.order]);
    expect(focusAt(trail, branched)).toBeNull();
    expect(focusAt(trail, EMPTY_HISTORY)).toBeNull();
    expect(markFocus(trail, EMPTY_HISTORY, focus(P.page))).toBe(trail);
  });
});
