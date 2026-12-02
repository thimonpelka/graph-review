import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCliArgs, parseCommits, UsageError } from '../src/args.js';

const run = (...argv: string[]) => {
  const command = parseCliArgs(argv, '/work');
  if (command.kind !== 'run') throw new Error(`expected run, got ${command.kind}`);
  return command.options;
};

describe('parseCliArgs', () => {
  it('parses PR mode with defaults', () => {
    expect(run('--pr', '42')).toEqual({
      repo: '/work',
      spec: { kind: 'pr', number: 42 },
      port: 0,
      open: true,
      githubSync: true,
      readOnlyGitHub: false,
      remote: 'origin',
      verbose: false,
      configFile: null,
      sinceLastReview: false,
    });
    expect(
      run(
        '--pr',
        '#12',
        '--repo',
        'C:\\r',
        '--port',
        '8080',
        '--no-open',
        '--no-github-sync',
        '--read-only-github',
      ),
    ).toMatchObject({
      repo: 'C:\\r',
      spec: { kind: 'pr', number: 12 },
      port: 8080,
      open: false,
      githubSync: false,
      readOnlyGitHub: true,
    });
  });

  it('accepts --since-last-review only with --pr', () => {
    expect(run('--pr', '1', '--since-last-review').sinceLastReview).toBe(true);
    expect(() => run('--base', 'main', '--since-last-review')).toThrow(UsageError);
  });

  it('resolves --config against the working directory', () => {
    expect(run('--pr', '1', '--config', 'review.yml').configFile).toBe(
      resolve('/work', 'review.yml'),
    );
  });

  it('parses base/head comparisons', () => {
    expect(run('--base', 'main').spec).toEqual({
      kind: 'refs',
      base: 'main',
      head: 'HEAD',
      mode: 'three-dot',
    });
    expect(run('--base', 'main', '--head', 'x', '--two-dot').spec).toMatchObject({
      mode: 'two-dot',
      head: 'x',
    });
  });

  it('parses commit lists and ranges', () => {
    expect(parseCommits('abc, def,123')).toEqual({ kind: 'commits', shas: ['abc', 'def', '123'] });
    expect(parseCommits('v1.2..v1.3')).toEqual({
      kind: 'refs',
      base: 'v1.2',
      head: 'v1.3',
      mode: 'two-dot',
    });
    expect(parseCommits('a...b')).toEqual({
      kind: 'refs',
      base: 'a',
      head: 'b',
      mode: 'three-dot',
    });
  });

  it('parses the init subcommand', () => {
    expect(parseCliArgs(['init'], '/work')).toEqual({
      kind: 'init',
      options: { repo: '/work', stdout: false, force: false },
    });
    expect(parseCliArgs(['init', '--repo', 'C:\r', '--stdout', '--force'], '/work')).toEqual({
      kind: 'init',
      options: { repo: 'C:\r', stdout: true, force: true },
    });
    expect(parseCliArgs(['init', '--help'], '/work')).toEqual({ kind: 'help' });
    expect(() => parseCliArgs(['init', '--pr', '1'], '/w')).toThrow(UsageError);
  });

  it('rejects ambiguous or invalid input', () => {
    expect(() => parseCliArgs([], '/w')).toThrow(UsageError);
    expect(() => parseCliArgs(['--pr', '1', '--base', 'x'], '/w')).toThrow(/exactly one/);
    expect(() => parseCliArgs(['--pr', 'abc'], '/w')).toThrow(/invalid --pr/);
    expect(() => parseCliArgs(['--pr', '1', '--port', '70000'], '/w')).toThrow(/invalid --port/);
    expect(() => parseCliArgs(['--head', 'x'], '/w')).toThrow(/--head requires --base/);
    expect(() => parseCliArgs(['--bogus'], '/w')).toThrow(UsageError);
    expect(parseCliArgs(['--help'], '/w')).toEqual({ kind: 'help' });
  });
});
