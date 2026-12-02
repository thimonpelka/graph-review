import { spawn } from 'node:child_process';

export interface GitRunOptions {
  /** Data written to stdin. */
  input?: string | Buffer;
  /** Extra environment variables. */
  env?: Readonly<Record<string, string>>;
  /** Exit codes treated as success besides 0 (e.g. `merge-tree` uses 1 for conflicts). */
  okExitCodes?: readonly number[];
}

export interface GitResult {
  stdout: Buffer;
  stderr: string;
  exitCode: number;
}

export class GitError extends Error {
  constructor(
    message: string,
    readonly args: readonly string[],
    readonly exitCode: number | null,
    readonly stderr: string,
  ) {
    super(message);
    this.name = 'GitError';
  }
}

/** Config applied to every invocation so output is stable regardless of user settings. */
const FIXED_CONFIG = [
  '-c',
  'core.quotepath=off',
  '-c',
  'color.ui=false',
  '-c',
  'i18n.logOutputEncoding=UTF-8',
];

export function gitEnv(extra?: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_PAGER: 'cat',
    // Keeps read-only commands from refreshing the user's index as a side effect.
    GIT_OPTIONAL_LOCKS: '0',
    LANG: 'C.UTF-8',
    ...extra,
  };
}

export function gitArgs(args: readonly string[]): string[] {
  return [...FIXED_CONFIG, ...args];
}

/** Runs git without a shell and buffers its complete output. */
export function runGit(
  cwd: string,
  args: readonly string[],
  options: GitRunOptions = {},
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', gitArgs(args), {
      cwd,
      env: gitEnv(options.env),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.on('error', (error) => {
      reject(new GitError(`failed to start git: ${error.message}`, args, null, ''));
    });
    child.on('close', (code) => {
      const stderr = Buffer.concat(err).toString('utf8');
      const exitCode = code ?? -1;
      if (exitCode !== 0 && !options.okExitCodes?.includes(exitCode)) {
        const detail = stderr.trim() || `exit code ${exitCode}`;
        reject(new GitError(`git ${args.join(' ')} failed: ${detail}`, args, exitCode, stderr));
        return;
      }
      resolve({ stdout: Buffer.concat(out), stderr, exitCode });
    });
    // Ignore EPIPE when git exits before consuming stdin; the exit code reports the failure.
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.input);
  });
}

/** Rejects user-supplied revisions that git could parse as options. */
export function assertRevision(rev: string): string {
  if (rev.length === 0 || rev.startsWith('-') || /[\s\0]/.test(rev)) {
    throw new GitError(`invalid revision: ${JSON.stringify(rev)}`, [], null, '');
  }
  return rev;
}
