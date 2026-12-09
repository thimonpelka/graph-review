import type {
  AddReplyRequest,
  AddThreadRequest,
  BlobQuery,
  CodeReference,
  CommitListQuery,
  ComparisonSpec,
  DeleteCommentRequest,
  DeleteDraftQuery,
  DraftTarget,
  FileDiffQuery,
  GraphQuery,
  LineAnchor,
  MarkdownPreviewRequest,
  PullRequestCommentRequest,
  PutDraftRequest,
  PutPreferenceRequest,
  ResolveThreadRequest,
  SelectComparisonRequest,
  SetSymbolCheckedRequest,
  SetViewedRequest,
  SubmitReviewRequest,
  UpdateCommentRequest,
} from '@graph-review/core';
import { z } from 'zod';
import type { ImpactRequest } from './impact.js';

const revision = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^-\s][^\s]*$/, 'must be a revision, not an option');

export const comparisonSpecSchema: z.ZodType<ComparisonSpec> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pr'), number: z.number().int().positive() }),
  z.object({
    kind: z.literal('refs'),
    base: revision,
    head: revision,
    mode: z.enum(['three-dot', 'two-dot']),
  }),
  z.object({ kind: z.literal('commits'), shas: z.array(revision).min(1).max(1000) }),
]);

export const selectComparisonSchema: z.ZodType<SelectComparisonRequest> = z.discriminatedUnion(
  'kind',
  [
    z.object({ kind: z.literal('scope') }),
    z.object({ kind: z.literal('commits'), shas: z.array(revision).min(1).max(1000) }),
    z.object({ kind: z.literal('spec'), spec: comparisonSpecSchema }),
  ],
);

export const commitListQuerySchema: z.ZodType<CommitListQuery> = z.object({
  includeBaseMerges: z.enum(['true', 'false']).optional(),
});

const repoPath = z.string().min(1).max(4096);

export const fileDiffQuerySchema: z.ZodType<FileDiffQuery> = z.object({
  changeSet: z.string().min(1),
  path: repoPath,
});

export const blobQuerySchema: z.ZodType<BlobQuery> = z.object({ rev: revision, path: repoPath });

export const graphQuerySchema: z.ZodType<GraphQuery> = z.object({ changeSet: z.string().min(1) });

/** A depth of the impact view: an integer ≥ 1 in the query string; absent = config default. */
const impactDepth = z.coerce.number().int().min(1).optional();
const queryFlag = z
  .enum(['true', 'false'])
  .optional()
  .transform((value) => value === 'true');

export const impactQuerySchema: z.ZodType<ImpactRequest> = z.object({
  changeSet: z.string().min(1),
  path: repoPath,
  symbol: z
    .string()
    .min(1)
    .max(8192)
    .optional()
    .transform((value) => value ?? null),
  up: impactDepth,
  down: impactDepth,
  typeUses: queryFlag,
  guesses: queryFlag,
});

export const setViewedSchema: z.ZodType<SetViewedRequest> = z.object({
  changeSet: z.string().min(1),
  paths: z.array(repoPath).min(1).max(10_000),
  viewed: z.boolean(),
});

export const setSymbolCheckedSchema: z.ZodType<SetSymbolCheckedRequest> = z.object({
  changeSet: z.string().min(1),
  path: repoPath,
  symbolId: z.string().min(1).max(8192),
  checked: z.boolean(),
});

const commentBody = z.string().max(65_536);
const nodeId = z.string().min(1).max(256);
const diffSide = z.enum(['LEFT', 'RIGHT']);
const lineNumber = z.number().int().positive();

const lineAnchorSchema: z.ZodType<LineAnchor> = z
  .object({
    side: diffSide,
    line: lineNumber,
    startSide: diffSide.optional(),
    startLine: lineNumber.optional(),
  })
  .refine((a) => a.startSide === undefined || a.startLine !== undefined, {
    message: 'startSide needs startLine',
  });

export const addThreadSchema: z.ZodType<AddThreadRequest> = z.object({
  path: repoPath,
  body: commentBody,
  anchor: lineAnchorSchema.nullable(),
});

export const addReplySchema: z.ZodType<AddReplyRequest> = z.object({
  threadId: nodeId,
  body: commentBody,
});

export const updateCommentSchema: z.ZodType<UpdateCommentRequest> = z.object({
  commentId: nodeId,
  body: commentBody,
});

export const deleteCommentSchema: z.ZodType<DeleteCommentRequest> = z.object({
  commentId: nodeId,
});

export const resolveThreadSchema: z.ZodType<ResolveThreadRequest> = z.object({
  threadId: nodeId,
  resolved: z.boolean(),
});

export const submitReviewSchema: z.ZodType<SubmitReviewRequest> = z.object({
  verdict: z.enum(['COMMENT', 'APPROVE', 'REQUEST_CHANGES']),
  body: commentBody,
});

export const pullRequestCommentSchema: z.ZodType<PullRequestCommentRequest> = z.object({
  body: commentBody,
  reference: z.object({
    changeSet: z.string().min(1),
    path: repoPath,
    side: z.enum(['base', 'head']),
    lines: z
      .object({ start: lineNumber, end: lineNumber })
      .refine((l) => l.start <= l.end, { message: 'start must not exceed end' })
      .optional(),
  }),
});

export const markdownPreviewSchema: z.ZodType<MarkdownPreviewRequest> = z.object({
  text: commentBody,
});

/** Id of a browser window, echoed in change events. */
const origin = z.string().min(1).max(128);
const draftKey = z.string().min(1).max(8192);

const codeReferenceSchema: z.ZodType<CodeReference> = z.object({
  changeSet: z.string().min(1),
  path: repoPath,
  side: z.enum(['base', 'head']),
  lines: z.object({ start: lineNumber, end: lineNumber }).optional(),
});

const draftTargetSchema: z.ZodType<DraftTarget> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('thread'), path: repoPath, anchor: lineAnchorSchema.nullable() }),
  z.object({ kind: z.literal('reply'), path: repoPath, threadId: nodeId }),
  z.object({ kind: z.literal('edit'), path: repoPath, commentId: nodeId }),
  z.object({ kind: z.literal('permalink'), reference: codeReferenceSchema }),
  z.object({ kind: z.literal('summary') }),
]);

export const putDraftSchema: z.ZodType<PutDraftRequest> = z.object({
  draft: z.object({
    key: draftKey,
    target: draftTargetSchema,
    body: commentBody,
    updatedAt: z.number().int().nonnegative(),
  }),
  origin,
});

export const deleteDraftQuerySchema: z.ZodType<DeleteDraftQuery> = z.object({
  key: draftKey,
  origin,
});

export const putPreferenceSchema: z.ZodType<PutPreferenceRequest> = z.object({
  key: z.string().min(1).max(256),
  value: z.json(),
  origin,
});
