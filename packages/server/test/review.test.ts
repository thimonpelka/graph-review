import type { Comparison, FileDiff, RemoteViewedState } from '@graph-review/core';
import { GitHubApiError, type ViewedStateClient } from '@graph-review/github';
import { REVIEW_SCHEMA, ReviewStateTable, Store } from '@graph-review/store';
import { afterEach, describe, expect, it } from 'vitest';
import { ReviewTracker } from '../src/review.js';

class FakeViewedClient implements ViewedStateClient {
  remote = new Map<string, RemoteViewedState>();
  writes: [string, boolean][] = [];
  fetches = 0;
  /** Errors thrown by the next writes, in order. */
  failures: Error[] = [];

  async fetchViewedState() {
    this.fetches++;
    return { pullRequestId: 'PR_1', files: new Map(this.remote) };
  }

  async setViewed(pullRequestId: string, path: string, viewed: boolean) {
    expect(pullRequestId).toBe('PR_1');
    this.writes.push([path, viewed]);
    const failure = this.failures.shift();
    if (failure) throw failure;
    this.remote.set(path, viewed ? 'viewed' : 'unviewed');
  }
}

const diff = (path: string, diffHash: string) => ({ path, diffHash }) as FileDiff;

function comparison(files: FileDiff[], commits = ['c1', 'c2']): Comparison {
  return {
    spec: { kind: 'pr', number: 1 },
    mode: 'three-dot',
    label: 'pr',
    baseSha: 'base',
    headSha: commits.at(-1) ?? 'head',
    commits,
    changeSets: [{ id: 'all', label: 'all', baseRev: 'base', headRev: 'head', files }],
    conflict: null,
  };
}

describe('ReviewTracker', () => {
  const stores: Store[] = [];
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  function setup(scope: Comparison, client: FakeViewedClient | null) {
    const store = Store.open(':memory:', [REVIEW_SCHEMA]);
    stores.push(store);
    const failures: { path: string; viewed: boolean; message: string }[] = [];
    let changes = 0;
    const table = new ReviewStateTable(store, '/repo', 'pr:1');
    const create = (current: Comparison) =>
      new ReviewTracker({
        table,
        scope: current,
        github: client
          ? {
              client,
              pr: { host: 'github.com', owner: 'o', name: 'r', number: 1 },
              retryDelaysMs: [0, 0],
            }
          : null,
        onChange: () => changes++,
        onSyncFailed: (path, viewed, message) => failures.push({ path, viewed, message }),
      });
    const tracker = create(scope);
    const status = (path: string, t = tracker) => t.state().changeSets[0]!.files[path]?.status;
    return { tracker, table, create, failures, status, changes: () => changes };
  }

  it('reads GitHub state, adopting viewed files and mapping DISMISSED', async () => {
    const client = new FakeViewedClient();
    client.remote = new Map([
      ['a.ts', 'viewed'],
      ['b.ts', 'dismissed'],
      ['c.ts', 'unviewed'],
    ]);
    const scope = comparison([diff('a.ts', 'A1'), diff('b.ts', 'B1'), diff('c.ts', 'C1')]);
    const { tracker, create, status } = setup(scope, client);
    expect(tracker.state().sync).toMatchObject({ mode: 'github', status: 'loading' });
    tracker.refresh();
    await tracker.idle();
    expect(tracker.state().sync).toMatchObject({ status: 'ok', error: null, pending: 0 });
    expect([status('a.ts'), status('b.ts'), status('c.ts')]).toEqual([
      'viewed',
      'changed-since-viewed',
      'unreviewed',
    ]);

    // A new push changes a.ts; GitHub has not dismissed it, the adopted local hash catches it.
    const pushed = create(comparison([diff('a.ts', 'A2'), diff('b.ts', 'B1'), diff('c.ts', 'C1')]));
    pushed.refresh();
    await pushed.idle();
    expect(status('a.ts', pushed)).toBe('changed-since-viewed');
  });

  it('applies ticks at once and writes them to GitHub in the background', async () => {
    const client = new FakeViewedClient();
    client.remote = new Map([['b.ts', 'dismissed']]);
    const { tracker, status } = setup(comparison([diff('a.ts', 'A1'), diff('b.ts', 'B1')]), client);
    tracker.refresh();
    await tracker.idle();

    tracker.setViewed({ changeSet: 'all', paths: ['a.ts', 'b.ts'], viewed: true });
    expect(status('a.ts')).toBe('viewed');
    expect(tracker.state().changeSets[0]!.files['a.ts']!.syncing).toBe(true);
    await tracker.idle();
    expect(client.writes).toEqual([
      ['a.ts', true],
      ['b.ts', true],
    ]);
    expect(tracker.state().changeSets[0]!.files['a.ts']!.syncing).toBe(false);
    expect(status('b.ts')).toBe('viewed');

    // Already viewed on GitHub: no redundant write.
    tracker.setViewed({ changeSet: 'all', paths: ['a.ts'], viewed: true });
    await tracker.idle();
    expect(client.writes).toHaveLength(2);
  });

  it('rolls back and reports a write that fails for good, retrying transient errors', async () => {
    const client = new FakeViewedClient();
    const { tracker, failures, status } = setup(comparison([diff('a.ts', 'A1')]), client);
    tracker.refresh();
    await tracker.idle();

    client.failures = [new GitHubApiError('502', true), new GitHubApiError('503', true)];
    tracker.setViewed({ changeSet: 'all', paths: ['a.ts'], viewed: true });
    await tracker.idle();
    expect(client.writes).toHaveLength(3);
    expect(status('a.ts')).toBe('viewed');
    expect(failures).toEqual([]);

    client.failures = [new GitHubApiError('Resource not accessible', false)];
    tracker.setViewed({ changeSet: 'all', paths: ['a.ts'], viewed: false });
    expect(status('a.ts')).toBe('unreviewed');
    await tracker.idle();
    expect(client.writes).toHaveLength(4);
    expect(status('a.ts')).toBe('viewed');
    expect(failures).toEqual([{ path: 'a.ts', viewed: false, message: 'Resource not accessible' }]);
  });

  it('coalesces repeated toggles of a file into its latest state', async () => {
    const client = new FakeViewedClient();
    const { tracker, status } = setup(comparison([diff('a.ts', 'A1')]), client);
    tracker.refresh();
    await tracker.idle();
    tracker.setViewed({ changeSet: 'all', paths: ['a.ts'], viewed: true });
    tracker.setViewed({ changeSet: 'all', paths: ['a.ts'], viewed: false });
    tracker.setViewed({ changeSet: 'all', paths: ['a.ts'], viewed: true });
    await tracker.idle();
    // The first write was already in flight; the other two collapse into one.
    expect(client.writes).toEqual([
      ['a.ts', true],
      ['a.ts', true],
    ]);
    expect(status('a.ts')).toBe('viewed');
  });

  it('follows GitHub when a file was unviewed there', async () => {
    const client = new FakeViewedClient();
    const { tracker, status } = setup(comparison([diff('a.ts', 'A1')]), client);
    tracker.refresh();
    await tracker.idle();
    tracker.setViewed({ changeSet: 'all', paths: ['a.ts'], viewed: true });
    await tracker.idle();
    client.remote.set('a.ts', 'unviewed');
    tracker.refresh();
    await tracker.idle();
    expect(status('a.ts')).toBe('unreviewed');
  });

  it('falls back to local ticks while GitHub cannot be reached', async () => {
    const client = new FakeViewedClient();
    client.fetchViewedState = async () => {
      throw new GitHubApiError('offline', true);
    };
    const { tracker, table, failures, status } = setup(comparison([diff('a.ts', 'A1')]), client);
    table.putMarks([
      { view: '', path: 'a.ts', diffHash: 'A1', baseSha: 'b', headSha: 'h', viewedAt: 'then' },
    ]);
    tracker.refresh();
    await tracker.idle();
    expect(tracker.state().sync).toMatchObject({ status: 'error', error: 'offline' });
    expect(status('a.ts')).toBe('viewed');

    // A write needs the PR id; the fetch is retried, then the tick is rolled back.
    tracker.setViewed({ changeSet: 'all', paths: ['a.ts'], viewed: false });
    expect(status('a.ts')).toBe('unreviewed');
    await tracker.idle();
    expect(status('a.ts')).toBe('viewed');
    expect(failures).toEqual([{ path: 'a.ts', viewed: false, message: 'offline' }]);
  });

  it('stores subset ticks for the full PR only when the file diff is the full diff', async () => {
    const client = new FakeViewedClient();
    const scope = comparison([diff('same.ts', 'S'), diff('part.ts', 'P-full')]);
    const { tracker, status } = setup(scope, client);
    tracker.refresh();
    await tracker.idle();
    tracker.setComparison(
      comparison([diff('same.ts', 'S'), diff('part.ts', 'P-c1')], ['c1']),
      false,
    );
    tracker.setViewed({ changeSet: 'all', paths: ['same.ts', 'part.ts'], viewed: true });
    await tracker.idle();
    expect(client.writes).toEqual([['same.ts', true]]);
    expect([status('same.ts'), status('part.ts')]).toEqual(['viewed', 'viewed']);

    tracker.setComparison(scope, true);
    expect([status('same.ts'), status('part.ts')]).toEqual(['viewed', 'unreviewed']);
  });

  it('keeps symbol ticks until the diff changes', () => {
    const { tracker, create } = setup(comparison([diff('a.ts', 'A1')]), null);
    tracker.setSymbolChecked({ changeSet: 'all', path: 'a.ts', symbolId: 'a.ts#f', checked: true });
    expect(tracker.state().changeSets[0]!.files['a.ts']!.checkedSymbols).toEqual(['a.ts#f']);
    expect(tracker.state().sync.mode).toBe('local');
    const changed = create(comparison([diff('a.ts', 'A2')]));
    expect(changed.state().changeSets[0]!.files['a.ts']!.checkedSymbols).toEqual([]);
  });
});
