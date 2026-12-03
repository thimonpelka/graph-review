type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

/** localStorage prefix of the cached preferences (and other keys of the UI). */
export const STORAGE_PREFIX = 'graph-review:';

/** Where preferences are kept beyond this window: the server's state store, global per user. */
export interface PreferenceRemote {
  /** All stored preferences; rejects when the server cannot be reached. */
  load(): Promise<Record<string, unknown>>;
  set(key: string, value: unknown): Promise<void>;
  /** Preferences set by other windows. */
  subscribe(listener: (key: string, value: unknown) => void): () => void;
}

type Watcher = (value: unknown) => void;

/**
 * UI preferences kept on the server, so they survive a restart on another port (localStorage
 * belongs to the origin). localStorage caches them for a synchronous first read; a cached value
 * the server does not know yet is moved to it.
 */
export class Preferences {
  private values: Record<string, unknown> | null = null;
  private loading = false;
  private subscribed = false;
  /** Keys set (here or elsewhere) while loading; the loaded values of these may be stale. */
  private readonly written = new Set<string>();
  private readonly watchers = new Map<string, Set<Watcher>>();

  constructor(
    private readonly remote: PreferenceRemote,
    private readonly cache: StorageLike | null,
  ) {}

  /** The cached value of `key`, or `fallback` when there is none. */
  cached<T>(key: string, fallback: T): T {
    try {
      const raw = this.cache?.getItem(STORAGE_PREFIX + key) ?? null;
      return raw === null ? fallback : (JSON.parse(raw) as T);
    } catch {
      return fallback;
    }
  }

  /** Calls `listener` with the server's value of `key` once known, and with later changes. */
  watch(key: string, listener: Watcher): () => void {
    let set = this.watchers.get(key);
    if (!set) this.watchers.set(key, (set = new Set()));
    set.add(listener);
    if (this.values) this.adopt(key, [listener]);
    else this.start();
    return () => {
      set.delete(listener);
      if (set.size === 0) this.watchers.delete(key);
    };
  }

  set(key: string, value: unknown): void {
    this.writeCache(key, value);
    if (this.values) this.values[key] = value;
    else this.written.add(key);
    this.remote.set(key, value).catch(() => undefined); // Kept in the cache meanwhile.
  }

  private start(): void {
    if (!this.subscribed) {
      this.subscribed = true;
      this.remote.subscribe((key, value) => {
        if (this.values) this.values[key] = value;
        else this.written.add(key);
        this.writeCache(key, value);
        this.emit(key, value);
      });
    }
    if (this.loading) return;
    this.loading = true;
    this.remote.load().then(
      (values) => {
        for (const key of this.written) {
          const local = this.cached<unknown>(key, undefined);
          if (local !== undefined) values[key] = local;
        }
        this.written.clear();
        this.values = values;
        for (const [key, listeners] of this.watchers) this.adopt(key, [...listeners]);
      },
      () => {
        this.loading = false; // Tried again by the next watcher.
      },
    );
  }

  /** Applies the server's value of `key`, or moves the cached one to the server. */
  private adopt(key: string, listeners: readonly Watcher[]): void {
    const values = this.values;
    if (!values) return;
    if (Object.hasOwn(values, key)) {
      this.writeCache(key, values[key]);
      for (const listener of listeners) listener(values[key]);
      return;
    }
    const cached = this.cached<unknown>(key, undefined);
    if (cached !== undefined) this.set(key, cached);
  }

  private emit(key: string, value: unknown): void {
    for (const listener of this.watchers.get(key) ?? []) listener(value);
  }

  private writeCache(key: string, value: unknown): void {
    try {
      this.cache?.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
    } catch {
      // Storage full or disabled: the server keeps the value.
    }
  }
}
