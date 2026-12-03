import { join } from 'node:path';
import type { ComparisonSpec } from '@graph-review/core';
import { GitRepository } from '@graph-review/git';
import {
  GitHubReviewCommentsClient,
  GitHubViewedStateClient,
  ReadOnlyReviewCommentsClient,
} from '@graph-review/github';
import { REVIEW_SCHEMA, UI_STATE_SCHEMA, graphReviewHome, Store } from '@graph-review/store';
import { createApp } from './app.js';
import { createGraphService } from './graph-service.js';
import { ReviewSession } from './session.js';

export interface StartOptions {
  repoPath: string;
  spec: ComparisonSpec;
  version: string;
  /** 0 picks a free port. */
  port?: number;
  webRoot?: string;
  remote?: string;
  logger?: boolean;
  /** Local config file instead of `.graph-review.yml` from the base revision. */
  configFile?: string;
  /** Sync viewed state with GitHub in PR mode (default true); false keeps it local. */
  githubSync?: boolean;
  /** Read from GitHub but never write: viewed state stays local, comment writes are rejected. */
  readOnlyGitHub?: boolean;
}

export interface RunningServer {
  url: string;
  session: ReviewSession;
  close(): Promise<void>;
}

/** Opens the repository, resolves the comparison and listens on 127.0.0.1. */
export async function startServer(options: StartOptions): Promise<RunningServer> {
  const repo = await GitRepository.open(options.repoPath);
  // Started first: the graph worker loads its parsers while the comparison is resolved.
  const graphs = await createGraphService({
    repoRoot: repo.root,
    cachePath: join(graphReviewHome(), 'cache', 'analysis.sqlite'),
  });
  // Review state, drafts and preferences are user data, so they live outside the disposable
  // cache directory.
  const reviewStore = Store.open(join(graphReviewHome(), 'state.sqlite'), [
    REVIEW_SCHEMA,
    UI_STATE_SCHEMA,
  ]);
  const dispose = async () => {
    await graphs.dispose();
    reviewStore.close();
    await repo.dispose();
  };
  const readOnly = options.readOnlyGitHub === true;
  const comments = new GitHubReviewCommentsClient();
  try {
    const session = await ReviewSession.create(repo, options.spec, {
      version: options.version,
      remote: options.remote ?? 'origin',
      maxBlobBytes: 8 * 1024 * 1024,
      graphs,
      reviewStore,
      viewedClient: options.githubSync === false || readOnly ? null : new GitHubViewedStateClient(),
      commentsClient: readOnly ? new ReadOnlyReviewCommentsClient(comments) : comments,
      readOnlyGitHub: readOnly,
      ...(options.configFile ? { configFile: options.configFile } : {}),
    });
    const app = await createApp({
      session,
      ...(options.webRoot ? { webRoot: options.webRoot } : {}),
      logger: options.logger ?? false,
    });
    await app.listen({ host: '127.0.0.1', port: options.port ?? 0 });
    const address = app.server.address();
    const port = typeof address === 'object' && address ? address.port : options.port;
    return {
      url: `http://127.0.0.1:${port}/`,
      session,
      async close() {
        await app.close();
        // Let queued GitHub writes finish so a tick made just before quitting is not lost.
        await Promise.race([session.reviewIdle(), new Promise((r) => setTimeout(r, 5000))]);
        await dispose();
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
