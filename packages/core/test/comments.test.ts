import type { DiffLine, FileDiff, ReviewComment, ReviewThread } from '@graph-review/core';
import {
  anchorFromPicks,
  commentableLines,
  commentCountsByPath,
  isCommentableLine,
  lineAnchorError,
  permalink,
  permalinkCommentBody,
  threadPlacement,
} from '@graph-review/core';
import { describe, expect, it } from 'vitest';

const ctx = (oldLine: number, newLine: number): DiffLine => ({
  kind: 'context',
  text: '',
  oldLine,
  newLine,
  noNewlineAtEof: false,
});
const del = (oldLine: number): DiffLine => ({
  kind: 'del',
  text: '',
  oldLine,
  newLine: null,
  noNewlineAtEof: false,
});
const add = (newLine: number): DiffLine => ({
  kind: 'add',
  text: '',
  oldLine: null,
  newLine,
  noNewlineAtEof: false,
});

/** Two hunks: old 1-4 → new 1-4 (line 2 replaced), old 20-22 → new 20-23 (line 21 added). */
const file: FileDiff = {
  path: 'src/a.ts',
  oldPath: 'src/a.ts',
  newPath: 'src/a.ts',
  status: 'modified',
  similarity: null,
  oldMode: null,
  newMode: null,
  oldBlob: 'o1',
  newBlob: 'n1',
  binary: false,
  submodule: false,
  additions: 2,
  deletions: 1,
  diffHash: 'h',
  hunks: [
    {
      oldStart: 1,
      oldLines: 4,
      newStart: 1,
      newLines: 4,
      section: '',
      lines: [ctx(1, 1), del(2), add(2), ctx(3, 3), ctx(4, 4)],
    },
    {
      oldStart: 20,
      oldLines: 3,
      newStart: 20,
      newLines: 4,
      section: '',
      lines: [ctx(20, 20), add(21), ctx(21, 22), ctx(22, 23)],
    },
  ],
};

const comment = (patch: Partial<ReviewComment> = {}): ReviewComment => ({
  id: 'c',
  author: 'me',
  authorAvatarUrl: null,
  body: 'b',
  bodyHTML: '<p>b</p>',
  createdAt: '2026-01-01T00:00:00Z',
  lastEditedAt: null,
  url: 'u',
  state: 'submitted',
  viewerDidAuthor: false,
  viewerCanUpdate: false,
  viewerCanDelete: false,
  ...patch,
});

const thread = (patch: Partial<ReviewThread> = {}): ReviewThread => ({
  id: 't',
  path: 'src/a.ts',
  subject: 'line',
  side: 'RIGHT',
  line: 2,
  startSide: null,
  startLine: null,
  originalLine: 2,
  originalStartLine: null,
  originalCommitSha: 'sha',
  isResolved: false,
  isOutdated: false,
  resolvedBy: null,
  viewerCanReply: true,
  viewerCanResolve: true,
  viewerCanUnresolve: false,
  comments: [comment()],
  ...patch,
});

describe('comment anchoring', () => {
  it('allows line comments on hunk lines only, per side', () => {
    const lines = commentableLines(file);
    expect([...lines.LEFT.keys()]).toEqual([1, 2, 3, 4, 20, 21, 22]);
    expect([...lines.RIGHT.keys()]).toEqual([1, 2, 3, 4, 20, 21, 22, 23]);
    expect(isCommentableLine(file, 'RIGHT', 21)).toBe(true);
    expect(isCommentableLine(file, 'RIGHT', 10)).toBe(false);
    expect(isCommentableLine(file, 'LEFT', 23)).toBe(false);
    expect(commentableLines({ ...file, binary: true }).RIGHT.size).toBe(0);
  });

  it('validates single lines and ranges', () => {
    expect(lineAnchorError(file, { side: 'RIGHT', line: 2 })).toBeNull();
    expect(lineAnchorError(file, { side: 'LEFT', line: 2 })).toBeNull();
    expect(lineAnchorError(file, { side: 'RIGHT', line: 10 })).toMatch(/not part of the diff/);
    expect(lineAnchorError(file, { side: 'RIGHT', line: 4, startLine: 1 })).toBeNull();
    // A range may start on the deleted (LEFT) line and end on the RIGHT side.
    expect(
      lineAnchorError(file, { side: 'RIGHT', line: 3, startSide: 'LEFT', startLine: 2 }),
    ).toBeNull();
    expect(lineAnchorError(file, { side: 'RIGHT', line: 21, startLine: 3 })).toMatch(/one hunk/);
    expect(lineAnchorError(file, { side: 'RIGHT', line: 1, startLine: 4 })).toMatch(/start before/);
    expect(lineAnchorError(file, { side: 'RIGHT', line: 4, startLine: 9 })).toMatch(
      /line 9 \(RIGHT\)/,
    );
  });

  it('builds anchors from picks in either order', () => {
    expect(anchorFromPicks(file, { side: 'RIGHT', line: 4 }, { side: 'RIGHT', line: 1 })).toEqual({
      side: 'RIGHT',
      line: 4,
      startSide: 'RIGHT',
      startLine: 1,
    });
    expect(anchorFromPicks(file, { side: 'RIGHT', line: 3 }, { side: 'LEFT', line: 2 })).toEqual({
      side: 'RIGHT',
      line: 3,
      startSide: 'LEFT',
      startLine: 2,
    });
    expect(anchorFromPicks(file, { side: 'LEFT', line: 2 }, { side: 'LEFT', line: 2 })).toEqual({
      side: 'LEFT',
      line: 2,
    });
    expect(anchorFromPicks(file, { side: 'RIGHT', line: 2 }, { side: 'RIGHT', line: 22 })).toBe(
      null,
    );
    expect(anchorFromPicks(file, { side: 'RIGHT', line: 2 }, { side: 'RIGHT', line: 10 })).toBe(
      null,
    );
  });
});

describe('threads', () => {
  it('places threads inline, with the file, or as outdated', () => {
    expect(threadPlacement(thread({ startLine: 1, startSide: 'RIGHT' }))).toEqual({
      kind: 'line',
      side: 'RIGHT',
      line: 2,
      startLine: 1,
    });
    expect(threadPlacement(thread({ subject: 'file', side: null, line: null }))).toEqual({
      kind: 'file',
    });
    expect(threadPlacement(thread({ isOutdated: true, line: null }))).toEqual({
      kind: 'outdated',
    });
  });

  it('counts open threads and the viewer drafts per file', () => {
    const counts = commentCountsByPath([
      thread(),
      thread({ isResolved: true }),
      thread({
        comments: [
          comment(),
          comment({ state: 'pending', viewerDidAuthor: true }),
          comment({ state: 'pending', viewerDidAuthor: true }),
        ],
      }),
      thread({ path: 'b.ts', isResolved: true }),
    ]);
    expect(Object.fromEntries(counts)).toEqual({
      'src/a.ts': { open: 2, drafts: 2 },
      'b.ts': { open: 0, drafts: 0 },
    });
  });
});

describe('permalinks', () => {
  const repo = { host: 'github.com', owner: 'acme', name: 'app' };

  it('links a commit, a path and a line range', () => {
    expect(permalink(repo, 'abc', 'src/My File#1.ts', { start: 9, end: 4 })).toBe(
      'https://github.com/acme/app/blob/abc/src/My%20File%231.ts#L4-L9',
    );
    expect(permalink(repo, 'abc', 'a.ts', { start: 3, end: 3 })).toBe(
      'https://github.com/acme/app/blob/abc/a.ts#L3',
    );
    expect(permalink({ ...repo, host: 'ghe.example.com' }, 'abc', 'a.ts')).toBe(
      'https://ghe.example.com/acme/app/blob/abc/a.ts',
    );
  });

  it('puts the link on its own line before the text', () => {
    expect(permalinkCommentBody('https://x', '  Why?\n')).toBe('https://x\n\nWhy?');
  });
});
