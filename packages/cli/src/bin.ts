#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_FILE } from '@graph-review/config';
import type { SessionInfo } from '@graph-review/core/protocol';
import { startServer } from '@graph-review/server';
import { HomeMigrationError, migrateLegacyHome } from '@graph-review/store';
import open from 'open';
import { parseCliArgs, USAGE, UsageError } from './args.js';
import { ConfigExistsError, runInit } from './init.js';

const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

/** The web package ships only its built assets; resolve them relative to its manifest. */
function webRoot(): string {
  return join(
    dirname(fileURLToPath(import.meta.resolve('@graph-review/web/package.json'))),
    'dist',
  );
}

/** One startup line saying where the config came from. */
function describeConfig({ config, scope }: SessionInfo): string {
  const base = scope.baseSha.slice(0, 8);
  if (config.source === null) {
    return `config: no ${CONFIG_FILE} at base ${base} or in the working tree, using defaults`;
  }
  const where = config.fallback
    ? `${config.source} (not committed at base ${base}: using the uncommitted working-tree file)`
    : config.source;
  return config.error ? `config: ${where} is invalid, using defaults` : `config: ${where}`;
}

/** Resolves to an exit code, or null while the server keeps running. */
async function main(): Promise<number | null> {
  const command = parseCliArgs(process.argv.slice(2), process.cwd());
  if (command.kind === 'help') {
    console.log(USAGE);
    return 0;
  }
  if (command.kind === 'version') {
    console.log(version);
    return 0;
  }
  if (command.kind === 'init') {
    const result = await runInit(command.options);
    if (result.kind === 'printed') process.stdout.write(result.text);
    else {
      console.log(`wrote ${result.path}`);
      console.log('review it, then commit it: comparisons read it from their base revision');
    }
    return 0;
  }
  const { options } = command;
  const started = Date.now();
  // One-time move of the pre-rename home (review state, cache) before any store opens it.
  const migration = migrateLegacyHome();
  if (migration.kind === 'moved') {
    console.log(`graph-review: moved ${migration.from} to ${migration.to} (renamed tool)`);
  }
  const server = await startServer({
    repoPath: options.repo,
    spec: options.spec,
    version,
    port: options.port,
    webRoot: webRoot(),
    remote: options.remote,
    logger: options.verbose,
    githubSync: options.githubSync,
    readOnlyGitHub: options.readOnlyGitHub,
    ...(options.configFile ? { configFile: options.configFile } : {}),
  });
  const sinceReview = options.sinceLastReview ? await server.session.lastReview() : null;
  if (sinceReview && sinceReview.commits.length > 0) {
    await server.session.select({ kind: 'commits', shas: sinceReview.commits });
  }
  const { scope, comparison } = server.session.info();
  const files = comparison.changeSets.reduce((sum, cs) => sum + cs.fileCount, 0);
  console.log(`graph-review ${version}`);
  console.log(`  ${scope.label}`);
  console.log(
    `  ${comparison.mode}, ${comparison.commits.length} commits, ${files} files (${Date.now() - started} ms)`,
  );
  if (sinceReview) console.log(`  ${sinceReview.message}`);
  console.log(`  ${describeConfig(server.session.info())}`);
  console.log(`  listening on ${server.url}  (Ctrl+C to stop)`);

  const shutdown = () => {
    void server.close().finally(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  if (options.open) await open(server.url);
  return null;
}

main().then(
  (code) => {
    if (code !== null) process.exit(code);
  },
  (error: unknown) => {
    if (error instanceof ConfigExistsError || error instanceof HomeMigrationError) {
      console.error(`error: ${error.message}`);
      process.exit(1);
    }
    if (error instanceof UsageError) {
      console.error(`error: ${error.message}\n\n${USAGE}`);
      process.exit(2);
    }
    console.error(`error: ${(error as Error).message}`);
    process.exit(1);
  },
);
