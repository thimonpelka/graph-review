import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '@graph-review/store';
import { afterEach, describe, expect, it } from 'vitest';

describe('Store', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('round-trips namespaced JSON cache entries', () => {
    const store = Store.open(':memory:');
    const a = store.cache('a');
    a.setMany([
      ['k1', { n: 1, list: ['x'] }],
      ['k2', null],
    ]);
    store.cache('b').set('k1', 'other');
    expect(a.get('k1')).toEqual({ n: 1, list: ['x'] });
    expect(a.getMany(['k1', 'k2', 'missing'])).toEqual(
      new Map<string, unknown>([
        ['k1', { n: 1, list: ['x'] }],
        ['k2', null],
      ]),
    );
    expect(store.cache('b').get('k1')).toBe('other');
    a.delete('k1');
    expect(a.get('k1')).toBeUndefined();
    store.close();
  });

  it('handles more keys than one SQL statement can bind', () => {
    const store = Store.open(':memory:');
    const cache = store.cache('bulk');
    const entries = Array.from({ length: 1200 }, (_, i) => [`key${i}`, i] as const);
    cache.setMany(entries);
    expect(cache.getMany(entries.map(([key]) => key)).size).toBe(1200);
    store.close();
  });

  it('applies module migrations once and persists across opens', () => {
    const dir = mkdtempSync(join(tmpdir(), 'graph-review-store-'));
    dirs.push(dir);
    const path = join(dir, 'nested', 'state.sqlite');
    let runs = 0;
    const module = {
      name: 'notes',
      migrations: [
        {
          version: 1,
          up: (db: Store['db']) => {
            runs++;
            db.exec('CREATE TABLE notes (text TEXT)');
          },
        },
      ],
    };
    const first = Store.open(path, [module]);
    first.db.prepare('INSERT INTO notes VALUES (?)').run('hello');
    first.cache('c').set('k', 1);
    first.close();
    const second = Store.open(path, [module]);
    expect(runs).toBe(1);
    expect(second.db.prepare('SELECT text FROM notes').get()).toEqual({ text: 'hello' });
    expect(second.cache('c').get('k')).toBe(1);
    expect(second.pruneCache(-1000)).toBe(1);
    second.close();
  });

  it('rolls back failed transactions', () => {
    const store = Store.open(':memory:');
    expect(() =>
      store.transaction(() => {
        store.cache('t').set('k', 1);
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(store.cache('t').get('k')).toBeUndefined();
    store.close();
  });
});
