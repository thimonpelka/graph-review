import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Throwaway git repository for tests. Fixture commands run with an isolated git config
 * so the developer's global settings (autocrlf, hooks, filters) cannot leak in.
 */
export class FixtureRepo {
  private tick = 0;

  private constructor(readonly root: string) {}

  static create(): FixtureRepo {
    const root = mkdtempSync(join(tmpdir(), 'graph-review-fixture-'));
    const repo = new FixtureRepo(root);
    writeFileSync(`${root}.gitconfig`, '[core]\n\tautocrlf = false\n');
    repo.git('init', '--quiet', '--initial-branch=main');
    return repo;
  }

  git(...args: string[]): string {
    this.tick++;
    const date = `2024-01-01T00:${String(Math.floor(this.tick / 60)).padStart(2, '0')}:${String(this.tick % 60).padStart(2, '0')}Z`;
    return execFileSync('git', args, {
      cwd: this.root,
      encoding: 'utf8',
      windowsHide: true,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: `${this.root}.gitconfig`,
        GIT_AUTHOR_NAME: 'Fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.com',
        GIT_COMMITTER_NAME: 'Fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.com',
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
      },
    }).trimEnd();
  }

  write(path: string, content: string | Buffer): this {
    const file = join(this.root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    return this;
  }

  /** Stages everything and commits; returns the new commit sha. */
  commit(message: string): string {
    this.git('add', '--all');
    this.git('commit', '--quiet', '--allow-empty', '-m', message);
    return this.git('rev-parse', 'HEAD');
  }

  cleanup(): void {
    rmSync(this.root, { recursive: true, force: true, maxRetries: 5 });
    rmSync(`${this.root}.gitconfig`, { force: true });
  }
}
