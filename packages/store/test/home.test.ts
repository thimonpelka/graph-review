import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type * as NodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HomeMigrationError, migrateLegacyHome, REVIEW_SCHEMA, Store } from '@graph-review/store';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** Set `code` to make the next renames fail like the OS would (EPERM: file in use; EXDEV). */
const failRename = vi.hoisted(() => ({ code: null as string | null }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      if (failRename.code)
        throw Object.assign(new Error(failRename.code), { code: failRename.code });
      fs.renameSync(from, to);
    },
  };
});

describe('migrateLegacyHome', () => {
  const dirs: string[] = [];
  const tempHome = () => {
    const dir = mkdtempSync(join(tmpdir(), 'graph-review-home-'));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const env = {};

  it('moves the pre-rename home with its review state once', () => {
    const home = tempHome();
    const legacy = join(home, '.review-tool');
    const store = Store.open(join(legacy, 'state.sqlite'), [REVIEW_SCHEMA]);
    store.cache('marker').set('k', 'ticked');
    store.close();
    mkdirSync(join(legacy, 'cache'));
    writeFileSync(join(legacy, 'cache', 'analysis.sqlite'), 'x');

    expect(migrateLegacyHome({ home, env })).toEqual({
      kind: 'moved',
      from: legacy,
      to: join(home, '.graph-review'),
    });
    expect(existsSync(legacy)).toBe(false);
    expect(existsSync(join(home, '.graph-review', 'cache', 'analysis.sqlite'))).toBe(true);
    const moved = Store.open(join(home, '.graph-review', 'state.sqlite'), [REVIEW_SCHEMA]);
    expect(moved.cache('marker').get('k')).toBe('ticked');
    moved.close();

    expect(migrateLegacyHome({ home, env })).toEqual({ kind: 'none' });
  });

  it('leaves both directories alone when the new home already exists', () => {
    const home = tempHome();
    mkdirSync(join(home, '.review-tool'));
    writeFileSync(join(home, '.review-tool', 'state.sqlite'), 'old');
    mkdirSync(join(home, '.graph-review'));
    expect(migrateLegacyHome({ home, env })).toEqual({ kind: 'none' });
    expect(existsSync(join(home, '.review-tool', 'state.sqlite'))).toBe(true);
    expect(existsSync(join(home, '.graph-review', 'state.sqlite'))).toBe(false);
  });

  it('does nothing without a legacy home or with $GRAPH_REVIEW_HOME set', () => {
    const home = tempHome();
    expect(migrateLegacyHome({ home, env })).toEqual({ kind: 'none' });
    expect(existsSync(join(home, '.graph-review'))).toBe(false);
    mkdirSync(join(home, '.review-tool'));
    expect(migrateLegacyHome({ home, env: { GRAPH_REVIEW_HOME: join(home, 'x') } })).toEqual({
      kind: 'none',
    });
    expect(existsSync(join(home, '.review-tool'))).toBe(true);
  });

  it('reports a failed move instead of starting with an empty home', () => {
    const home = tempHome();
    mkdirSync(join(home, '.review-tool'));
    failRename.code = 'EPERM';
    try {
      expect(() => migrateLegacyHome({ home, env })).toThrow(HomeMigrationError);
    } finally {
      failRename.code = null;
    }
    expect(existsSync(join(home, '.review-tool'))).toBe(true);
    expect(existsSync(join(home, '.graph-review'))).toBe(false);
  });

  it('copies across file systems', () => {
    const home = tempHome();
    mkdirSync(join(home, '.review-tool'));
    writeFileSync(join(home, '.review-tool', 'state.sqlite'), 'state');
    failRename.code = 'EXDEV';
    try {
      expect(migrateLegacyHome({ home, env }).kind).toBe('moved');
    } finally {
      failRename.code = null;
    }
    expect(readFileSync(join(home, '.graph-review', 'state.sqlite'), 'utf8')).toBe('state');
    expect(existsSync(join(home, '.review-tool'))).toBe(false);
  });
});
