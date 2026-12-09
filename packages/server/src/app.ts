import { existsSync } from 'node:fs';
import { join } from 'node:path';
import fastifyCompress from '@fastify/compress';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import type { ApiError, ApiEndpoints, ServerEvent } from '@graph-review/core';
import { EVENTS_PATH } from '@graph-review/core';
import { GitError } from '@graph-review/git';
import { GhError, GitHubApiError } from '@graph-review/github';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import {
  addReplySchema,
  addThreadSchema,
  blobQuerySchema,
  commitListQuerySchema,
  deleteCommentSchema,
  deleteDraftQuerySchema,
  fileDiffQuerySchema,
  graphQuerySchema,
  impactQuerySchema,
  markdownPreviewSchema,
  pullRequestCommentSchema,
  putDraftSchema,
  putPreferenceSchema,
  resolveThreadSchema,
  selectComparisonSchema,
  setSymbolCheckedSchema,
  setViewedSchema,
  submitReviewSchema,
  updateCommentSchema,
} from './schemas.js';
import { BadRequestError, NotFoundError } from './errors.js';
import type { ReviewSession } from './session.js';

export interface AppOptions {
  session: ReviewSession;
  /** Directory with the built web UI (index.html + assets); optional for API-only use. */
  webRoot?: string;
  logger?: boolean;
}

type Response<R extends keyof ApiEndpoints> = ApiEndpoints[R]['response'];

/** Hosts accepted in the Host header; anything else is rejected to block DNS rebinding. */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export async function createApp(options: AppOptions): Promise<FastifyInstance> {
  const { session } = options;
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 1024 * 1024 });

  app.addHook('onRequest', async (request, reply) => {
    const host = (request.headers.host ?? '').replace(/:\d+$/, '');
    if (!LOCAL_HOSTS.has(host)) {
      await reply.code(403).send(apiError('forbidden', 'only local connections are accepted'));
    }
  });

  app.setErrorHandler((error, _request, reply) => sendError(reply, error));

  // Graphs and file contents are large, repetitive JSON; they shrink about tenfold.
  await app.register(fastifyCompress, { encodings: ['br', 'gzip'] });

  await app.register(fastifyWebsocket);
  const sockets = new Set<{ send(data: string): void }>();
  const broadcast = (event: ServerEvent) => {
    const data = JSON.stringify(event);
    for (const socket of sockets) socket.send(data);
  };
  const unsubscribe = [
    session.onChange((info) => broadcast({ type: 'session-changed', session: info })),
    session.onGraphProgress((progress) => broadcast({ type: 'graph-progress', progress })),
    session.onReviewEvent(broadcast),
  ];
  app.addHook('onClose', async () => {
    for (const stop of unsubscribe) stop();
    session.close();
  });

  app.get(EVENTS_PATH, { websocket: true }, (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.send(
      JSON.stringify({ type: 'hello', version: session.info().version } satisfies ServerEvent),
    );
  });

  app.get('/api/session', async (): Promise<Response<'GET /api/session'>> => session.info());

  app.get('/api/commits', async (request): Promise<Response<'GET /api/commits'>> => {
    const query = commitListQuerySchema.parse(request.query);
    return session.commits(query.includeBaseMerges === 'true');
  });

  app.post('/api/comparison', async (request): Promise<Response<'POST /api/comparison'>> => {
    return session.select(selectComparisonSchema.parse(request.body));
  });

  app.post('/api/reload', async (): Promise<Response<'POST /api/reload'>> => session.reload());

  app.get('/api/last-review', async (): Promise<Response<'GET /api/last-review'>> =>
    session.lastReview(),
  );

  app.get('/api/files', async (): Promise<Response<'GET /api/files'>> => session.files());

  app.get('/api/files/diff', async (request): Promise<Response<'GET /api/files/diff'>> => {
    const query = fileDiffQuerySchema.parse(request.query);
    return session.fileDiff(query.changeSet, query.path);
  });

  app.get('/api/blob', async (request): Promise<Response<'GET /api/blob'>> => {
    const query = blobQuerySchema.parse(request.query);
    return session.blob(query.rev, query.path);
  });

  app.get('/api/graph', async (request): Promise<Response<'GET /api/graph'>> => {
    const query = graphQuerySchema.parse(request.query);
    return session.graph(query.changeSet);
  });

  app.get('/api/impact', async (request): Promise<Response<'GET /api/impact'>> =>
    session.impact(impactQuerySchema.parse(request.query)),
  );

  app.get('/api/review', async (): Promise<Response<'GET /api/review'>> => session.review());

  app.post('/api/review/viewed', async (request): Promise<Response<'POST /api/review/viewed'>> =>
    session.setViewed(setViewedSchema.parse(request.body)),
  );

  app.post('/api/review/symbols', async (request): Promise<Response<'POST /api/review/symbols'>> =>
    session.setSymbolChecked(setSymbolCheckedSchema.parse(request.body)),
  );

  app.post('/api/review/refresh', async (): Promise<Response<'POST /api/review/refresh'>> =>
    session.refreshReview(),
  );

  app.get('/api/comments', async (): Promise<Response<'GET /api/comments'>> => session.comments());

  app.post('/api/comments/refresh', async (): Promise<Response<'POST /api/comments/refresh'>> =>
    session.refreshComments(),
  );

  app.post(
    '/api/comments/threads',
    async (request): Promise<Response<'POST /api/comments/threads'>> =>
      session.addThread(addThreadSchema.parse(request.body)),
  );

  app.post(
    '/api/comments/replies',
    async (request): Promise<Response<'POST /api/comments/replies'>> =>
      session.addReply(addReplySchema.parse(request.body)),
  );

  app.post(
    '/api/comments/update',
    async (request): Promise<Response<'POST /api/comments/update'>> => {
      const body = updateCommentSchema.parse(request.body);
      return session.updateComment(body.commentId, body.body);
    },
  );

  app.post(
    '/api/comments/delete',
    async (request): Promise<Response<'POST /api/comments/delete'>> =>
      session.deleteComment(deleteCommentSchema.parse(request.body).commentId),
  );

  app.post(
    '/api/comments/resolve',
    async (request): Promise<Response<'POST /api/comments/resolve'>> =>
      session.setThreadResolved(resolveThreadSchema.parse(request.body)),
  );

  app.post(
    '/api/comments/submit',
    async (request): Promise<Response<'POST /api/comments/submit'>> =>
      session.submitReview(submitReviewSchema.parse(request.body)),
  );

  app.post(
    '/api/comments/pr-comment',
    async (request): Promise<Response<'POST /api/comments/pr-comment'>> =>
      session.postPullRequestComment(pullRequestCommentSchema.parse(request.body)),
  );

  app.post(
    '/api/comments/preview',
    async (request): Promise<Response<'POST /api/comments/preview'>> => ({
      html: await session.renderMarkdown(markdownPreviewSchema.parse(request.body).text),
    }),
  );

  app.get('/api/drafts', async (): Promise<Response<'GET /api/drafts'>> => session.drafts());

  app.put('/api/drafts', async (request): Promise<Response<'PUT /api/drafts'>> => {
    session.putDraft(putDraftSchema.parse(request.body));
    return { ok: true };
  });

  app.delete('/api/drafts', async (request): Promise<Response<'DELETE /api/drafts'>> => {
    session.deleteDraft(deleteDraftQuerySchema.parse(request.query));
    return { ok: true };
  });

  app.get('/api/preferences', async (): Promise<Response<'GET /api/preferences'>> =>
    session.preferences(),
  );

  app.put('/api/preferences', async (request): Promise<Response<'PUT /api/preferences'>> => {
    session.setPreference(putPreferenceSchema.parse(request.body));
    return { ok: true };
  });

  await registerUi(app, options.webRoot);
  return app;
}

async function registerUi(app: FastifyInstance, webRoot: string | undefined): Promise<void> {
  const index = webRoot ? join(webRoot, 'index.html') : null;
  if (webRoot && index && existsSync(index)) {
    await app.register(fastifyStatic, { root: webRoot, index: 'index.html' });
  }
  app.setNotFoundHandler(async (request, reply) => {
    if (request.url.startsWith('/api/') || request.method !== 'GET') {
      return reply
        .code(404)
        .send(apiError('not_found', `no route ${request.method} ${request.url}`));
    }
    if (index && existsSync(index)) return reply.sendFile('index.html');
    return reply
      .type('text/plain')
      .send('graph-review API is running, but the web UI is not built. Run `npm run build`.');
  });
}

function sendError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof ZodError) {
    return reply
      .code(400)
      .send(
        apiError(
          'bad_request',
          error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        ),
      );
  }
  if (error instanceof NotFoundError)
    return reply.code(404).send(apiError('not_found', error.message));
  if (error instanceof BadRequestError)
    return reply.code(400).send(apiError('bad_request', error.message));
  // GitHub refused or failed: report its message as is, e.g. "Can not approve your own pull request".
  if (error instanceof GitHubApiError)
    return reply.code(502).send(apiError('github_error', `GitHub: ${error.message}`));
  if (error instanceof GitError || error instanceof GhError)
    return reply.code(422).send(apiError('git_error', error.message));
  const status = (error as { statusCode?: number }).statusCode ?? 500;
  return reply.code(status).send(apiError('internal_error', (error as Error).message));
}

function apiError(error: string, message: string): ApiError {
  return { error, message };
}
