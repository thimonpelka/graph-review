import { z } from 'zod';

const glob = z.string().min(1);
const globs = z.array(glob).default([]);

export const layerSchema = z.strictObject({
  name: z.string().min(1),
  match: z.union([glob, z.array(glob).min(1)]),
});

/** Bridge entries carry plugin-specific options next to `kind` (e.g. `client` for swagger). */
export const bridgeSchema = z.looseObject({
  kind: z.string().min(1),
});

export const configSchema = z.strictObject({
  /** Merge the built-in generated/test patterns with the configured ones. */
  useDefaultPatterns: z.boolean().default(true),
  generated: globs,
  tests: globs,
  entryPoints: globs,
  layers: z.array(layerSchema).default([]),
  bridges: z.array(bridgeSchema).default([]),
  collapseThreshold: z.number().int().min(1).default(3),
  /** Most unchanged files on a call path between two changed files for it to be shown. */
  contextDepth: z.number().int().min(0).max(20).default(6),
});

export type GraphReviewConfig = z.infer<typeof configSchema>;
export type LayerConfig = z.infer<typeof layerSchema>;
export type BridgeConfig = z.infer<typeof bridgeSchema>;

export const DEFAULT_CONFIG: GraphReviewConfig = configSchema.parse({});
