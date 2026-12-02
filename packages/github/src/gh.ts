import { execFile } from 'node:child_process';

export class GhError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GhError';
  }
}

/** Runs the GitHub CLI (no shell) in `cwd` and returns stdout. */
export function runGh(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'gh',
      args,
      {
        cwd,
        windowsHide: true,
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, GH_PROMPT_DISABLED: '1' },
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr.trim() || error.message;
          reject(new GhError(`gh ${args.join(' ')} failed: ${detail}`));
          return;
        }
        resolve(stdout);
      },
    );
  });
}
