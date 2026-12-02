import { readFile } from 'node:fs/promises';
import type { GitRepository } from '@review-tool/git';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { configSchema, DEFAULT_CONFIG, type ReviewToolConfig } from './schema.js';

export const CONFIG_FILE = '.review-tool.yml';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface LoadedConfig {
  config: ReviewToolConfig;
  /** `<rev>:<path>` the config was read from; null when built-in defaults are used. */
  source: string | null;
  /** Parse/validation problem; defaults are used when set. */
  error: string | null;
}

/** Parses and validates `.review-tool.yml` content. An empty document yields the defaults. */
export function parseConfig(text: string): ReviewToolConfig {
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
  if (text === null) return { config: DEFAULT_CONFIG, source: null, error: null };
  const source = `${rev}:${CONFIG_FILE}`;
  try {
    return { config: parseConfig(text), source, error: null };
  } catch (error) {
    return { config: DEFAULT_CONFIG, source, error: (error as Error).message };
  }
}

/** Loads a local config file (e.g. `--config`), overriding the one in the repository. */
export async function loadConfigFile(path: string): Promise<LoadedConfig> {
  const text = await readFile(path, 'utf8');
  try {
    return { config: parseConfig(text), source: path, error: null };
  } catch (error) {
    return { config: DEFAULT_CONFIG, source: path, error: (error as Error).message };
  }
}
