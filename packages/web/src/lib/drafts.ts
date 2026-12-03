import type { CommentDraft, DraftTarget } from '@graph-review/core/protocol';

export type { DraftTarget };
export type Draft = CommentDraft;

export function draftKey(target: DraftTarget): string {
  switch (target.kind) {
    case 'thread': {
      const a = target.anchor;
      const where = a
        ? `${a.startSide ?? a.side}${a.startLine ?? a.line}-${a.side}${a.line}`
        : 'file';
      return `thread:${target.path}:${where}`;
    }
    case 'reply':
      return `reply:${target.threadId}`;
    case 'edit':
      return `edit:${target.commentId}`;
    case 'permalink': {
      const { changeSet, path, side, lines } = target.reference;
      return `permalink:${changeSet}:${side}:${path}:${lines ? `${lines.start}-${lines.end}` : 'file'}`;
    }
    case 'summary':
      return 'summary';
  }
}

/** The path a draft belongs to; null for the review summary. */
export function draftPath(target: DraftTarget): string | null {
  if (target.kind === 'summary') return null;
  return target.kind === 'permalink' ? target.reference.path : target.path;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Where drafts are kept beyond this window: the server's state store, per review scope. */
export interface DraftRemote {
  /** The drafts of the review; rejects when the server cannot be reached. */
  load(): Promise<Draft[]>;
  put(draft: Draft): Promise<void>;
  delete(key: string): Promise<void>;
  /** Changes made by other windows (a written draft, or null when removed). */
  subscribe(listener: (key: string, draft: Draft | null) => void): () => void;
}

export interface DraftStoreOptions {
  /** Wait after the last keystroke before a draft is written (default 400 ms). */
  writeDelayMs?: number;
  /** Wait before a failed write is tried again (default 5 s). */
  retryDelayMs?: number;
}

const isKept = (d: Draft) => d.body.trim() !== '';
const isValid = (d: Draft) => typeof d.body === 'string' && d.key === draftKey(d.target);

/**
 * Comments being typed, so a reload, crash or restart keeps the text. Drafts are kept on the
 * server per review (see {@link DraftRemote}); each draft is written on its own, a moment after
 * typing stops, so windows of the same review never overwrite each other's drafts. localStorage
 * caches them for a synchronous first render; drafts found there before the server held any are
 * moved to it once. Drafts are local until sent; empty ones are not kept. Works as an external
 * store for React.
 */
export class DraftStore {
  private drafts: ReadonlyMap<string, Draft>;
  private readonly listeners = new Set<() => void>();
  /** The draft whose editor should take focus when it mounts. */
  private focusRequest: string | null = null;
  /** Keys changed here and not yet written to the remote, with their write timers. */
  private readonly pending = new Map<string, ReturnType<typeof setTimeout> | null>();
  /** Bumped on each local change of a key, to tell whether a finished write is still current. */
  private readonly revisions = new Map<string, number>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private stopRemote: (() => void) | null = null;
  private readonly writeDelayMs: number;
  private readonly retryDelayMs: number;

  constructor(
    private readonly storage: StorageLike | null,
    private readonly storageKey: string,
    private readonly remote: DraftRemote | null = null,
    options: DraftStoreOptions = {},
  ) {
    this.writeDelayMs = options.writeDelayMs ?? 400;
    this.retryDelayMs = options.retryDelayMs ?? 5000;
    this.drafts = new Map(this.load().map((d) => [d.key, d]));
  }

  snapshot(): ReadonlyMap<string, Draft> {
    return this.drafts;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Loads the review's drafts from the remote and follows other windows' changes; returns a
   * function that writes pending changes at once and stops following.
   */
  start(): () => void {
    const remote = this.remote;
    if (!remote) return () => undefined;
    this.stopRemote?.();
    let active = true;
    const unsubscribe = remote.subscribe((key, draft) => this.applyRemote(key, draft));
    this.stopRemote = () => {
      active = false;
      unsubscribe();
    };
    remote.load().then(
      (drafts) => {
        if (active) this.merge(drafts);
      },
      () => undefined, // Server unreachable: keep the cached drafts and write them later.
    );
    return () => {
      this.flush();
      this.stopRemote?.();
      this.stopRemote = null;
    };
  }

  /** Writes pending changes now (the window is closing). */
  flush(): void {
    for (const key of [...this.pending.keys()]) this.write(key);
  }

  /** Opens (or re-opens) the editor for `target`, keeping text typed earlier. */
  open(target: DraftTarget, initialBody = ''): string {
    const key = draftKey(target);
    this.focusRequest = key;
    if (!this.drafts.has(key)) {
      this.put({ key, target, body: initialBody, updatedAt: Date.now() }, initialBody !== '');
    } else {
      this.notify();
    }
    return key;
  }

  /** True once for the editor of the draft opened last, which should take focus. */
  takeFocus(key: string): boolean {
    if (this.focusRequest !== key) return false;
    this.focusRequest = null;
    return true;
  }

  setBody(key: string, body: string): void {
    const draft = this.drafts.get(key);
    if (draft && draft.body !== body) this.put({ ...draft, body, updatedAt: Date.now() }, true);
  }

  discard(key: string): void {
    const draft = this.drafts.get(key);
    if (!draft) return;
    const next = new Map(this.drafts);
    next.delete(key);
    this.commit(next);
    if (isKept(draft) || this.pending.has(key)) this.schedule(key);
  }

  private put(draft: Draft, write: boolean): void {
    this.commit(new Map(this.drafts).set(draft.key, draft));
    if (write) this.schedule(draft.key);
  }

  private commit(next: ReadonlyMap<string, Draft>): void {
    this.drafts = next;
    this.save();
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  /** Server drafts replace cached ones, except changes not yet written from here. */
  private merge(remote: readonly Draft[]): void {
    const next = new Map(remote.filter((d) => isValid(d) && isKept(d)).map((d) => [d.key, d]));
    const migrate = this.storage !== null && this.storage.getItem(this.migratedKey()) === null;
    for (const local of this.drafts.values()) {
      const stored = next.get(local.key);
      if (this.pending.has(local.key)) {
        next.set(local.key, local);
      } else if (migrate && isKept(local) && (!stored || stored.updatedAt < local.updatedAt)) {
        // Drafts typed before they were kept on the server: move them there once.
        next.set(local.key, local);
        this.schedule(local.key);
      } else if (!isKept(local) && !stored) {
        next.set(local.key, local); // An open, still empty editor.
      }
    }
    for (const key of this.pending.keys()) {
      if (!this.drafts.has(key)) next.delete(key); // Discarded here, deletion still pending.
    }
    try {
      this.storage?.setItem(this.migratedKey(), '1');
    } catch {
      // Storage disabled: a later load tries the migration again, which is harmless.
    }
    this.commit(next);
  }

  private applyRemote(key: string, draft: Draft | null): void {
    // A change made here is newer and will be written; the server keeps the later write.
    if (this.pending.has(key)) return;
    const local = this.drafts.get(key);
    if (draft === null) {
      if (!local) return;
      const next = new Map(this.drafts);
      next.delete(key);
      this.commit(next);
    } else if (isValid(draft) && (!local || local.updatedAt < draft.updatedAt)) {
      this.commit(new Map(this.drafts).set(key, draft));
    }
  }

  private schedule(key: string): void {
    this.revisions.set(key, (this.revisions.get(key) ?? 0) + 1);
    if (!this.remote) return;
    const timer = this.pending.get(key);
    if (timer) clearTimeout(timer);
    this.pending.set(
      key,
      setTimeout(() => this.write(key), this.writeDelayMs),
    );
  }

  private write(key: string): void {
    const remote = this.remote;
    if (!remote) return;
    const timer = this.pending.get(key);
    if (timer) clearTimeout(timer);
    this.pending.set(key, null);
    const revision = this.revisions.get(key);
    const draft = this.drafts.get(key);
    // Writes of one key go out in order, so a deletion cannot overtake the write before it.
    const previous = this.inFlight.get(key) ?? Promise.resolve();
    const request = previous.then(() =>
      draft && isKept(draft) ? remote.put(draft) : remote.delete(key),
    );
    const settled = request.catch(() => undefined);
    this.inFlight.set(key, settled);
    void settled.then(() => {
      if (this.inFlight.get(key) === settled) this.inFlight.delete(key);
    });
    request.then(
      () => {
        if (this.revisions.get(key) === revision && this.pending.get(key) === null) {
          this.pending.delete(key);
        }
      },
      () => {
        if (this.pending.get(key) === null) {
          this.pending.set(
            key,
            setTimeout(() => this.write(key), this.retryDelayMs),
          );
        }
      },
    );
  }

  private migratedKey(): string {
    return `${this.storageKey}:on-server`;
  }

  private load(): Draft[] {
    try {
      const raw = this.storage?.getItem(this.storageKey);
      const drafts = raw ? (JSON.parse(raw) as Draft[]) : [];
      return drafts.filter((d) => isKept(d) && isValid(d));
    } catch {
      return [];
    }
  }

  private save(): void {
    const kept = [...this.drafts.values()].filter(isKept);
    try {
      if (kept.length === 0) this.storage?.removeItem(this.storageKey);
      else this.storage?.setItem(this.storageKey, JSON.stringify(kept));
    } catch {
      // Storage full or disabled: drafts live in memory and on the server only.
    }
  }
}
