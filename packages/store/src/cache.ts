import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type { SchemaModule, Store } from './store.js';

export const CACHE_SCHEMA: SchemaModule = {
  name: 'cache',
  migrations: [
    {
      version: 1,
      up(db) {
        db.exec(`CREATE TABLE cache (
          namespace TEXT NOT NULL,
          key TEXT NOT NULL,
          value BLOB NOT NULL,
          accessed_at INTEGER NOT NULL,
          PRIMARY KEY (namespace, key)
        ) WITHOUT ROWID`);
        db.exec('CREATE INDEX cache_accessed ON cache (accessed_at)');
      },
    },
  ],
};

/** SQLite's default limit on bound parameters is 32766; stay well below it. */
const BATCH = 500;
/** Access times are refreshed at most this often, to keep reads mostly read-only. */
const TOUCH_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Namespaced key/value cache holding JSON values, stored compressed. */
export class CacheTable {
  constructor(
    private readonly store: Store,
    readonly namespace: string,
  ) {}

  get<T>(key: string): T | undefined {
    return this.getMany<T>([key]).get(key);
  }

  getMany<T>(keys: readonly string[]): Map<string, T> {
    const result = new Map<string, T>();
    const now = Date.now();
    for (let i = 0; i < keys.length; i += BATCH) {
      const batch = keys.slice(i, i + BATCH);
      const placeholders = batch.map(() => '?').join(',');
      const rows = this.store.db
        .prepare(`SELECT key, value FROM cache WHERE namespace = ? AND key IN (${placeholders})`)
        .all(this.namespace, ...batch) as { key: string; value: Uint8Array }[];
      for (const row of rows) {
        result.set(row.key, JSON.parse(inflateRawSync(row.value).toString('utf8')) as T);
      }
      this.store.db
        .prepare(
          `UPDATE cache SET accessed_at = ? WHERE namespace = ? AND accessed_at < ? AND key IN (${placeholders})`,
        )
        .run(now, this.namespace, now - TOUCH_INTERVAL_MS, ...batch);
    }
    return result;
  }

  set(key: string, value: unknown): void {
    this.setMany([[key, value]]);
  }

  setMany(entries: Iterable<readonly [string, unknown]>): void {
    const statement = this.store.db.prepare(
      'INSERT INTO cache (namespace, key, value, accessed_at) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, accessed_at = excluded.accessed_at',
    );
    const now = Date.now();
    this.store.transaction(() => {
      for (const [key, value] of entries) {
        const data = deflateRawSync(Buffer.from(JSON.stringify(value), 'utf8'), { level: 1 });
        statement.run(this.namespace, key, data, now);
      }
    });
  }

  delete(key: string): void {
    this.store.db
      .prepare('DELETE FROM cache WHERE namespace = ? AND key = ?')
      .run(this.namespace, key);
  }
}
