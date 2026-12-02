import type {
  FileListResponse,
  SelectComparisonRequest,
  SessionInfo,
} from '@graph-review/core/protocol';
import { useCallback, useEffect, useState } from 'react';
import { api } from './client.js';
import { subscribeToEvents } from './events.js';

export interface ReviewSessionState {
  session: SessionInfo | null;
  files: FileListResponse | null;
  loading: boolean;
  error: string | null;
  select(request: SelectComparisonRequest): Promise<void>;
  /** Resolves the comparison again (new commits); the page keeps its state. */
  reload(): Promise<void>;
}

/** Session + file list, kept in sync with server push events. */
export function useReviewSession(): ReviewSessionState {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [files, setFiles] = useState<FileListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (info: SessionInfo) => {
    try {
      const list = await api('GET /api/files');
      setSession(info);
      setFiles(list);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    api('GET /api/session').then(load, (e: Error) => {
      setError(e.message);
      setLoading(false);
    });
    return subscribeToEvents((event) => {
      if (event.type === 'session-changed') void load(event.session);
      if (event.type === 'error') setError(event.message);
    });
  }, [load]);

  const run = useCallback(
    async (request: () => Promise<SessionInfo>) => {
      setLoading(true);
      try {
        await load(await request());
      } catch (e) {
        setError((e as Error).message);
        setLoading(false);
      }
    },
    [load],
  );
  const select = useCallback(
    (request: SelectComparisonRequest) => run(() => api('POST /api/comparison', { body: request })),
    [run],
  );
  const reload = useCallback(() => run(() => api('POST /api/reload')), [run]);

  return { session, files, loading, error, select, reload };
}
