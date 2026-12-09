import { z } from 'zod';

const glob = z.string().min(1);
const globs = z.array(glob).default([]);

/**
 * A CSS color (`#4c8bf5`, `teal`, `rgb(…)`, `oklch(…)`), checked loosely: the browser ignores
 * values it cannot parse, so this only keeps out text that could escape a style declaration.
 */
export const cssColorSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[#a-zA-Z0-9(),.%\s/+-]+$/, 'expected a CSS color such as #4c8bf5 or teal');

export const layerSchema = z.strictObject({
  name: z.string().min(1),
  match: z.union([glob, z.array(glob).min(1)]),
  /** Overrides the palette color the layer gets from its position in `layers`. */
  color: cssColorSchema.optional(),
});

/** Bridge entries carry plugin-specific options next to `kind` (e.g. `client` for swagger). */
export const bridgeSchema = z.looseObject({
  kind: z.string().min(1),
});

const positiveInt = z.number().int().min(1);

/** Defaults of the impact view; the toolbar steppers override the depths per impact session. */
export const impactSchema = z
  .strictObject({
    /** Callers depth: symbols that reach the focus through this many steps. */
    upstream: positiveInt.default(1),
    /** Callees depth. */
    downstream: positiveInt.default(1),
    /** Most file cards shown, nearest first. */
    maxFiles: positiveInt.default(150),
  })
  .prefault({});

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
  impact: impactSchema,
});

export type GraphReviewConfig = z.infer<typeof configSchema>;
export type LayerConfig = z.infer<typeof layerSchema>;
export type BridgeConfig = z.infer<typeof bridgeSchema>;
export type ImpactConfig = z.infer<typeof impactSchema>;

export const DEFAULT_CONFIG: GraphReviewConfig = configSchema.parse({});
