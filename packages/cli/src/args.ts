import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { ComparisonSpec } from '@graph-review/core';

export const USAGE = `Usage:
  graph-review [--repo <path>] --pr <number> [--since-last-review]
  graph-review [--repo <path>] --base <ref> --head <ref> [--two-dot]
  graph-review [--repo <path>] --commits <sha>[,<sha>...] | <a>..<b> | <a>...<b>
  graph-review init [--repo <path>] [--stdout] [--force]

Options:
  --repo <path>     Repository to review (default: current directory)
  --pr <number>     GitHub pull request (resolved with the gh CLI)
  --since-last-review
                    PR mode: start with the commits since your last submitted review
  --base <ref>      Base of the comparison (three-dot / merge-base semantics)
  --head <ref>      Head of the comparison (default: HEAD)
  --two-dot         Diff --base and --head directly instead of from their merge base
  --commits <list>  Commit selection; non-contiguous lists are combined
  --config <file>   Use this config file instead of .graph-review.yml at the base revision
  --remote <name>   Remote to fetch missing PR refs from (default: origin)
  --port <number>   Port to listen on (default: random free port)
  --no-github-sync  PR mode: keep viewed state local instead of syncing it with GitHub
  --read-only-github
                    PR mode: read threads from GitHub but never write to it (viewed state
                    stays local; commenting, resolving and submitting are disabled)
  --no-open         Do not open the browser
  --verbose         Log HTTP requests
  -h, --help        Show this help
  -v, --version     Show the version

init: inspect the repository's HEAD and write a suggested .graph-review.yml
  --stdout          Print the suggestion instead of writing the file
  --force           Overwrite an existing .graph-review.yml`;

export interface CliOptions {
  repo: string;
  spec: ComparisonSpec;
  port: number;
  open: boolean;
  githubSync: boolean;
  readOnlyGitHub: boolean;
  remote: string;
  verbose: boolean;
  configFile: string | null;
  sinceLastReview: boolean;
}

export interface InitOptions {
  repo: string;
  stdout: boolean;
  force: boolean;
}

export type CliCommand =
  | { kind: 'run'; options: CliOptions }
  | { kind: 'init'; options: InitOptions }
  | { kind: 'help' }
  | { kind: 'version' };

export class UsageError extends Error {
  override name = 'UsageError';
}

export function parseCliArgs(argv: readonly string[], cwd: string): CliCommand {
  if (argv[0] === 'init') return parseInitArgs(argv.slice(1), cwd);
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        repo: { type: 'string' },
        pr: { type: 'string' },
        'since-last-review': { type: 'boolean', default: false },
        base: { type: 'string' },
        head: { type: 'string' },
        'two-dot': { type: 'boolean', default: false },
        commits: { type: 'string' },
        remote: { type: 'string', default: 'origin' },
        config: { type: 'string' },
        port: { type: 'string' },
        'no-open': { type: 'boolean', default: false },
        'no-github-sync': { type: 'boolean', default: false },
        'read-only-github': { type: 'boolean', default: false },
        verbose: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    }));
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  if (values.help) return { kind: 'help' };
  if (values.version) return { kind: 'version' };

  const modes = [values.pr, values.base ?? values.head, values.commits].filter(
    (v) => v !== undefined,
  );
  if (modes.length !== 1) {
    throw new UsageError('specify exactly one of --pr, --base/--head, or --commits');
  }
  if (values['since-last-review'] && values.pr === undefined) {
    throw new UsageError('--since-last-review needs --pr');
  }
  return {
    kind: 'run',
    options: {
      repo: values.repo ?? cwd,
      spec: toSpec(values),
      port: parsePort(values.port),
      open: !values['no-open'],
      githubSync: !values['no-github-sync'],
      readOnlyGitHub: values['read-only-github'],
      remote: values.remote,
      verbose: values.verbose,
      configFile: values.config === undefined ? null : resolve(cwd, values.config),
      sinceLastReview: values['since-last-review'],
    },
  };
}

function toSpec(values: {
  pr?: string | undefined;
  base?: string | undefined;
  head?: string | undefined;
  commits?: string | undefined;
  'two-dot': boolean;
}): ComparisonSpec {
  if (values.pr !== undefined) {
    const number = Number(values.pr.replace(/^#/, ''));
    if (!Number.isInteger(number) || number <= 0)
      throw new UsageError(`invalid --pr: ${values.pr}`);
    return { kind: 'pr', number };
  }
  if (values.commits !== undefined) return parseCommits(values.commits);
  if (values.base === undefined) throw new UsageError('--head requires --base');
  return {
    kind: 'refs',
    base: values.base,
    head: values.head ?? 'HEAD',
    mode: values['two-dot'] ? 'two-dot' : 'three-dot',
  };
}

function parseInitArgs(argv: readonly string[], cwd: string): CliCommand {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        repo: { type: 'string' },
        stdout: { type: 'boolean', default: false },
        force: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    }));
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  if (values.help) return { kind: 'help' };
  return {
    kind: 'init',
    options: { repo: values.repo ?? cwd, stdout: values.stdout, force: values.force },
  };
}

/** `a..b` and `a...b` are git ranges; anything else is a comma-separated commit list. */
export function parseCommits(value: string): ComparisonSpec {
  const range = /^([^,\s]+?)(\.{2,3})([^,\s.][^,\s]*)$/.exec(value.trim());
  if (range) {
    const [, base = '', dots, head = ''] = range;
    return { kind: 'refs', base, head, mode: dots === '...' ? 'three-dot' : 'two-dot' };
  }
  const shas = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (shas.length === 0) throw new UsageError('--commits needs at least one commit');
  return { kind: 'commits', shas };
}

function parsePort(value: string | undefined): number {
  if (value === undefined) return 0;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new UsageError(`invalid --port: ${value}`);
  }
  return port;
}
