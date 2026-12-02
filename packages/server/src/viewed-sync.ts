import type { RemoteViewedState, ReviewSyncStatus } from '@graph-review/core';
import { GitHubApiError, type PullRequestRef, type ViewedStateClient } from '@graph-review/github';

export interface ViewedSyncOptions {
  client: ViewedStateClient;
  pr: PullRequestRef;
  /** Waits before each retry of a transient write failure; its length is the retry count. */
  retryDelaysMs: readonly number[];
  /** Sync status, pending writes or remote state changed. */
  onChange(): void;
  /** A fetch succeeded; `remote` is GitHub's current state. */
  onFetched(remote: ReadonlyMap<string, RemoteViewedState>): void;
}

interface Write {
  viewed: boolean;
  /** Restores the state from before the first unsent write of this path. */
  onFailure(message: string): void;
}

/**
 * Mirrors GitHub's "Viewed" checkboxes of one PR: fetches them, and sends writes through a
 * per-file coalescing queue (only the latest wish per file is sent) with retries for transient
 * failures. Callers apply changes locally first; a write that fails for good calls its
 * `onFailure` so the caller can roll back. Nothing here blocks a request on the network.
 */
export class ViewedSync {
  status: ReviewSyncStatus = 'loading';
  error: string | null = null;
  fetchedAt: string | null = null;
  private remote = new Map<string, RemoteViewedState>();
  private pullRequestId: string | null = null;
  private readonly queue = new Map<string, Write>();
  private inFlight: string | null = null;
  private fetching: Promise<void> | null = null;
  private draining: Promise<void> | null = null;

  constructor(private readonly options: ViewedSyncOptions) {}

  /** Refetches GitHub's state; concurrent calls share one request. Never rejects. */
  refresh(): Promise<void> {
    this.fetching ??= this.fetch().finally(() => {
      this.fetching = null;
    });
    return this.fetching;
  }

  /** GitHub's state of a file, or null when unknown or overridden by a pending local write. */
  remoteState(path: string): RemoteViewedState | null {
    if (this.fetchedAt === null || this.isPending(path)) return null;
    return this.remote.get(path) ?? null;
  }

  isPending(path: string): boolean {
    return this.queue.has(path) || this.inFlight === path;
  }

  get pending(): number {
    return this.queue.size + (this.inFlight ? 1 : 0);
  }

  enqueue(path: string, viewed: boolean, onFailure: (message: string) => void): void {
    const unsent = this.queue.get(path);
    this.queue.set(path, { viewed, onFailure: unsent?.onFailure ?? onFailure });
    this.options.onChange();
    this.draining ??= this.drain().finally(() => {
      this.draining = null;
    });
  }

  /** Resolves once queued writes are settled (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.draining || this.fetching) await (this.draining ?? this.fetching);
  }

  private async fetch(): Promise<void> {
    this.status = 'loading';
    this.options.onChange();
    try {
      const result = await this.options.client.fetchViewedState(this.options.pr);
      this.pullRequestId = result.pullRequestId;
      this.remote = result.files;
      this.status = 'ok';
      this.error = null;
      this.fetchedAt = new Date().toISOString();
      this.options.onFetched(this.remote);
    } catch (error) {
      this.status = 'error';
      this.error = (error as Error).message;
    }
    this.options.onChange();
  }

  private async drain(): Promise<void> {
    for (let next = this.next(); next; next = this.next()) {
      const [path, write] = next;
      this.queue.delete(path);
      this.inFlight = path;
      try {
        await this.send(path, write.viewed);
        this.remote.set(path, write.viewed ? 'viewed' : 'unviewed');
      } catch (error) {
        // A newer wish for the same file was based on the failed one; drop it as well.
        this.queue.delete(path);
        write.onFailure((error as Error).message);
      } finally {
        this.inFlight = null;
      }
      this.options.onChange();
    }
  }

  private next(): [string, Write] | undefined {
    return this.queue.entries().next().value;
  }

  private async send(path: string, viewed: boolean): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        if (!this.pullRequestId) await this.refresh();
        if (!this.pullRequestId) {
          throw new GitHubApiError(this.error ?? 'pull request not found on GitHub', true);
        }
        await this.options.client.setViewed(this.pullRequestId, path, viewed);
        return;
      } catch (error) {
        const delay = this.options.retryDelaysMs[attempt];
        if (delay === undefined || !isTransient(error)) throw error;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
}

function isTransient(error: unknown): boolean {
  return error instanceof GitHubApiError && error.transient;
}
