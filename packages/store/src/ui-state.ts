import type { CommentDraft } from '@graph-review/core';
import type { SchemaModule, Store } from './store.js';

/** State of the web UI that must outlive a server run (its origin changes with the port). */
export const UI_STATE_SCHEMA: SchemaModule = {
  name: 'ui-state',
  migrations: [
    {
      version: 1,
      up(db) {
        // Comments being typed, per review (repository + scope); the target is JSON.
        db.exec(`CREATE TABLE comment_drafts (
          repo TEXT NOT NULL,
          scope TEXT NOT NULL,
          key TEXT NOT NULL,
          target TEXT NOT NULL,
          body TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (repo, scope, key)
        ) WITHOUT ROWID`);
        // UI preferences, global per user; the value is JSON.
        db.exec(`CREATE TABLE ui_preferences (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        ) WITHOUT ROWID`);
      },
    },
  ],
};

interface DraftRow {
  key: string;
  target: string;
  body: string;
  updated_at: number;
}

/** Comment drafts of one review (repository + scope); needs {@link UI_STATE_SCHEMA}. */
export class DraftTable {
  constructor(
    private readonly store: Store,
    readonly repo: string,
    readonly scope: string,
  ) {}

  list(): CommentDraft[] {
    const rows = this.store.db
      .prepare(
        'SELECT key, target, body, updated_at FROM comment_drafts ' +
          'WHERE repo = ? AND scope = ? ORDER BY updated_at',
      )
      .all(this.repo, this.scope) as unknown as DraftRow[];
    return rows.map((row) => ({
      key: row.key,
      target: JSON.parse(row.target) as CommentDraft['target'],
      body: row.body,
      updatedAt: row.updated_at,
    }));
  }

  /** Stores `draft` unless a later write of the same key is stored; true when it was stored. */
  put(draft: CommentDraft): boolean {
    const result = this.store.db
      .prepare(
        'INSERT INTO comment_drafts (repo, scope, key, target, body, updated_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (repo, scope, key) DO UPDATE SET ' +
          'target = excluded.target, body = excluded.body, updated_at = excluded.updated_at ' +
          'WHERE excluded.updated_at >= comment_drafts.updated_at',
      )
      .run(
        this.repo,
        this.scope,
        draft.key,
        JSON.stringify(draft.target),
        draft.body,
        draft.updatedAt,
      );
    return Number(result.changes) > 0;
  }

  /** True when there was a draft to delete. */
  delete(key: string): boolean {
    const result = this.store.db
      .prepare('DELETE FROM comment_drafts WHERE repo = ? AND scope = ? AND key = ?')
      .run(this.repo, this.scope, key);
    return Number(result.changes) > 0;
  }
}

/** Global UI preferences (key → JSON value); needs {@link UI_STATE_SCHEMA}. */
export class PreferenceTable {
  constructor(private readonly store: Store) {}

  all(): Record<string, unknown> {
    const rows = this.store.db
      .prepare('SELECT key, value FROM ui_preferences ORDER BY key')
      .all() as unknown as { key: string; value: string }[];
    return Object.fromEntries(rows.map((row) => [row.key, JSON.parse(row.value) as unknown]));
  }

  /** `value` must be JSON-serializable. */
  set(key: string, value: unknown): void {
    this.store.db
      .prepare(
        'INSERT INTO ui_preferences (key, value, updated_at) VALUES (?, ?, ?) ' +
          'ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
      )
      .run(key, JSON.stringify(value), Date.now());
  }
}
