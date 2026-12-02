import type { GraphProgress, GraphResponse } from '@review-tool/core/protocol';
import { ReactFlowProvider } from '@xyflow/react';
import { GraphCanvas, type GraphFocus, type GraphSelection } from './GraphCanvas.js';
import type { GraphModel } from './model.js';
import type { GraphReview } from './nodes.js';

export interface GraphOverviewProps {
  model: GraphModel | null;
  response: GraphResponse | null;
  progress: GraphProgress | null;
  error: string | null;
  selection: GraphSelection | null;
  focus: GraphFocus | null;
  theme: 'light' | 'dark';
  reviewed: ReadonlySet<string>;
  review: GraphReview | null;
  onOrder(paths: string[]): void;
  onSelect(path: string, symbolId: string | null): void;
  onNavigate(path: string, symbolId: string | null): void;
}

const PHASE_LABELS: Record<GraphProgress['phase'], string> = {
  listing: 'Listing files',
  parsing: 'Parsing',
  resolving: 'Resolving references',
  building: 'Building graph',
};

export function GraphOverview(props: GraphOverviewProps) {
  const { model, response, progress, error } = props;
  if (error) return <div className="notice notice--error">Graph failed: {error}</div>;
  if (!model || !response) {
    const percent =
      progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : null;
    return (
      <div className="graph-status">
        <div>{progress ? PHASE_LABELS[progress.phase] : 'Indexing'}…</div>
        {progress?.phase === 'parsing' && (
          <>
            <progress max={progress.total || 1} value={progress.done} />
            <div className="muted">
              {progress.done} / {progress.total} files{percent !== null ? ` (${percent}%)` : ''}
            </div>
          </>
        )}
      </div>
    );
  }
  const { stats } = response;
  return (
    <div className="graph-overview">
      <ReactFlowProvider>
        <GraphCanvas {...props} model={model} />
      </ReactFlowProvider>
      <div className="graph-legend" aria-label="Legend">
        <span className="legend legend--exact">exact</span>
        <span className="legend legend--likely">likely / guess</span>
        <span className="legend legend--bridge">bridge</span>
        <span className="legend legend--weak">type use (selected)</span>
        <span className="muted" title={response.warnings.join('\n')}>
          {stats.indexedFiles} files · {stats.parsedFiles} parsed ·{' '}
          {(stats.durationMs / 1000).toFixed(1)} s
          {response.warnings.length > 0 ? ` · ${response.warnings.length} warnings` : ''}
        </span>
      </div>
    </div>
  );
}
