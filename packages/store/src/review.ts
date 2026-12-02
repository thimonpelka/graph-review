import type { ViewedMark } from '@graph-review/core';
import type { SchemaModule, Store } from './store.js';

export const REVIEW_SCHEMA: SchemaModule = {
  name: 'review',
  migrations: [
    {
      version: 1,
      up(db) {
        // One tick per (review, view, file); the diff hash at tick time detects later changes.
        db.exec(`CREATE TABLE review_marks (
          repo TEXT NOT NULL,
          scope TEXT NOT NULL,
          view TEXT NOT NULL,
          path TEXT NOT NULL,
          diff_hash TEXT NOT NULL,
          base_sha TEXT NOT NULL,
          head_sha TEXT NOT NULL,
          viewed_at TEXT NOT NULL,
          PRIMARY KEY (repo, scope, view, path)
        ) WITHOUT ROWID`);
        db.exec(`CREATE TABLE review_symbol_ticks (
          repo TEXT NOT NULL,
          scope TEXT NOT NULL,
          view TEXT NOT NULL,
          path TEXT NOT NULL,
          symbol_id TEXT NOT NULL,
          diff_hash TEXT NOT NULL,
          ticked_at TEXT NOT NULL,
          PRIMARY KEY (repo, scope, view, path, symbol_id)
        ) WITHOUT ROWID`);
      },
    },
  ],
};

export interface SymbolTick {
  view: string;
  path: string;
  symbolId: string;
  /** Diff hash of the file when the symbol was ticked. */
  diffHash: string;
}

interface MarkRow {
  view: string;
  path: string;
  diff_hash: string;
  base_sha: string;
  head_sha: string;
  viewed_at: string;
}

/** Viewed marks and symbol ticks of one review (repository + scope); needs {@link REVIEW_SCHEMA}. */
export class ReviewStateTable {
  constructor(
    private readonly store: Store,
    readonly repo: string,
    readonly scope: string,
  ) {}

  marks(views: readonly string[]): ViewedMark[] {
    if (views.length === 0) return [];
    const rows = this.store.db
      .prepare(
        'SELECT view, path, diff_hash, base_sha, head_sha, viewed_at FROM review_marks ' +
          `WHERE repo = ? AND scope = ? AND view IN (${views.map(() => '?').join(',')})`,
      )
      .all(this.repo, this.scope, ...views) as unknown as MarkRow[];
    return rows.map((row) => ({
      view: row.view,
      path: row.path,
      diffHash: row.diff_hash,
      baseSha: row.base_sha,
      headSha: row.head_sha,
      viewedAt: row.viewed_at,
    }));
  }

  mark(view: string, path: string): ViewedMark | null {
    return this.marks([view]).find((m) => m.path === path) ?? null;
  }

  putMarks(marks: Iterable<ViewedMark>): void {
    const statement = this.store.db.prepare(
      'INSERT INTO review_marks (repo, scope, view, path, diff_hash, base_sha, head_sha, viewed_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (repo, scope, view, path) DO UPDATE SET ' +
        'diff_hash = excluded.diff_hash, base_sha = excluded.base_sha, ' +
        'head_sha = excluded.head_sha, viewed_at = excluded.viewed_at',
    );
    this.store.transaction(() => {
      for (const m of marks) {
        statement.run(
          this.repo,
          this.scope,
          m.view,
          m.path,
          m.diffHash,
          m.baseSha,
          m.headSha,
          m.viewedAt,
        );
      }
    });
  }

  deleteMarks(keys: Iterable<{ view: string; path: string }>): void {
    const statement = this.store.db.prepare(
      'DELETE FROM review_marks WHERE repo = ? AND scope = ? AND view = ? AND path = ?',
    );
    this.store.transaction(() => {
      for (const key of keys) statement.run(this.repo, this.scope, key.view, key.path);
    });
  }

  symbolTicks(views: readonly string[]): SymbolTick[] {
    if (views.length === 0) return [];
    const rows = this.store.db
      .prepare(
        'SELECT view, path, symbol_id, diff_hash FROM review_symbol_ticks ' +
          `WHERE repo = ? AND scope = ? AND view IN (${views.map(() => '?').join(',')})`,
      )
      .all(this.repo, this.scope, ...views) as unknown as {
      view: string;
      path: string;
      symbol_id: string;
      diff_hash: string;
    }[];
    return rows.map((row) => ({
      view: row.view,
      path: row.path,
      symbolId: row.symbol_id,
      diffHash: row.diff_hash,
    }));
  }

  setSymbolTick(tick: SymbolTick, checked: boolean): void {
    if (checked) {
      this.store.db
        .prepare(
          'INSERT INTO review_symbol_ticks (repo, scope, view, path, symbol_id, diff_hash, ticked_at) ' +
            'VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (repo, scope, view, path, symbol_id) ' +
            'DO UPDATE SET diff_hash = excluded.diff_hash, ticked_at = excluded.ticked_at',
        )
        .run(
          this.repo,
          this.scope,
          tick.view,
          tick.path,
          tick.symbolId,
          tick.diffHash,
          new Date().toISOString(),
        );
    } else {
      this.store.db
        .prepare(
          'DELETE FROM review_symbol_ticks ' +
            'WHERE repo = ? AND scope = ? AND view = ? AND path = ? AND symbol_id = ?',
        )
        .run(this.repo, this.scope, tick.view, tick.path, tick.symbolId);
    }
  }
}
