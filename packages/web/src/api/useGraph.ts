import type { GraphProgress, GraphResponse } from '@review-tool/core/protocol';
import { useEffect, useState } from 'react';
import { api } from './client.js';
import { subscribeToEvents } from './events.js';

export interface GraphState {
  data: GraphResponse | null;
  progress: GraphProgress | null;
  error: string | null;
}

/**
 * The call graph of a change set. The server computes it in the background; progress
 * arrives as push events while the request is pending. `revision` changes refetch.
 */
export function useGraph(changeSetId: string | null, revision: string | null): GraphState {
  const [state, setState] = useState<GraphState & { key: string | null }>({
    key: null,
    data: null,
    progress: null,
    error: null,
  });
  const key = changeSetId && revision ? `${revision}:${changeSetId}` : null;

  useEffect(() => {
    if (!key || !changeSetId) return undefined;
    let cancelled = false;
    const unsubscribe = subscribeToEvents((event) => {
      if (event.type !== 'graph-progress' || event.progress.changeSetId !== changeSetId) return;
      setState((prev) =>
        prev.key === key && !prev.data ? { ...prev, progress: event.progress } : prev,
      );
    });
    api('GET /api/graph', { query: { changeSet: changeSetId } }).then(
      (data) => !cancelled && setState({ key, data, progress: null, error: null }),
      (error: Error) =>
        !cancelled && setState({ key, data: null, progress: null, error: error.message }),
    );
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [key, changeSetId]);

  return state.key === key
    ? { data: state.data, progress: state.progress, error: state.error }
    : { data: null, progress: null, error: null };
}
