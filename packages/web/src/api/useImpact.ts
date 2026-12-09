import {
  decodeGraph,
  type ApiError,
  type ImpactMeta,
  type ImpactQuery,
  type ImpactResponse,
  type ReviewGraph,
} from '@graph-review/core/protocol';
import { useEffect, useState } from 'react';
import { queryKey } from '../graph/impact.js';
import { ApiRequestError } from './client.js';
import { impactFixtureResponse } from './impact-fixture.js';

/**
 * TEMPORARY (M7 WP3): answer impact queries from `impact-fixture.ts` instead of the server
 * until WP4 wires the real `GET /api/impact` (built in WP2). WP4: delete this switch, its branch
 * in {@link fetchImpact} and the fixture import, and call `api('GET /api/impact', { query })`
 * once the endpoint is declared in the protocol's `ApiEndpoints`.
 */
export const USE_IMPACT_FIXTURE = true;

/** `GET /api/impact` (same error convention as the typed `api` client). */
export async function fetchImpact(query: ImpactQuery): Promise<ImpactResponse> {
  if (USE_IMPACT_FIXTURE) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    return impactFixtureResponse(query);
  }
  const response = await fetch(
    `/api/impact?${new URLSearchParams(query as unknown as Record<string, string>)}`,
  );
  const payload: unknown = await response.json();
  if (!response.ok) {
    const error = payload as ApiError;
    throw new ApiRequestError(error.message, response.status, error.error);
  }
  return payload as ImpactResponse;
}

export interface LoadedImpact {
  /** Key of the query this answers (see `queryKey`). */
  key: string;
  graph: ReviewGraph;
  meta: ImpactMeta;
}

export interface ImpactState {
  /** The latest impact graph; while `loading`, the previous one stays shown. */
  data: LoadedImpact | null;
  loading: boolean;
  error: string | null;
}

interface Stored {
  key: string | null;
  reload: unknown;
  data: LoadedImpact | null;
  error: string | null;
}

/**
 * The impact graph for `query` (null: impact view off). Refetches when the query (focus,
 * depths, toggles) changes and when `reload` changes, e.g. after the review graph was rebuilt.
 * Until the new answer arrives the previous graph stays visible.
 */
export function useImpact(query: ImpactQuery | null, reload: unknown): ImpactState {
  const [state, setState] = useState<Stored>({ key: null, reload: null, data: null, error: null });
  const key = query ? queryKey(query) : null;

  useEffect(() => {
    if (!key || !query) return undefined;
    let cancelled = false;
    fetchImpact(query).then(
      (response) => {
        if (cancelled) return;
        const data = { key, graph: decodeGraph(response.graph), meta: response.impact };
        setState({ key, reload, data, error: null });
      },
      (error: Error) =>
        !cancelled && setState((previous) => ({ ...previous, key, reload, error: error.message })),
    );
    return () => {
      cancelled = true;
    };
    // `query` is described completely by `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, reload]);

  if (!key) return { data: null, loading: false, error: null };
  const current = state.key === key && state.reload === reload;
  return {
    data: state.data,
    loading: !current,
    error: current ? state.error : null,
  };
}
