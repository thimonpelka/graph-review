import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GitRepository } from '@graph-review/git';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { configSchema, DEFAULT_CONFIG, type GraphReviewConfig } from './schema.js';

export const CONFIG_FILE = '.graphrev.yml';
/** Pre-rename config name, still read when no `.graphrev.yml` is present. */
export const LEGACY_CONFIG_FILE = '.graph-review.yml';
const CONFIG_FILES = [CONFIG_FILE, LEGACY_CONFIG_FILE] as const;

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
   * True when the base revision has no `.graphrev.yml` and the uncommitted file in the
   * working tree is used instead; `source` is then its path.
   */
  fallback: boolean;
}

/** Parses and validates `.graphrev.yml` content. An empty document yields the defaults. */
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
  for (const name of CONFIG_FILES) {
    const text = await repo.readText(rev, name);
    if (text !== null) return parsed(text, `${rev}:${name}`, false);
  }
  return { config: DEFAULT_CONFIG, source: null, error: null, fallback: false };
}

/**
 * Loads the config of a comparison: `.graphrev.yml` at the base revision or, when the base
 * has none, the file in the working tree (e.g. one not committed yet). The fallback is flagged
 * so callers can say that the rules do not come from the repository history. The pre-rename
 * `.graph-review.yml` is read when no `.graphrev.yml` is present, at both the revision and the
 * working tree.
 */
export async function loadComparisonConfig(
  repo: GitRepository,
  baseRev: string,
): Promise<LoadedConfig> {
  const atBase = await loadConfigAtRevision(repo, baseRev);
  if (atBase.source !== null) return atBase;
  for (const name of CONFIG_FILES) {
    const path = join(repo.root, name);
    const text = await readOptional(path);
    if (text !== null) return parsed(text, path, true);
  }
  return atBase;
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
