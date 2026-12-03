import { describe, expect, it } from 'vitest';
import { ACTIONS } from '../src/keymap/actions.js';
import { isTextInput, type ActionDefinition } from '../src/keymap/registry.js';
import type { FileRef } from '../src/lib/file-groups.js';
import { reviewSequence, stepInOrder } from '../src/lib/file-order.js';
import { back, EMPTY_HISTORY, forward, visit, type NavigationHistory } from '../src/lib/history.js';

const ref = (path: string, changeSetId = 'cs'): FileRef => ({ changeSetId, path });
const paths = (history: NavigationHistory) => history.entries.map((e) => e.path);

describe('navigation history', () => {
  const visitAll = (...list: string[]) =>
    list.reduce((history, path) => visit(history, ref(path)), EMPTY_HISTORY);

  it('records visits and dedupes consecutive ones', () => {
    const history = visitAll('a', 'b', 'b', 'c');
    expect(paths(history)).toEqual(['a', 'b', 'c']);
    expect(history.cursor).toBe(2);
    expect(visit(history, ref('c'))).toBe(history);
    // Another change set is another file.
    expect(paths(visit(history, ref('c', 'other')))).toEqual(['a', 'b', 'c', 'c']);
  });

  it('goes back and forward without recording', () => {
    const history = visitAll('a', 'b', 'c');
    const first = back(history);
    expect(first?.ref).toEqual(ref('b'));
    const second = back(first!.history);
    expect(second?.ref).toEqual(ref('a'));
    expect(back(second!.history)).toBeNull();
    expect(paths(second!.history)).toEqual(['a', 'b', 'c']);

    const again = forward(second!.history);
    expect(again?.ref).toEqual(ref('b'));
    expect(forward(forward(again!.history)!.history)).toBeNull();
    expect(forward(history)).toBeNull();
    expect(back(EMPTY_HISTORY)).toBeNull();
  });

  it('truncates the forward part on a visit while back in history', () => {
    const history = back(back(visitAll('a', 'b', 'c'))!.history)!.history;
    // Visiting the current entry keeps the forward part.
    expect(visit(history, ref('a'))).toBe(history);
    const branched = visit(history, ref('d'));
    expect(paths(branched)).toEqual(['a', 'd']);
    expect(forward(branched)).toBeNull();
  });

  it('caps the number of entries', () => {
    let history = EMPTY_HISTORY;
    for (let i = 0; i < 10; i++) history = visit(history, ref(`f${i}`), 4);
    expect(paths(history)).toEqual(['f6', 'f7', 'f8', 'f9']);
    expect(history.cursor).toBe(3);
  });

  it('skips entries that are no longer valid', () => {
    const history = visitAll('a', 'gone', 'c');
    const valid = (r: FileRef) => r.path !== 'gone';
    const previous = back(history, valid);
    expect(previous?.ref).toEqual(ref('a'));
    expect(previous?.history.cursor).toBe(0);
    expect(forward(previous!.history, valid)?.ref).toEqual(ref('c'));
  });
});

describe('file order', () => {
  const list = ['a', 'b', 'c', 'd'].map((p) => ref(p));
  // Visual order: d, then a chain of b and x, then a.
  const graph = { changeSetId: 'cs', cards: [['d'], ['b', 'x'], ['a']] };

  it('walks the list order without a graph', () => {
    expect(stepInOrder(list, null, ref('b'), 1)).toEqual(ref('c'));
    expect(stepInOrder(list, null, ref('a'), -1)).toEqual(ref('a'));
    expect(stepInOrder(list, null, null, 1)).toEqual(ref('a'));
  });

  it('walks the graph cards in visual order, entering a chain at its first file', () => {
    expect(stepInOrder(list, graph, ref('d'), 1)).toEqual(ref('b'));
    expect(stepInOrder(list, graph, ref('x'), 1)).toEqual(ref('a'));
    expect(stepInOrder(list, graph, ref('a'), -1)).toEqual(ref('b'));
    expect(stepInOrder(list, graph, ref('a'), 1)).toEqual(ref('a'));
    expect(stepInOrder(list, graph, null, 1)).toEqual(ref('d'));
  });

  it('falls back to the list for files without a card or before the graph is laid out', () => {
    expect(stepInOrder(list, graph, ref('c'), 1)).toEqual(ref('d'));
    expect(stepInOrder(list, { changeSetId: 'cs', cards: [] }, ref('b'), 1)).toEqual(ref('c'));
    expect(stepInOrder([...list, ref('e', 'other')], graph, ref('e', 'other'), -1)).toEqual(
      ref('d'),
    );
  });

  it('searches the graph cards first, then the rest of the list', () => {
    expect(reviewSequence(list, null)).toEqual(list);
    expect(reviewSequence([...list, ref('a', 'other')], graph).map((r) => r.path)).toEqual([
      'd',
      'b',
      'x',
      'a',
      'c',
      'a',
    ]);
  });
});

describe('isTextInput', () => {
  const input = (type?: string) => ({ tagName: 'INPUT', ...(type === undefined ? {} : { type }) });

  it('counts text-like inputs, text areas, selects and editable content', () => {
    for (const type of [undefined, '', 'text', 'search', 'email', 'url', 'number', 'password'])
      expect(isTextInput(input(type)), String(type)).toBe(true);
    expect(isTextInput({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isTextInput({ tagName: 'SELECT' })).toBe(true);
    expect(isTextInput({ tagName: 'DIV', isContentEditable: true })).toBe(true);
  });

  it('does not count checkboxes, radios, buttons or other elements', () => {
    for (const type of ['checkbox', 'radio', 'button', 'submit'])
      expect(isTextInput(input(type)), type).toBe(false);
    expect(isTextInput({ tagName: 'BUTTON' })).toBe(false);
    expect(isTextInput({ tagName: 'DIV', isContentEditable: false })).toBe(false);
    expect(isTextInput(null)).toBe(false);
    // A target that is not an element, like the window.
    expect(isTextInput({ addEventListener: () => undefined })).toBe(false);
  });
});

describe('key actions', () => {
  it('only adds keys per context, never swaps them', () => {
    for (const action of ACTIONS as readonly ActionDefinition[]) {
      for (const keys of Object.values(action.contextKeys ?? {})) {
        for (const key of action.keys) expect(keys, `${action.id} keeps ${key}`).toContain(key);
      }
    }
  });
});
