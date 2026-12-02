import {
  decodeGraph,
  type GraphProgress,
  type GraphStats,
  type ReviewGraph,
} from '@graph-review/core/protocol';
import { useEffect, useState } from 'react';
import { api } from './client.js';
import { subscribeToEvents } from './events.js';

export interface LoadedGraph {
  graph: ReviewGraph;
  stats: GraphStats;
  warnings: string[];
}

export interface GraphState {
  data: LoadedGraph | null;
  /** `data` is the change set's previous graph, shown while the current one is computed. */
  stale: boolean;
  progress: GraphProgress | null;
  error: string | null;
}

interface Stored {
  key: string | null;
  changeSetId: string | null;
  data: LoadedGraph | null;
  error: string | null;
}

/**
 * The call graph of a change set. The server computes it in the background; progress
 * arrives as push events while the request is pending. `revision` changes refetch; until the
 * new graph arrives the previous one of the same change set stays visible (reload in place).
 */
export function useGraph(changeSetId: string | null, revision: string | null): GraphState {
  const [state, setState] = useState<Stored>({
    key: null,
    changeSetId: null,
    data: null,
    error: null,
  });
  const [progress, setProgress] = useState<{ key: string; progress: GraphProgress } | null>(null);
  const key = changeSetId && revision ? `${revision}:${changeSetId}` : null;

  useEffect(() => {
    if (!key || !changeSetId) return undefined;
    let cancelled = false;
    const unsubscribe = subscribeToEvents((event) => {
      if (event.type !== 'graph-progress' || event.progress.changeSetId !== changeSetId) return;
      setProgress({ key, progress: event.progress });
    });
    api('GET /api/graph', { query: { changeSet: changeSetId } }).then(
      (response) => {
        if (cancelled) return;
        const data = {
          graph: decodeGraph(response.graph),
          stats: response.stats,
          warnings: response.warnings,
        };
        setState({ key, changeSetId, data, error: null });
      },
      (error: Error) =>
        !cancelled && setState({ key, changeSetId, data: null, error: error.message }),
    );
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [key, changeSetId]);

  if (state.key === key)
    return { data: state.data, stale: false, progress: null, error: state.error };
  const previous = state.changeSetId === changeSetId ? state.data : null;
  return {
    data: previous,
    stale: previous !== null,
    progress: progress?.key === key ? progress.progress : null,
    error: null,
  };
}
