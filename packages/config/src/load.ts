import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GitRepository } from '@graph-review/git';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { configSchema, DEFAULT_CONFIG, type GraphReviewConfig } from './schema.js';

export const CONFIG_FILE = '.graph-review.yml';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface LoadedConfig {
  config: GraphReviewConfig;
  /** `<rev>:<path>` the config was read from; null when built-in defaults are used. */
  source: string | null;
  /** Parse/validation problem; defaults are used when set. */
  error: string | null;
  /**
   * True when the base revision has no `.graph-review.yml` and the uncommitted file in the
   * working tree is used instead; `source` is then its path.
   */
  fallback: boolean;
}

/** Parses and validates `.graph-review.yml` content. An empty document yields the defaults. */
export function parseConfig(text: string): GraphReviewConfig {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    throw new ConfigError(`invalid YAML: ${(error as Error).message}`);
  }
  const result = configSchema.safeParse(raw ?? {});
  if (!result.success) throw new ConfigError(z.prettifyError(result.error));
  return result.data;
}

/**
 * Loads the config from the given (base) revision, so a change under review cannot
 * alter how it is presented. Invalid configs fall back to defaults with `error` set.
 */
export async function loadConfigAtRevision(
  repo: GitRepository,
  rev: string,
): Promise<LoadedConfig> {
  const text = await repo.readText(rev, CONFIG_FILE);
  if (text === null) return { config: DEFAULT_CONFIG, source: null, error: null, fallback: false };
  return parsed(text, `${rev}:${CONFIG_FILE}`, false);
}

/**
 * Loads the config of a comparison: `.graph-review.yml` at the base revision or, when the base
 * has none, the file in the working tree (e.g. one not committed yet). The fallback is flagged
 * so callers can say that the rules do not come from the repository history.
 */
export async function loadComparisonConfig(
  repo: GitRepository,
  baseRev: string,
): Promise<LoadedConfig> {
  const atBase = await loadConfigAtRevision(repo, baseRev);
  if (atBase.source !== null) return atBase;
  const path = join(repo.root, CONFIG_FILE);
  const text = await readOptional(path);
  return text === null ? atBase : parsed(text, path, true);
}

/** Loads a local config file (e.g. `--config`), overriding the one in the repository. */
export async function loadConfigFile(path: string): Promise<LoadedConfig> {
  return parsed(await readFile(path, 'utf8'), path, false);
}

function parsed(text: string, source: string, fallback: boolean): LoadedConfig {
  try {
    return { config: parseConfig(text), source, error: null, fallback };
  } catch (error) {
    return { config: DEFAULT_CONFIG, source, error: (error as Error).message, fallback };
  }
}

async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
