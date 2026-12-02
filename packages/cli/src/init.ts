import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG_FILE, renderConfigSuggestion, suggestConfigAt } from '@graph-review/config';
import { GitRepository } from '@graph-review/git';
import type { InitOptions } from './args.js';

export type InitResult = { kind: 'printed'; text: string } | { kind: 'written'; path: string };

export class ConfigExistsError extends Error {
  override name = 'ConfigExistsError';
}

/** Suggests a config from the repository's HEAD and prints it or writes it to the work tree root. */
export async function runInit(options: InitOptions): Promise<InitResult> {
  const repo = await GitRepository.open(options.repo);
  let text: string;
  try {
    text = renderConfigSuggestion(await suggestConfigAt(repo, 'HEAD'));
  } finally {
    await repo.dispose();
  }
  if (options.stdout) return { kind: 'printed', text };
  const path = join(repo.root, CONFIG_FILE);
  try {
    // `wx` fails if the file exists, so a concurrent edit cannot be clobbered either.
    await writeFile(path, text, { encoding: 'utf8', flag: options.force ? 'w' : 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new ConfigExistsError(
        `${path} already exists; use --force to overwrite it or --stdout to print the suggestion`,
      );
    }
    throw error;
  }
  return { kind: 'written', path };
}
