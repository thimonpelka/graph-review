import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONFIG_FILE, parseConfig } from '@graph-review/config';
import { ConfigExistsError, runInit } from '../src/init.js';
import { FixtureRepo } from '../../../test-utils/fixture-repo.js';

describe('runInit', () => {
  let fixture: FixtureRepo;
  let target: string;

  beforeEach(() => {
    fixture = FixtureRepo.create();
    fixture.write('src/Endpoints/OrderEndpoints.cs', 'class OrderEndpoints {}\n').commit('initial');
    target = join(fixture.root, CONFIG_FILE);
  });

  afterEach(() => fixture.cleanup());

  it('prints the suggestion with --stdout without writing anything', async () => {
    const result = await runInit({ repo: fixture.root, stdout: true, force: false });
    if (result.kind !== 'printed') throw new Error('expected printed');
    expect(parseConfig(result.text).entryPoints).toEqual(['src/Endpoints/*Endpoints.cs']);
    expect(existsSync(target)).toBe(false);
  });

  it('writes the file at the repository root, from a subdirectory too', async () => {
    const result = await runInit({ repo: join(fixture.root, 'src'), stdout: false, force: false });
    expect(result).toEqual({ kind: 'written', path: target });
    expect(parseConfig(readFileSync(target, 'utf8')).entryPoints).toHaveLength(1);
  });

  it('never overwrites an existing config without --force', async () => {
    fixture.write(CONFIG_FILE, 'collapseThreshold: 5\n');
    await expect(runInit({ repo: fixture.root, stdout: false, force: false })).rejects.toThrow(
      ConfigExistsError,
    );
    expect(readFileSync(target, 'utf8')).toBe('collapseThreshold: 5\n');

    await runInit({ repo: fixture.root, stdout: false, force: true });
    expect(readFileSync(target, 'utf8')).toMatch(/^# Suggested by `graph-review init`/);
  });
});
