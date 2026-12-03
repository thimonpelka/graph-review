import type {
  BlobResponse,
  CommitListResponse,
  FileDiffResponse,
  FileListResponse,
  ReviewStateResponse,
  ServerEvent,
  SessionInfo,
} from '@graph-review/core';
import {
  createAnalysisHost,
  createDefaultAnalyzers,
  ProjectIndexer,
} from '@graph-review/analyzers';
import { GitRepository } from '@graph-review/git';
import { createApp, LocalGraphService, ReviewSession } from '@graph-review/server';
import { REVIEW_SCHEMA, Store, UI_STATE_SCHEMA } from '@graph-review/store';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FixtureRepo } from '../../../test-utils/fixture-repo.js';

describe('HTTP API', () => {
  let fixture: FixtureRepo;
  let repo: GitRepository;
  let app: FastifyInstance;
  let session: ReviewSession;
  const sha: Record<string, string> = {};

  const get = async <T>(url: string): Promise<T> => {
    const response = await app.inject({ method: 'GET', url, headers: { host: '127.0.0.1:1234' } });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<T>();
  };
  const post = (url: string, payload: unknown) =>
    app.inject({ method: 'POST', url, payload: payload as object, headers: { host: 'localhost' } });

  beforeAll(async () => {
    fixture = FixtureRepo.create();
    fixture
      .write(
        '.graph-review.yml',
        'tests: ["**/*.check.ts"]\nlayers:\n' +
          '  - { name: core, match: "src/a*.ts", color: "#4c8bf5" }\n' +
          '  - { name: rest, match: "src/**" }\n',
      )
      .write('src/a.ts', 'export const a = 1;\n')
      .write('src/b.ts', 'export const b = 1;\n');
    sha.base = fixture.commit('base');
    fixture.git('checkout', '--quiet', '-b', 'feature');
    sha.one = fixture.write('src/a.ts', 'export const a = 2;\n').commit('one');
    sha.two = fixture.write('src/a.check.ts', 'import { a } from "./a";\n').commit('two');
    sha.three = fixture
      .write('src/b.ts', 'export const b = 2;\n')
      .write('generated/client.ts', '// generated\n')
      .commit('three');
    fixture.git('checkout', '--quiet', 'main');
    sha.main = fixture.write('README.md', '# readme\n').commit('main moves');
    fixture.git('checkout', '--quiet', 'feature');
    fixture.git('merge', '--quiet', '--no-ff', '-m', 'merge main', 'main');
    repo = await GitRepository.open(fixture.root);
    session = await ReviewSession.create(
      repo,
      { kind: 'refs', base: 'main', head: 'feature', mode: 'three-dot' },
      {
        version: 'test',
        remote: 'origin',
        maxBlobBytes: 1024,
        graphs: new LocalGraphService(
          repo,
          new ProjectIndexer(createDefaultAnalyzers(createAnalysisHost({ threads: 0 })), null),
          null,
        ),
        reviewStore: Store.open(':memory:', [REVIEW_SCHEMA, UI_STATE_SCHEMA]),
        viewedClient: null,
        commentsClient: null,
      },
    );
    app = await createApp({ session });
  });

  afterAll(async () => {
    await app.close();
    await repo.dispose();
    fixture.cleanup();
  });

  it('describes the session', async () => {
    const session = await get<SessionInfo>('/api/session');
    expect(session.scope.label).toBe('main...feature');
    expect(session.comparison).toMatchObject({ mode: 'three-dot', isFullScope: true });
    expect(session.comparison.changeSets[0]).toMatchObject({
      fileCount: 4,
      additions: 4,
      deletions: 2,
    });
    expect(session.config).toEqual({
      source: `${session.scope.baseSha}:.graph-review.yml`,
      error: null,
      fallback: false,
      layers: [
        { name: 'core', color: '#4c8bf5' },
        { name: 'rest', color: null },
      ],
    });
  });

  it('lists files with categories from the config', async () => {
    const list = await get<FileListResponse>('/api/files');
    const files = list.changeSets[0]!.files;
    expect(Object.fromEntries(files.map((f) => [f.path, f.category]))).toEqual({
      'generated/client.ts': 'generated',
      'src/a.check.ts': 'test',
      'src/a.ts': 'source',
      'src/b.ts': 'source',
    });
    expect(files[0]).not.toHaveProperty('hunks');
    expect(Object.fromEntries(files.map((f) => [f.path, f.layer]))).toEqual({
      'generated/client.ts': undefined,
      'src/a.check.ts': 'core',
      'src/a.ts': 'core',
      'src/b.ts': 'rest',
    });
  });

  it('hides merges that bring the base in unless asked', async () => {
    const hidden = await get<CommitListResponse>('/api/commits');
    expect(hidden.commits.map((c) => c.subject)).toEqual(['one', 'two', 'three']);
    expect(hidden.hiddenBaseMerges).toBe(1);
    const all = await get<CommitListResponse>('/api/commits?includeBaseMerges=true');
    expect(all.commits).toHaveLength(4);
  });

  it('serves file diffs and blobs', async () => {
    const diff = await get<FileDiffResponse>('/api/files/diff?changeSet=all&path=src%2Fa.ts');
    expect(diff.file.hunks[0]!.lines.map((l) => l.kind)).toEqual(['del', 'add']);
    const blob = await get<BlobResponse>(`/api/blob?rev=${sha.base}&path=src/a.ts`);
    expect(blob).toMatchObject({ exists: true, binary: false, content: 'export const a = 1;\n' });
    const missing = await get<BlobResponse>(`/api/blob?rev=${sha.base}&path=nope`);
    expect(missing.exists).toBe(false);
  });

  it('switches to a non-contiguous commit selection and back', async () => {
    const response = await post('/api/comparison', { kind: 'commits', shas: [sha.three, sha.one] });
    expect(response.statusCode, response.body).toBe(200);
    const session = response.json<SessionInfo>();
    expect(session.comparison).toMatchObject({ mode: 'non-contiguous', isFullScope: false });
    const files = await get<FileListResponse>('/api/files');
    expect(files.changeSets[0]!.files.map((f) => f.path).sort()).toEqual([
      'generated/client.ts',
      'src/a.ts',
      'src/b.ts',
    ]);
    const reset = await post('/api/comparison', { kind: 'scope' });
    expect(reset.json<SessionInfo>().comparison.isFullScope).toBe(true);
  });

  it('rejects invalid input, unknown files and foreign hosts', async () => {
    expect((await post('/api/comparison', { kind: 'commits', shas: [] })).statusCode).toBe(400);
    expect((await post('/api/comparison', { kind: 'commits', shas: ['--all'] })).statusCode).toBe(
      400,
    );
    expect((await post('/api/comparison', { kind: 'commits', shas: ['nope'] })).statusCode).toBe(
      422,
    );
    const notFound = await app.inject({
      url: '/api/files/diff?changeSet=all&path=x',
      headers: { host: 'localhost' },
    });
    expect(notFound.statusCode).toBe(404);
    const foreign = await app.inject({ url: '/api/session', headers: { host: 'evil.example' } });
    expect(foreign.statusCode).toBe(403);
  });

  it('serves and updates local review state', async () => {
    const events: ServerEvent[] = [];
    const stop = session.onReviewEvent((event) => events.push(event));
    const initial = await get<ReviewStateResponse>('/api/review');
    expect(initial.sync).toEqual({
      mode: 'local',
      status: null,
      error: null,
      fetchedAt: null,
      pending: 0,
    });
    expect(Object.values(initial.changeSets[0]!.files).map((f) => f.status)).toEqual(
      Array(4).fill('unreviewed'),
    );

    const marked = await post('/api/review/viewed', {
      changeSet: 'all',
      paths: ['src/a.ts', 'generated/client.ts'],
      viewed: true,
    });
    expect(marked.statusCode, marked.body).toBe(200);
    const state = marked.json<ReviewStateResponse>();
    expect(state.version).toBeGreaterThan(initial.version);
    expect(state.changeSets[0]!.files['src/a.ts']).toMatchObject({
      status: 'viewed',
      syncing: false,
    });
    expect(events.some((e) => e.type === 'review-changed')).toBe(true);
    stop();

    // b.ts changes only in commit three, so a tick in that subset counts for the full scope.
    await post('/api/comparison', { kind: 'commits', shas: [sha.three] });
    await post('/api/review/viewed', { changeSet: 'all', paths: ['src/b.ts'], viewed: true });
    const ticked = await post('/api/review/symbols', {
      changeSet: 'all',
      path: 'src/b.ts',
      symbolId: 'src/b.ts#b',
      checked: true,
    });
    expect(ticked.json<ReviewStateResponse>().changeSets[0]!.files['src/b.ts']).toMatchObject({
      status: 'viewed',
      checkedSymbols: ['src/b.ts#b'],
    });
    await post('/api/comparison', { kind: 'scope' });
    const full = await get<ReviewStateResponse>('/api/review');
    expect(full.changeSets[0]!.files['src/b.ts']!.status).toBe('viewed');

    const unmarked = await post('/api/review/viewed', {
      changeSet: 'all',
      paths: ['src/a.ts'],
      viewed: false,
    });
    expect(unmarked.json<ReviewStateResponse>().changeSets[0]!.files['src/a.ts']!.status).toBe(
      'unreviewed',
    );
    expect((await post('/api/review/refresh', undefined)).statusCode).toBe(200);
  });

  it('rejects invalid review requests', async () => {
    expect(
      (await post('/api/review/viewed', { changeSet: 'all', paths: [], viewed: true })).statusCode,
    ).toBe(400);
    expect(
      (await post('/api/review/viewed', { changeSet: 'all', paths: ['nope'], viewed: true }))
        .statusCode,
    ).toBe(404);
    expect(
      (await post('/api/review/viewed', { changeSet: 'x', paths: ['src/a.ts'], viewed: true }))
        .statusCode,
    ).toBe(404);
  });
});
