import type { FileDiff } from '@graph-review/core';
import type { FileListResponse } from '@graph-review/core/protocol';
import { describe, expect, it, vi } from 'vitest';
import { ACTIONS } from '../src/keymap/actions.js';
import { keysIn, KeymapRegistry, normalizeKey } from '../src/keymap/registry.js';
import { toUnifiedDiffText } from '../src/lib/diff-text.js';
import { flattenGroups, groupFiles, stepFile } from '../src/lib/file-groups.js';
import {
  clickCommit,
  EMPTY_SELECTION,
  isContiguous,
  orderedSelection,
} from '../src/lib/selection.js';

describe('commit selection', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  const plain = { range: false, toggle: false };

  it('supports click, shift-click ranges and ctrl-click toggles', () => {
    let state = clickCommit(EMPTY_SELECTION, order, 'b', plain);
    state = clickCommit(state, order, 'd', { range: true, toggle: false });
    expect(orderedSelection(state, order)).toEqual(['b', 'c', 'd']);
    expect(isContiguous(state, order)).toBe(true);

    state = clickCommit(state, order, 'c', { range: false, toggle: true });
    expect(orderedSelection(state, order)).toEqual(['b', 'd']);
    expect(isContiguous(state, order)).toBe(false);

    // ctrl+shift adds a range from the new anchor without dropping the rest.
    state = clickCommit(state, order, 'a', { range: false, toggle: true });
    state = clickCommit(state, order, 'a', { range: true, toggle: true });
    expect(orderedSelection(state, order)).toEqual(['a', 'b', 'd']);
  });

  it('selects ranges upwards from the anchor', () => {
    const state = clickCommit(clickCommit(EMPTY_SELECTION, order, 'd', plain), order, 'b', {
      range: true,
      toggle: false,
    });
    expect(orderedSelection(state, order)).toEqual(['b', 'c', 'd']);
  });
});

describe('file grouping', () => {
  const entry = (path: string, category: 'source' | 'test' | 'generated') =>
    ({ path, category }) as FileListResponse['changeSets'][number]['files'][number];
  const list: FileListResponse = {
    changeSets: [
      {
        id: 'all',
        label: 'x',
        baseRev: 'b',
        headRev: 'h',
        files: [
          entry('z.ts', 'source'),
          entry('gen/api.ts', 'generated'),
          entry('a.test.ts', 'test'),
          entry('a.ts', 'source'),
        ],
      },
    ],
  };

  it('orders changed, tests, generated and steps through them', () => {
    const groups = groupFiles(list);
    expect(groups[0]!.groups.map((g) => g.title)).toEqual(['Changed', 'Tests', 'Generated']);
    const order = flattenGroups(groups);
    expect(order.map((f) => f.path)).toEqual(['a.ts', 'z.ts', 'a.test.ts', 'gen/api.ts']);
    expect(stepFile(order, null, 1)?.path).toBe('a.ts');
    expect(stepFile(order, order[1]!, 1)?.path).toBe('a.test.ts');
    expect(stepFile(order, order[3]!, 1)?.path).toBe('gen/api.ts');
  });
});

describe('unified diff text', () => {
  it('round-trips the parsed model and strips carriage returns', () => {
    const file = {
      path: 'f.cs',
      oldPath: 'f.cs',
      newPath: 'f.cs',
      hunks: [
        {
          oldStart: 1,
          oldLines: 1,
          newStart: 1,
          newLines: 1,
          section: 'class A',
          lines: [
            { kind: 'del', text: 'old\r', oldLine: 1, newLine: null, noNewlineAtEof: false },
            { kind: 'add', text: 'new', oldLine: null, newLine: 1, noNewlineAtEof: true },
          ],
        },
      ],
    } as unknown as FileDiff;
    expect(toUnifiedDiffText(file)).toBe(
      '--- a/f.cs\n+++ b/f.cs\n@@ -1,1 +1,1 @@ class A\n-old\n+new\n\\ No newline at end of file\n',
    );
  });
});

describe('keymap registry', () => {
  const key = (k: string, shiftKey = false) =>
    normalizeKey({ key: k, shiftKey, ctrlKey: false, metaKey: false, altKey: false });

  it('normalizes keys', () => {
    expect(key('?', true)).toBe('?');
    expect(key('J', true)).toBe('J');
    expect(key('ArrowDown', true)).toBe('Shift+ArrowDown');
    expect(key(' ')).toBe('Space');
  });

  it('prefers context bindings and suspends globals in modal contexts', () => {
    const registry = new KeymapRegistry(ACTIONS);
    expect(registry.resolve('ArrowDown', 'overview')?.id).toBe('file.next');
    expect(registry.resolve('ArrowDown', 'picker')?.id).toBe('picker.down');
    expect(registry.resolve('J', 'diff')?.id).toBe('hunk.next');
    expect(registry.resolve('n', 'picker')).toBeUndefined();
    expect(registry.resolve('?', 'help')?.id).toBe('help.close');
    expect(registry.resolve('Escape', 'finish')?.id).toBe('finish.close');
    expect(registry.resolve('c', 'editor')).toBeUndefined();
  });

  it('dispatches to bound handlers and treats planned actions as inert', () => {
    const registry = new KeymapRegistry(ACTIONS);
    const handler = vi.fn();
    const unbind = registry.bind('hunk.next', handler);
    expect(registry.dispatch('J', 'diff')).toBe(true);
    expect(handler).toHaveBeenCalledOnce();
    unbind();
    expect(registry.dispatch('J', 'diff')).toBe(true);
    expect(handler).toHaveBeenCalledOnce();

    const commented = vi.fn();
    registry.bind('comment.add', commented);
    expect(registry.dispatch('c', 'overview')).toBe(true);
    expect(commented).toHaveBeenCalledOnce();
    expect(registry.dispatch('x', 'overview')).toBe(false);

    const withPlanned = new KeymapRegistry([
      { id: 'later', keys: ['x'], label: 'later', description: '', plannedFor: 'M9' },
    ]);
    const planned = vi.fn();
    withPlanned.bind('later', planned);
    expect(withPlanned.dispatch('x', 'overview')).toBe(true);
    expect(planned).not.toHaveBeenCalled();
  });

  it('exposes every spec keybinding in the hints', () => {
    const registry = new KeymapRegistry(ACTIONS);
    const keys = (['overview', 'diff'] as const).flatMap((context) =>
      registry.hints(context).flatMap((h) => h.keys.flat()),
    );
    for (const k of ['j', 'k', 'J', 'K', 'n', 'N', 'v', 'c', 'f', 'ArrowLeft', 'h', 'l', '?'])
      expect(keys).toContain(k);
  });

  it('binds the vim key next to every arrow key', () => {
    const vim: Record<string, string> = {
      ArrowLeft: 'h',
      ArrowDown: 'j',
      ArrowUp: 'k',
      ArrowRight: 'l',
      'Shift+ArrowLeft': 'H',
      'Shift+ArrowDown': 'J',
      'Shift+ArrowUp': 'K',
      'Shift+ArrowRight': 'L',
    };
    const contexts = ['overview', 'diff', 'picker', 'help', 'finish', 'editor'] as const;
    const registry = new KeymapRegistry(ACTIONS);
    let arrows = 0;
    for (const context of contexts) {
      for (const [arrow, letter] of Object.entries(vim)) {
        const action = registry.resolve(arrow, context);
        if (!action) continue;
        arrows++;
        expect(registry.resolve(letter, context)?.id, `${letter} in ${context}`).toBe(action.id);
      }
    }
    expect(arrows).toBe(8); // overview ←↓↑→, picker ↓↑ and Shift+↓↑
  });

  it('binds j/k to files and J/K to hunks in both panes (no context swap)', () => {
    const registry = new KeymapRegistry(ACTIONS);
    for (const context of ['overview', 'diff'] as const) {
      expect(registry.resolve('j', context)?.id, context).toBe('file.next');
      expect(registry.resolve('k', context)?.id, context).toBe('file.prev');
      expect(registry.resolve('J', context)?.id, context).toBe('hunk.next');
      expect(registry.resolve('K', context)?.id, context).toBe('hunk.prev');
      expect(registry.resolve('n', context)?.id, context).toBe('review.nextUnreviewed');
      expect(registry.resolve('N', context)?.id, context).toBe('review.prevVisited');
      expect(registry.resolve('v', context)?.id, context).toBe('review.toggleViewed');
      expect(registry.resolve('V', context)?.id, context).toBe('review.viewedAndNext');
      // L is reserved for the layer toggle (graph.toggleLayers).
      expect([undefined, 'graph.toggleLayers'], context).toContain(
        registry.resolve('L', context)?.id,
      );
    }
    expect(registry.resolve('ArrowDown', 'overview')?.id).toBe('file.next');
    expect(registry.resolve('ArrowUp', 'overview')?.id).toBe('file.prev');
    expect(registry.resolve('ArrowDown', 'diff')).toBeUndefined();
    expect(registry.resolve('h', 'overview')?.id).toBe('graph.callers');
    expect(registry.resolve('l', 'overview')?.id).toBe('graph.callees');
    expect(registry.resolve('h', 'diff')).toBeUndefined();
    expect(registry.resolve('l', 'diff')).toBeUndefined();
    expect(registry.resolve('R', 'overview')?.id).toBe('review.reload');
    expect(registry.resolve('s', 'diff')?.id).toBe('diff.toggleMode');
    expect(registry.resolve('s', 'picker')?.id).toBe('picker.sinceLastReview');
    expect(registry.resolve('l', 'picker')).toBeUndefined();
    expect(registry.resolve('J', 'picker')?.id).toBe('picker.extendDown');
  });

  it('never binds one key to two actions of the same precedence in a context', () => {
    // A global binding shadowed by a context-specific one is fine: resolve prefers the latter.
    // A view's keys (`mode`) may reuse a key outside the view: only one of them is bound.
    const registry = new KeymapRegistry(ACTIONS);
    const contexts = ['overview', 'diff', 'picker', 'help', 'finish', 'editor'] as const;
    for (const context of contexts) {
      const seen = new Set<string>();
      for (const action of registry.actions) {
        if (!registry.isActive(action, context)) continue;
        const specific =
          action.contexts !== undefined || action.contextKeys?.[context] !== undefined;
        for (const k of keysIn(action, context)) {
          const slot = `${specific ? 'specific' : 'global'} ${action.mode ?? ''} ${k}`;
          expect(seen.has(slot), `${k} in ${context} (${action.id})`).toBe(false);
          seen.add(slot);
        }
      }
    }
  });

  it('merges grouped hints and shows every key per action', () => {
    const registry = new KeymapRegistry(ACTIONS);
    const overview = registry.hints('overview');
    const show = (h: (typeof overview)[number]) =>
      `${h.keys.map((keys) => keys.join('/')).join(' ')} ${h.label}`;
    expect(overview.map(show)).toEqual(
      expect.arrayContaining([
        'ArrowDown/j ArrowUp/k file',
        'J K hunk',
        'ArrowLeft/h callers',
        'ArrowRight/l callees',
      ]),
    );
    expect(registry.hints('diff').map(show)).toEqual(
      expect.arrayContaining(['j k file', 'J K hunk']),
    );
    expect(registry.hints('picker').map(show)).toEqual(
      expect.arrayContaining([
        'ArrowDown/j ArrowUp/k move',
        'Shift+ArrowDown/J Shift+ArrowUp/K extend',
        's since last review',
      ]),
    );
  });
});
