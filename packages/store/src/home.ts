import { cpSync, existsSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Home directory name before the tool was renamed to graph-review. */
const LEGACY_HOME_DIR = '.review-tool';
const HOME_DIR = '.graph-review';

export type HomeMigration = { kind: 'none' } | { kind: 'moved'; from: string; to: string };

export class HomeMigrationError extends Error {
  constructor(
    readonly from: string,
    readonly to: string,
    cause: unknown,
  ) {
    super(
      `could not move ${from} to ${to} (${(cause as Error).message}). Close any running ` +
        `instance of the tool and start again, or move the directory yourself.`,
      { cause },
    );
  }
}

/**
 * One-time move of the pre-rename home directory (`~/.review-tool`, holding the review state in
 * `state.sqlite` and the analysis cache) to `~/.graph-review`. Does nothing when
 * `$GRAPH_REVIEW_HOME` is set, when `~/.graph-review` already exists or when there is nothing to
 * move. Throws {@link HomeMigrationError} when the move fails, so that a fresh, empty
 * `~/.graph-review` is never created next to the user's existing state.
 */
export function migrateLegacyHome(
  options: { home?: string; env?: NodeJS.ProcessEnv } = {},
): HomeMigration {
  const env = options.env ?? process.env;
  if (env.GRAPH_REVIEW_HOME) return { kind: 'none' };
  const home = options.home ?? homedir();
  const from = join(home, LEGACY_HOME_DIR);
  const to = join(home, HOME_DIR);
  if (existsSync(to) || !existsSync(from)) return { kind: 'none' };
  try {
    renameSync(from, to);
  } catch (error) {
    // Across file systems (a symlinked home), copy instead; the copy is complete before the
    // legacy directory is removed, and a failed copy is undone.
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
      throw new HomeMigrationError(from, to, error);
    }
    try {
      cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
    } catch (copyError) {
      rmSync(to, { recursive: true, force: true });
      throw new HomeMigrationError(from, to, copyError);
    }
    rmSync(from, { recursive: true, force: true });
  }
  return { kind: 'moved', from, to };
}
