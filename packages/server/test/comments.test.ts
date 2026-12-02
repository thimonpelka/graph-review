import type { Comparison, DiffLine, FileDiff } from '@graph-review/core';
import { GitHubApiError } from '@graph-review/github';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeCommentsClient } from '../../../test-utils/fake-comments-client.js';
import { CommentsTracker } from '../src/comments.js';
import { BadRequestError, NotFoundError } from '../src/errors.js';

const line = (kind: DiffLine['kind'], oldLine: number | null, newLine: number | null) =>
  ({ kind, text: '', oldLine, newLine, noNewlineAtEof: false }) satisfies DiffLine;

/** One hunk: new lines 1-3 with line 2 added, old lines 1-2. */
const file = {
  path: 'src/a.ts',
  status: 'modified',
  hunks: [
    {
      oldStart: 1,
      oldLines: 2,
      newStart: 1,
      newLines: 3,
      section: '',
      lines: [line('context', 1, 1), line('add', null, 2), line('context', 2, 3)],
    },
  ],
} as FileDiff;

const scope: Comparison = {
  spec: { kind: 'pr', number: 1 },
  mode: 'three-dot',
  label: 'pr',
  baseSha: 'base',
  headSha: 'head',
  commits: ['head'],
  changeSets: [{ id: 'all', label: 'all', baseRev: 'base', headRev: 'head', files: [file] }],
  conflict: null,
};

describe('CommentsTracker', () => {
  const trackers: CommentsTracker[] = [];
  afterEach(() => {
    for (const tracker of trackers.splice(0)) tracker.dispose();
  });

  function setup(client = new FakeCommentsClient(), readOnly = false) {
    let changes = 0;
    const tracker = new CommentsTracker({
      client,
      pr: { host: 'github.com', owner: 'o', name: 'r', number: 1 },
      scope,
      readOnly,
      refreshIntervalMs: null,
      onChange: () => changes++,
    });
    trackers.push(tracker);
    return { client, tracker, changes: () => changes };
  }

  it('fetches threads with the viewer, author and anchor commit', async () => {
    const { client, tracker } = setup();
    client.threads = [client.seedThread()];
    await tracker.refresh();
    expect(tracker.state()).toMatchObject({
      status: 'ok',
      viewer: 'me',
      pullRequestAuthor: 'bob',
      headSha: 'head',
      remoteHeadSha: 'head',
      repository: { host: 'github.com', owner: 'o', name: 'r' },
      pendingReview: null,
    });
    expect(tracker.state().threads).toHaveLength(1);
  });

  it('creates the pending review lazily, once, even for concurrent comments', async () => {
    const { client, tracker } = setup();
    await tracker.refresh();
    await Promise.all([
      tracker.addThread({ path: 'src/a.ts', body: 'one', anchor: { side: 'RIGHT', line: 2 } }),
      tracker.addThread({
        path: 'src/a.ts',
        body: 'two',
        anchor: { side: 'RIGHT', line: 3, startLine: 1 },
      }),
      tracker.addThread({ path: 'src/a.ts', body: 'file', anchor: null }),
    ]);
    expect(client.created).toEqual([{ id: 'R_1', commitSha: 'head' }]);
    const { threads, pendingReview } = tracker.state();
    expect(pendingReview).toEqual({ id: 'R_1', commitSha: 'head' });
    expect(threads.map((t) => [t.subject, t.line, t.startLine, t.comments[0]!.state])).toEqual([
      ['line', 2, null, 'pending'],
      ['line', 3, 1, 'pending'],
      ['file', null, null, 'pending'],
    ]);
  });

  it("reuses the viewer's existing pending review", async () => {
    const client = new FakeCommentsClient();
    client.pending = { id: 'R_OLD', commitSha: 'older' };
    const { tracker } = setup(client);
    // Not known from the fetch yet (opened before the review was started elsewhere).
    client.pending = null;
    await tracker.refresh();
    client.pending = { id: 'R_OLD', commitSha: 'older' };
    await tracker.addThread({ path: 'src/a.ts', body: 'x', anchor: { side: 'LEFT', line: 1 } });
    expect(client.created).toEqual([]);
    expect(tracker.state().pendingReview).toEqual({ id: 'R_OLD', commitSha: 'older' });
  });

  it('rejects anchors outside the diff and unknown files before calling GitHub', async () => {
    const { client, tracker } = setup();
    await tracker.refresh();
    expect(() =>
      tracker.addThread({ path: 'src/a.ts', body: 'x', anchor: { side: 'RIGHT', line: 9 } }),
    ).toThrow(BadRequestError);
    expect(() =>
      tracker.addThread({
        path: 'src/a.ts',
        body: 'x',
        anchor: { side: 'RIGHT', line: 1, startLine: 3 },
      }),
    ).toThrow(/start before/);
    expect(() => tracker.addThread({ path: 'other.ts', body: 'x', anchor: null })).toThrow(
      NotFoundError,
    );
    expect(() => tracker.addThread({ path: 'src/a.ts', body: '  ', anchor: null })).toThrow(
      /empty/,
    );
    expect(client.created).toEqual([]);
  });

  it('replies, edits and deletes drafts, and resolves threads', async () => {
    const { client, tracker } = setup();
    client.threads = [client.seedThread()];
    await tracker.refresh();
    const [seeded] = tracker.state().threads;

    await tracker.addReply({ threadId: seeded!.id, body: 'reply' });
    const reply = tracker.state().threads[0]!.comments[1]!;
    expect(reply).toMatchObject({ body: 'reply', state: 'pending', viewerDidAuthor: true });
    expect(client.created).toHaveLength(1);

    await tracker.updateComment(reply.id, 'edited');
    expect(tracker.state().threads[0]!.comments[1]!.body).toBe('edited');
    // Someone else's (or a submitted) comment cannot be changed from here.
    await expect(tracker.updateComment(seeded!.comments[0]!.id, 'x')).rejects.toThrow(
      /only your draft/,
    );

    await tracker.setResolved({ threadId: seeded!.id, resolved: true });
    expect(tracker.state().threads[0]).toMatchObject({
      isResolved: true,
      resolvedBy: 'me',
      viewerCanUnresolve: true,
    });
    await expect(tracker.setResolved({ threadId: seeded!.id, resolved: true })).rejects.toThrow(
      /cannot resolve/,
    );

    await tracker.deleteComment(reply.id);
    expect(tracker.state().threads[0]!.comments).toHaveLength(1);
  });

  it('removes a thread whose only draft is deleted', async () => {
    const { tracker } = setup();
    await tracker.refresh();
    await tracker.addThread({ path: 'src/a.ts', body: 'x', anchor: null });
    const [thread] = tracker.state().threads;
    await tracker.deleteComment(thread!.comments[0]!.id);
    expect(tracker.state().threads).toEqual([]);
  });

  it('submits the pending review, or a review without inline comments', async () => {
    const { client, tracker } = setup();
    client.author = 'someone';
    await tracker.refresh();
    await expect(tracker.submit({ verdict: 'COMMENT', body: ' ' })).rejects.toThrow(
      /write a summary/,
    );
    expect(await tracker.submit({ verdict: 'APPROVE', body: '' })).toMatch(/#review-1$/);
    expect(client.submitted).toEqual([{ reviewId: null, verdict: 'APPROVE', body: '' }]);

    await tracker.addThread({ path: 'src/a.ts', body: 'x', anchor: { side: 'RIGHT', line: 2 } });
    await tracker.submit({ verdict: 'REQUEST_CHANGES', body: 'please fix' });
    expect(client.submitted[1]).toEqual({
      reviewId: 'R_1',
      verdict: 'REQUEST_CHANGES',
      body: 'please fix',
    });
    await tracker.idle();
    expect(tracker.state().pendingReview).toBeNull();
    expect(tracker.state().threads[0]!.comments[0]!.state).toBe('submitted');
  });

  it("surfaces GitHub's error and keeps the pending review on a failed submit", async () => {
    const { client, tracker } = setup();
    client.author = 'me';
    await tracker.refresh();
    await tracker.addThread({ path: 'src/a.ts', body: 'x', anchor: null });
    client.failNextWrite = new GitHubApiError('Can not approve your own pull request', false);
    await expect(tracker.submit({ verdict: 'APPROVE', body: '' })).rejects.toThrow(
      'Can not approve your own pull request',
    );
    await tracker.idle();
    expect(tracker.state().pendingReview).toEqual({ id: 'R_1', commitSha: 'head' });
    expect(client.submitted).toEqual([]);
  });

  it('drops a fetch that overlapped a write', async () => {
    const { client, tracker } = setup();
    await tracker.refresh();
    let release!: () => void;
    client.gate = new Promise((resolve) => (release = resolve));
    const stale = tracker.refresh();
    client.gate = Promise.resolve();
    await tracker.addThread({ path: 'src/a.ts', body: 'x', anchor: null });
    release();
    await stale;
    expect(tracker.state().threads).toHaveLength(1);
  });

  it('posts permalink comments at once and refuses all writes in read-only mode', async () => {
    const { client, tracker } = setup();
    await tracker.refresh();
    const url = await tracker.postWithPermalink('abc', 'src/b.ts', { start: 4, end: 6 }, 'Why?');
    expect(url).toMatch(/issuecomment-1$/);
    expect(client.prComments).toEqual(['https://github.com/o/r/blob/abc/src/b.ts#L4-L6\n\nWhy?']);

    const readOnly = setup(new FakeCommentsClient(), true).tracker;
    await readOnly.refresh();
    expect(readOnly.state().readOnly).toBe(true);
    await expect(readOnly.addThread({ path: 'src/a.ts', body: 'x', anchor: null })).rejects.toThrow(
      /--read-only-github/,
    );
  });
});
