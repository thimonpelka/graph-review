import type { DiffLine, FileDiff } from '@graph-review/core';
import type { ReviewThread } from '@graph-review/core/comments';
import type { CommentsStateResponse } from '@graph-review/core/protocol';
import { describe, expect, it } from 'vitest';
import {
  anchorLabel,
  commentTarget,
  draftCommentCount,
  fileThreads,
  threadLabel,
  writeBlocker,
  type CommentContext,
} from '../src/lib/comments.js';
import { DraftStore, draftKey, type Draft } from '../src/lib/drafts.js';

const line = (kind: DiffLine['kind'], oldLine: number | null, newLine: number | null) =>
  ({ kind, text: '', oldLine, newLine, noNewlineAtEof: false }) satisfies DiffLine;

/** One hunk around lines 10-12: old 11 replaced by new 11. */
const prFile = {
  path: 'src/new.ts',
  oldPath: 'src/old.ts',
  newPath: 'src/new.ts',
  binary: false,
  submodule: false,
  hunks: [
    {
      oldStart: 10,
      oldLines: 3,
      newStart: 10,
      newLines: 3,
      section: '',
      lines: [
        line('context', 10, 10),
        line('del', 11, null),
        line('add', null, 11),
        line('context', 12, 12),
      ],
    },
  ],
} as FileDiff;

const context: CommentContext = {
  path: 'src/new.ts',
  changeSetId: 'all',
  oldPath: 'src/old.ts',
  newPath: 'src/new.ts',
  prFile,
  inPullRequest: true,
};

const thread = (patch: Partial<ReviewThread>): ReviewThread => ({
  id: 't',
  path: 'src/new.ts',
  subject: 'line',
  side: 'RIGHT',
  line: 11,
  startSide: null,
  startLine: null,
  originalLine: 11,
  originalStartLine: null,
  originalCommitSha: null,
  isResolved: false,
  isOutdated: false,
  resolvedBy: null,
  viewerCanReply: true,
  viewerCanResolve: true,
  viewerCanUnresolve: false,
  comments: [],
  ...patch,
});

class MemoryStorage {
  data = new Map<string, string>();
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

describe('comment targets', () => {
  it('makes review comments for lines in the PR diff', () => {
    expect(
      commentTarget(context, {
        start: { side: 'RIGHT', line: 12 },
        end: { side: 'RIGHT', line: 10 },
      }),
    ).toEqual({
      kind: 'thread',
      path: 'src/new.ts',
      anchor: { side: 'RIGHT', line: 12, startSide: 'RIGHT', startLine: 10 },
    });
    expect(
      commentTarget(context, {
        start: { side: 'LEFT', line: 11 },
        end: { side: 'LEFT', line: 11 },
      }),
    ).toEqual({ kind: 'thread', path: 'src/new.ts', anchor: { side: 'LEFT', line: 11 } });
    expect(commentTarget(context, null)).toEqual({
      kind: 'thread',
      path: 'src/new.ts',
      anchor: null,
    });
  });

  it('falls back to permalink comments outside the PR diff', () => {
    // Expanded context line, on the base side: links the old path.
    expect(
      commentTarget(context, { start: { side: 'LEFT', line: 3 }, end: { side: 'LEFT', line: 5 } }),
    ).toEqual({
      kind: 'permalink',
      reference: {
        changeSet: 'all',
        path: 'src/old.ts',
        side: 'base',
        lines: { start: 3, end: 5 },
      },
    });
    // A commit subset: lines are not the PR's, so even changed lines get a permalink.
    expect(
      commentTarget(
        { ...context, prFile: null },
        { start: { side: 'RIGHT', line: 11 }, end: { side: 'RIGHT', line: 11 } },
      ),
    ).toMatchObject({
      kind: 'permalink',
      reference: { side: 'head', lines: { start: 11, end: 11 } },
    });
    // An unchanged context file from the graph: the whole file without a line.
    const contextFile = { ...context, oldPath: null, prFile: null, inPullRequest: false };
    expect(commentTarget(contextFile, null)).toEqual({
      kind: 'permalink',
      reference: { changeSet: 'all', path: 'src/new.ts', side: 'head' },
    });
  });

  it('labels anchors and threads', () => {
    expect(anchorLabel(null)).toBe('file');
    expect(anchorLabel({ side: 'RIGHT', line: 4 })).toBe('line 4');
    expect(anchorLabel({ side: 'LEFT', line: 4, startLine: 2 })).toBe('old lines 2–4');
    expect(anchorLabel({ side: 'RIGHT', line: 4, startSide: 'LEFT', startLine: 3 })).toBe(
      'old line 3 – line 4',
    );
    expect(threadLabel(thread({ isOutdated: true, line: null, originalLine: 7 }))).toBe(
      'was line 7',
    );
  });
});

describe('file threads', () => {
  const drafts: Draft[] = [
    {
      key: 'a',
      target: { kind: 'thread', path: 'src/new.ts', anchor: { side: 'RIGHT', line: 10 } },
      body: 'x',
      updatedAt: 0,
    },
    {
      key: 'b',
      target: { kind: 'thread', path: 'src/new.ts', anchor: null },
      body: '',
      updatedAt: 0,
    },
    {
      key: 'c',
      target: {
        kind: 'permalink',
        reference: { changeSet: 'all', path: 'src/new.ts', side: 'head' },
      },
      body: '',
      updatedAt: 0,
    },
    {
      key: 'd',
      target: { kind: 'thread', path: 'other.ts', anchor: null },
      body: '',
      updatedAt: 0,
    },
  ];
  const threads = [
    thread({ id: 'line' }),
    thread({ id: 'left', side: 'LEFT' }),
    thread({ id: 'file', subject: 'file', side: null, line: null }),
    thread({ id: 'old', isOutdated: true, side: null, line: null }),
    thread({ id: 'elsewhere', path: 'other.ts' }),
  ];

  it('places line threads and drafts inline when the diff shows PR lines', () => {
    const result = fileThreads(threads, drafts, 'src/new.ts', true);
    expect(result.inline.RIGHT.get(11)?.threads.map((t) => t.id)).toEqual(['line']);
    expect(result.inline.LEFT.get(11)?.threads.map((t) => t.id)).toEqual(['left']);
    expect(result.inline.RIGHT.get(10)?.drafts.map((d) => d.key)).toEqual(['a']);
    expect(result.listed.map((t) => t.id)).toEqual(['file']);
    expect(result.outdated.map((t) => t.id)).toEqual(['old']);
    expect(result.listedDrafts.map((d) => d.key)).toEqual(['b', 'c']);
  });

  it('lists everything when lines cannot be placed', () => {
    const result = fileThreads(threads, drafts, 'src/new.ts', false);
    expect(result.inline.RIGHT.size + result.inline.LEFT.size).toBe(0);
    expect(result.listed.map((t) => t.id)).toEqual(['line', 'left', 'file']);
    expect(result.listedDrafts.map((d) => d.key)).toEqual(['a', 'b', 'c']);
  });
});

describe('comment state helpers', () => {
  const state = {
    unavailable: null,
    readOnly: false,
    threads: [
      thread({
        comments: [
          { state: 'pending', viewerDidAuthor: true },
          { state: 'submitted', viewerDidAuthor: true },
        ] as ReviewThread['comments'],
      }),
    ],
  } as CommentsStateResponse;

  it('counts drafts and explains why writing is blocked', () => {
    expect(draftCommentCount(state)).toBe(1);
    expect(writeBlocker(state)).toBeNull();
    expect(writeBlocker({ ...state, readOnly: true })).toMatch(/read-only/);
    expect(writeBlocker({ ...state, unavailable: 'no PR' })).toBe('no PR');
    expect(writeBlocker(null)).toMatch(/Loading/);
  });
});

describe('draft store', () => {
  it('persists typed drafts across instances and drops empty ones', () => {
    const storage = new MemoryStorage();
    const store = new DraftStore(storage, 'k');
    const target = { kind: 'reply', path: 'a.ts', threadId: 'T1' } as const;
    const key = store.open(target);
    expect(key).toBe(draftKey(target));
    expect(store.takeFocus(key)).toBe(true);
    expect(store.takeFocus(key)).toBe(false);
    store.open({ kind: 'thread', path: 'a.ts', anchor: null });
    store.setBody(key, 'half-typed');

    const reloaded = new DraftStore(storage, 'k');
    expect([...reloaded.snapshot().values()].map((d) => [d.key, d.body])).toEqual([
      [key, 'half-typed'],
    ]);
    // Re-opening keeps the text typed earlier.
    reloaded.open(target, 'ignored');
    expect(reloaded.snapshot().get(key)?.body).toBe('half-typed');
    reloaded.discard(key);
    expect(storage.data.size).toBe(0);
  });

  it('notifies subscribers and survives broken storage', () => {
    const broken = {
      getItem: () => '{not json',
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => undefined,
    };
    const store = new DraftStore(broken, 'k');
    let calls = 0;
    store.subscribe(() => calls++);
    const key = store.open({ kind: 'summary' });
    store.setBody(key, 'text');
    expect(calls).toBe(2);
    expect(store.snapshot().get(key)?.body).toBe('text');
  });
});
