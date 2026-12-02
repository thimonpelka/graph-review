import type {
  BlobQuery,
  CommitListQuery,
  ComparisonSpec,
  FileDiffQuery,
  GraphQuery,
  SelectComparisonRequest,
  SetSymbolCheckedRequest,
  SetViewedRequest,
} from '@review-tool/core';
import { z } from 'zod';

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
