import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DraftStore, draftKey, type Draft, type DraftRemote } from '../src/lib/drafts.js';
import { Preferences, type PreferenceRemote } from '../src/lib/preferences.js';

class MemoryStorage {
  readonly data = new Map<string, string>();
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

/** The server's draft table of one review plus its change events, like the real API. */
class FakeDraftServer {
  readonly drafts = new Map<string, Draft>();
  readonly writes: string[] = [];
  private readonly listeners = new Set<(origin: string, key: string, d: Draft | null) => void>();

  window(origin: string): DraftRemote {
    return {
      load: async () => [...this.drafts.values()],
      put: async (draft) => {
        this.writes.push(`put ${draft.key}`);
        const stored = this.drafts.get(draft.key);
        if (stored && stored.updatedAt > draft.updatedAt) return;
        this.drafts.set(draft.key, draft);
        this.emit(origin, draft.key, draft);
      },
      delete: async (key) => {
        this.writes.push(`delete ${key}`);
        if (this.drafts.delete(key)) this.emit(origin, key, null);
      },
      subscribe: (listener) => {
        const wrapped = (from: string, key: string, d: Draft | null) => {
          if (from !== origin) listener(key, d);
        };
        this.listeners.add(wrapped);
        return () => this.listeners.delete(wrapped);
      },
    };
  }

  private emit(origin: string, key: string, draft: Draft | null) {
    for (const listener of this.listeners) listener(origin, key, draft);
  }
}

const bodies = (store: DraftStore) =>
  Object.fromEntries([...store.snapshot().values()].map((d) => [d.key, d.body]));

describe('draft store kept on the server', () => {
  beforeEach(() => vi.useFakeTimers({ now: 1000 }));
  afterEach(() => vi.useRealTimers());

  it('merges drafts of two windows of the same review without overwriting', async () => {
    const server = new FakeDraftServer();
    // Main window and pop-out share the origin, hence the localStorage cache.
    const storage = new MemoryStorage();
    const main = new DraftStore(storage, 'k', server.window('main'));
    const popOut = new DraftStore(storage, 'k', server.window('pop-out'));
    const stops = [main.start(), popOut.start()];
    await vi.runAllTimersAsync();

    const a = main.open({ kind: 'reply', path: 'a.ts', threadId: 'T1' });
    main.setBody(a, 'from main');
    vi.advanceTimersByTime(1);
    const b = popOut.open({ kind: 'thread', path: 'b.ts', anchor: null });
    popOut.setBody(b, 'from pop-out');
    await vi.runAllTimersAsync();

    expect(bodies(main)).toEqual({ [a]: 'from main', [b]: 'from pop-out' });
    expect(bodies(popOut)).toEqual({ [a]: 'from main', [b]: 'from pop-out' });
    expect([...server.drafts.keys()].sort()).toEqual([a, b].sort());

    // Typing is written once it pauses, one draft per write.
    server.writes.length = 0;
    main.setBody(a, 'from main, more');
    main.setBody(a, 'from main, more text');
    await vi.runAllTimersAsync();
    expect(server.writes).toEqual([`put ${a}`]);
    expect(bodies(popOut)[a]).toBe('from main, more text');

    // A window opened later (or after a restart) loads both from the server.
    const fresh = new DraftStore(new MemoryStorage(), 'k', server.window('fresh'));
    fresh.start();
    await vi.runAllTimersAsync();
    expect(bodies(fresh)).toEqual({ [a]: 'from main, more text', [b]: 'from pop-out' });

    // Sending a comment discards its draft everywhere.
    popOut.discard(a);
    await vi.runAllTimersAsync();
    expect(Object.keys(bodies(main))).toEqual([b]);
    expect([...server.drafts.keys()]).toEqual([b]);
    for (const stop of stops) stop();
  });

  it('keeps text typed while another window writes the same draft', async () => {
    const server = new FakeDraftServer();
    const one = new DraftStore(null, 'k', server.window('one'));
    const two = new DraftStore(null, 'k', server.window('two'));
    one.start();
    two.start();
    const key = one.open({ kind: 'summary' });
    one.setBody(key, 'old');
    await vi.runAllTimersAsync();
    expect(bodies(two)[key]).toBe('old');

    vi.advanceTimersByTime(10);
    two.setBody(key, 'newer, still typing');
    // The other window's late write arrives while this one has an unsent change.
    const late = { ...one.snapshot().get(key)!, body: 'late', updatedAt: Date.now() - 1 };
    await server.window('one').put(late);
    expect(server.drafts.get(key)?.body).toBe('late');
    expect(bodies(two)[key]).toBe('newer, still typing');
    await vi.runAllTimersAsync();
    expect(server.drafts.get(key)?.body).toBe('newer, still typing');
    expect(bodies(one)[key]).toBe('newer, still typing');
  });

  it('moves drafts from localStorage to the server once', async () => {
    const storage = new MemoryStorage();
    const target = { kind: 'reply', path: 'a.ts', threadId: 'T1' } as const;
    const cached: Draft = { key: draftKey(target), target, body: 'typed before', updatedAt: 1 };
    storage.setItem('k', JSON.stringify([cached]));
    const server = new FakeDraftServer();

    const first = new DraftStore(storage, 'k', server.window('w'));
    expect(bodies(first)).toEqual({ [cached.key]: 'typed before' }); // From the cache at once.
    first.start();
    await vi.runAllTimersAsync();
    expect(server.drafts.get(cached.key)?.body).toBe('typed before');

    // Sent from elsewhere: a stale cache does not bring the draft back.
    server.drafts.clear();
    const second = new DraftStore(storage, 'k', server.window('w2'));
    second.start();
    await vi.runAllTimersAsync();
    expect(bodies(second)).toEqual({});
    expect(server.drafts.size).toBe(0);
  });

  it('writes pending changes on flush and retries failed writes', async () => {
    const server = new FakeDraftServer();
    const remote = server.window('w');
    let fail = true;
    const put = remote.put;
    remote.put = (draft) => (fail ? Promise.reject(new Error('offline')) : put(draft));
    const store = new DraftStore(null, 'k', remote, { writeDelayMs: 10_000, retryDelayMs: 50 });
    const stop = store.start();
    const key = store.open({ kind: 'summary' });
    store.setBody(key, 'text');
    stop(); // Flushes at once instead of waiting for the write delay.
    await vi.advanceTimersByTimeAsync(0);
    expect(server.drafts.size).toBe(0);
    fail = false;
    await vi.advanceTimersByTimeAsync(50);
    expect(server.drafts.get(key)?.body).toBe('text');
  });
});

describe('preferences kept on the server', () => {
  const remote = (values: Record<string, unknown>) => {
    const listeners = new Set<(key: string, value: unknown) => void>();
    const sets: [string, unknown][] = [];
    const api: PreferenceRemote = {
      load: () => Promise.resolve({ ...values }),
      set: (key, value) => {
        sets.push([key, value]);
        values[key] = value;
        return Promise.resolve();
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const push = (key: string, value: unknown) => {
      for (const listener of listeners) listener(key, value);
    };
    return { api, sets, push };
  };

  it('reads the cache first, then the server, and follows other windows', async () => {
    const storage = new MemoryStorage();
    storage.setItem('graph-review:theme', '"light"');
    const server = remote({ theme: 'dark' });
    const preferences = new Preferences(server.api, storage);
    expect(preferences.cached('theme', 'x')).toBe('light');
    expect(preferences.cached('diffMode', 'split')).toBe('split');

    const seen: unknown[] = [];
    preferences.watch('theme', (value) => seen.push(value));
    await Promise.resolve();
    await Promise.resolve();
    expect(seen).toEqual(['dark']);
    expect(storage.getItem('graph-review:theme')).toBe('"dark"');

    server.push('theme', 'light');
    expect(seen).toEqual(['dark', 'light']);
    preferences.set('theme', 'dark');
    expect(server.sets).toEqual([['theme', 'dark']]);
    expect(storage.getItem('graph-review:theme')).toBe('"dark"');
  });

  it('moves cached values the server does not know to it', async () => {
    const storage = new MemoryStorage();
    storage.setItem('graph-review:diffWrap', 'true');
    const server = remote({});
    const preferences = new Preferences(server.api, storage);
    const seen: unknown[] = [];
    preferences.watch('diffWrap', (value) => seen.push(value));
    await Promise.resolve();
    await Promise.resolve();
    expect(server.sets).toEqual([['diffWrap', true]]);
    expect(seen).toEqual([]);
  });

  it('keeps a value set while the server was still loading', async () => {
    const storage = new MemoryStorage();
    const server = remote({ theme: 'dark' });
    const preferences = new Preferences(server.api, storage);
    const seen: unknown[] = [];
    preferences.watch('theme', (value) => seen.push(value));
    preferences.set('theme', 'light');
    await Promise.resolve();
    await Promise.resolve();
    expect(seen).toEqual(['light']);
  });
});
