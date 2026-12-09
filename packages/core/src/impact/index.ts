export {
  decodeImpactIndex,
  encodeImpactIndex,
  IMPACT_CONFIDENCES,
  IMPACT_EDGE_KINDS,
  IMPACT_INDEX_FORMAT,
  ImpactIndex,
  type ImpactFile,
  type ImpactIndexInput,
  type WireImpactIndex,
} from './impact-index.js';
export { seedsFor, type ImpactSeeds } from './seeds.js';
export {
  computeImpact,
  FALLBACK_NOTE,
  MAX_FREE_HOPS,
  type ImpactOptions,
  type ImpactResult,
} from './traverse.js';
