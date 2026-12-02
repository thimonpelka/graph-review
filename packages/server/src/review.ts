import type {
  ChangeSet,
  ChangeSetReview,
  Comparison,
  FileDiff,
  RemoteViewedState,
  ReviewStateResponse,
  SetSymbolCheckedRequest,
  SetViewedRequest,
  ViewedMark,
} from '@graph-review/core';
import { FULL_VIEW, fileReviewStatus, markTarget, reviewViewKey } from '@graph-review/core';
import type { PullRequestRef, ViewedStateClient } from '@graph-review/github';
import type { ReviewStateTable } from '@graph-review/store';
import { NotFoundError } from './errors.js';
import { ViewedSync } from './viewed-sync.js';

export interface ReviewTrackerOptions {
  table: ReviewStateTable;
  /** The full scope (e.g. the whole PR); ticks in subsets are related to its diff hashes. */
  scope: Comparison;
  /** Set in PR mode with sync enabled. */
  github: {
    client: ViewedStateClient;
    pr: PullRequestRef;
    retryDelaysMs: readonly number[];
  } | null;
  onChange(): void;
  onSyncFailed(path: string, viewed: boolean, message: string): void;
}

/**
 * Review state of one scope: local ticks (SQLite) combined with GitHub's viewed state in PR
 * mode. Changes are applied locally at once; GitHub writes follow in the background and are
 * rolled back locally when they fail for good.
 */
export class ReviewTracker {
  private comparison: Comparison;
  private isFullScope = true;
  private readonly sync: ViewedSync | null;
  /** Full-scope diff hash per path; null when the scope itself is split per commit. */
  private readonly scopeHashes: ReadonlyMap<string, string> | null;

  constructor(private readonly options: ReviewTrackerOptions) {
    this.comparison = options.scope;
    const [only, ...rest] = options.scope.changeSets;
    this.scopeHashes =
      only && rest.length === 0 ? new Map(only.files.map((f) => [f.path, f.diffHash])) : null;
    const { github } = options;
    this.sync = github
      ? new ViewedSync({
          ...github,
          onChange: () => options.onChange(),
          onFetched: (remote) => this.reconcile(remote),
        })
      : null;
  }

  setComparison(comparison: Comparison, isFullScope: boolean): void {
    this.comparison = comparison;
    this.isFullScope = isFullScope;
  }

  /** Refetches GitHub's state in the background (no-op without sync). */
  refresh(): void {
    void this.sync?.refresh();
  }

  /** Settles pending GitHub traffic. */
  async idle(): Promise<void> {
    await this.sync?.idle();
  }

  state(): Omit<ReviewStateResponse, 'version'> {
    const views = this.comparison.changeSets.map((cs) => this.viewOf(cs));
    const lookup = [...new Set([FULL_VIEW, ...views])];
    const marks = new Map<string, ViewedMark>();
    for (const mark of this.options.table.marks(lookup))
      marks.set(`${mark.view}\0${mark.path}`, mark);
    const ticks = this.options.table.symbolTicks(lookup);
    const changeSets: ChangeSetReview[] = this.comparison.changeSets.map((cs, i) => {
      const view = views[i] ?? FULL_VIEW;
      const files: ChangeSetReview['files'] = {};
      for (const file of cs.files) {
        const fullDiffHash = this.scopeHashes?.get(file.path) ?? null;
        const synced = this.isSynced(view, file, fullDiffHash);
        const result = fileReviewStatus({
          view,
          diffHash: file.diffHash,
          fullDiffHash,
          viewMark: view === FULL_VIEW ? null : (marks.get(`${view}\0${file.path}`) ?? null),
          fullMark: marks.get(`${FULL_VIEW}\0${file.path}`) ?? null,
          remote: synced ? (this.sync?.remoteState(file.path) ?? null) : null,
        });
        const checked = ticks
          .filter(
            (t) =>
              t.path === file.path &&
              (t.view === view || t.view === FULL_VIEW) &&
              t.diffHash === file.diffHash,
          )
          .map((t) => t.symbolId);
        files[file.path] = {
          ...result,
          checkedSymbols: [...new Set(checked)],
          syncing: synced && !!this.sync?.isPending(file.path),
        };
      }
      return { id: cs.id, files };
    });
    const sync = this.sync;
    return {
      changeSets,
      sync: sync
        ? {
            mode: 'github',
            status: sync.status,
            error: sync.error,
            fetchedAt: sync.fetchedAt,
            pending: sync.pending,
          }
        : { mode: 'local', status: null, error: null, fetchedAt: null, pending: 0 },
    };
  }

  setViewed(request: SetViewedRequest): void {
    const changeSet = this.changeSet(request.changeSet);
    const view = this.viewOf(changeSet);
    const { table } = this.options;
    const now = new Date().toISOString();
    const puts: ViewedMark[] = [];
    const deletes: { view: string; path: string }[] = [];
    const writes: { path: string; previous: ViewedMark | null }[] = [];
    for (const path of new Set(request.paths)) {
      const file = this.file(changeSet, path);
      const fullDiffHash = this.scopeHashes?.get(path) ?? null;
      const target = markTarget(view, file.diffHash, fullDiffHash);
      const endpoints = target === FULL_VIEW ? this.options.scope : this.comparison;
      if (request.viewed) {
        puts.push({
          view: target,
          path,
          diffHash: file.diffHash,
          baseSha: endpoints.baseSha,
          headSha: endpoints.headSha,
          viewedAt: now,
        });
      } else {
        deletes.push({ view: target, path });
        if (view !== target) deletes.push({ view, path });
      }
      if (this.sync && target === FULL_VIEW) {
        const wanted = request.viewed ? 'viewed' : 'unviewed';
        if (this.sync.remoteState(path) !== wanted) {
          writes.push({ path, previous: table.mark(FULL_VIEW, path) });
        }
      }
    }
    table.putMarks(puts);
    table.deleteMarks(deletes);
    for (const { path, previous } of writes) {
      this.sync?.enqueue(path, request.viewed, (message) => {
        if (previous) table.putMarks([previous]);
        else table.deleteMarks([{ view: FULL_VIEW, path }]);
        this.options.onSyncFailed(path, request.viewed, message);
      });
    }
    this.options.onChange();
  }

  setSymbolChecked(request: SetSymbolCheckedRequest): void {
    const changeSet = this.changeSet(request.changeSet);
    const view = this.viewOf(changeSet);
    const file = this.file(changeSet, request.path);
    const target = markTarget(view, file.diffHash, this.scopeHashes?.get(file.path) ?? null);
    const tick = { path: file.path, symbolId: request.symbolId, diffHash: file.diffHash };
    this.options.table.setSymbolTick({ ...tick, view: target }, request.checked);
    if (!request.checked && view !== target) {
      this.options.table.setSymbolTick({ ...tick, view }, false);
    }
    this.options.onChange();
  }

  /**
   * GitHub is authoritative for the full PR: files viewed there get a local mark with the
   * current hash (so a later change is detected), files unviewed there lose theirs. Dismissed
   * files keep their mark; files with a write in flight keep the local wish.
   */
  private reconcile(remote: ReadonlyMap<string, RemoteViewedState>): void {
    if (!this.scopeHashes) return;
    const { table, scope } = this.options;
    const marks = new Map(table.marks([FULL_VIEW]).map((m) => [m.path, m]));
    const now = new Date().toISOString();
    const puts: ViewedMark[] = [];
    const deletes: { view: string; path: string }[] = [];
    for (const [path, diffHash] of this.scopeHashes) {
      if (this.sync?.isPending(path)) continue;
      const state = remote.get(path);
      const mark = marks.get(path);
      if (state === 'viewed' && !mark) {
        puts.push({
          view: FULL_VIEW,
          path,
          diffHash,
          baseSha: scope.baseSha,
          headSha: scope.headSha,
          viewedAt: now,
        });
      } else if (state === 'unviewed' && mark) {
        deletes.push({ view: FULL_VIEW, path });
      }
    }
    table.putMarks(puts);
    table.deleteMarks(deletes);
  }

  /** GitHub's state applies where a tick would be stored for the full PR. */
  private isSynced(view: string, file: FileDiff, fullDiffHash: string | null): boolean {
    return !!this.sync && markTarget(view, file.diffHash, fullDiffHash) === FULL_VIEW;
  }

  private viewOf(changeSet: ChangeSet): string {
    return reviewViewKey({
      isFullScope: this.isFullScope,
      commits: this.comparison.commits,
      changeSetId: changeSet.id,
      changeSetCount: this.comparison.changeSets.length,
    });
  }

  private changeSet(id: string): ChangeSet {
    const changeSet = this.comparison.changeSets.find((cs) => cs.id === id);
    if (!changeSet) throw new NotFoundError(`unknown change set ${id}`);
    return changeSet;
  }

  private file(changeSet: ChangeSet, path: string): FileDiff {
    const file = changeSet.files.find((f) => f.path === path);
    if (!file) throw new NotFoundError(`file ${path} is not part of change set ${changeSet.id}`);
    return file;
  }
}
