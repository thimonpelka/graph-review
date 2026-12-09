import {
  decodeGraph,
  type ImpactMeta,
  type ImpactQuery,
  type ImpactResponse,
  type ReviewGraph,
} from '@graph-review/core/protocol';
import { useEffect, useState } from 'react';
import { queryKey } from '../graph/impact.js';
import { api } from './client.js';

/**
 * `GET /api/impact`. The server waits while the review graph builds; it answers 400 for a bad
 * depth and 404 for an unknown path or symbol, both with a readable `message`.
 */
export function fetchImpact(query: ImpactQuery): Promise<ImpactResponse> {
  return api('GET /api/impact', { query });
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
