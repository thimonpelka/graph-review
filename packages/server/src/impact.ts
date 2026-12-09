import type { ImpactConfig } from '@graph-review/config';
import type { ImpactIndex, ImpactResponse } from '@graph-review/core';
import { computeImpact, encodeGraph, seedsFor } from '@graph-review/core';
import { NotFoundError } from './errors.js';

/** A validated `GET /api/impact` query; absent depths take the config defaults. */
export interface ImpactRequest {
  changeSet: string;
  path: string;
  symbol: string | null;
  up?: number | undefined;
  down?: number | undefined;
  typeUses: boolean;
  guesses: boolean;
}

/**
 * Runs the impact traversal for one request on the decoded index of its change set. Throws a
 * {@link NotFoundError} when the index knows neither the path nor (when given) the symbol in it.
 */
export function impactResponse(
  index: ImpactIndex,
  request: ImpactRequest,
  defaults: ImpactConfig,
): ImpactResponse {
  const seeds = seedsFor(index, request.path, request.symbol);
  if (!seeds) {
    throw new NotFoundError(
      request.symbol === null
        ? `file ${request.path} is not known at the head revision`
        : `symbol ${request.symbol} is not declared in ${request.path}`,
    );
  }
  const { graph, meta } = computeImpact(index, seeds, {
    up: request.up ?? defaults.upstream,
    down: request.down ?? defaults.downstream,
    typeUses: request.typeUses,
    guesses: request.guesses,
    maxFiles: defaults.maxFiles,
  });
  return { changeSetId: request.changeSet, graph: encodeGraph(graph), impact: meta };
}
