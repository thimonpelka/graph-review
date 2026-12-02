import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CacheTable, CACHE_SCHEMA } from './cache.js';

/** One schema step of a module; applied once, in version order, inside a transaction. */
export interface Migration {
  version: number;
  up(db: DatabaseSync): void;
}

/** A feature's tables, versioned independently of other modules in the same database. */
export interface SchemaModule {
  name: string;
  migrations: readonly Migration[];
}

/** `~/.review-tool`, or `$REVIEW_TOOL_HOME` when set (tests, portable installs). */
export function reviewToolHome(): string {
  return process.env.REVIEW_TOOL_HOME ?? join(homedir(), '.review-tool');
}

/**
 * SQLite database shared by features (analysis cache now, review state later). Each feature
 * registers a {@link SchemaModule}; the general-purpose `cache` module is always present.
 */
export class Store {
  private constructor(readonly db: DatabaseSync) {}

  /** Opens (creating directories as needed) and migrates; `:memory:` gives a throwaway store. */
  static open(path: string, modules: readonly SchemaModule[] = []): Store {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path, { timeout: 5000 });
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
    db.exec(
      'CREATE TABLE IF NOT EXISTS schema_versions (module TEXT PRIMARY KEY, version INTEGER NOT NULL)',
    );
    const store = new Store(db);
    for (const module of [CACHE_SCHEMA, ...modules]) store.migrate(module);
    return store;
  }

  /** Runs `fn` atomically; nested calls join the outer transaction. */
  transaction<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Key/value cache scoped to a namespace (e.g. one per analyzer). */
  cache(namespace: string): CacheTable {
    return new CacheTable(this, namespace);
  }

  /** Removes cache entries of every namespace not read or written for `maxAgeMs`. */
  pruneCache(maxAgeMs: number): number {
    const result = this.db
      .prepare('DELETE FROM cache WHERE accessed_at < ?')
      .run(Date.now() - maxAgeMs);
    return Number(result.changes);
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  private migrate(module: SchemaModule): void {
    const row = this.db
      .prepare('SELECT version FROM schema_versions WHERE module = ?')
      .get(module.name) as { version: number } | undefined;
    const current = row?.version ?? 0;
    const pending = [...module.migrations]
      .filter((m) => m.version > current)
      .sort((a, b) => a.version - b.version);
    for (const migration of pending) {
      this.transaction(() => {
        migration.up(this.db);
        this.db
          .prepare(
            'INSERT INTO schema_versions (module, version) VALUES (?, ?) ' +
              'ON CONFLICT(module) DO UPDATE SET version = excluded.version',
          )
          .run(module.name, migration.version);
      });
    }
  }
}
