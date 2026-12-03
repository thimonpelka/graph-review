import type { GraphProgress } from '@graph-review/core/protocol';
import { ReactFlowProvider } from '@xyflow/react';
import type { LoadedGraph } from '../api/useGraph.js';
import { layerStyle, useLayers } from '../lib/layers.js';
import { GraphCanvas, type GraphFocus, type GraphSelection } from './GraphCanvas.js';
import type { GraphModel } from './model.js';
import type { GraphReview } from './nodes.js';

export interface GraphOverviewProps {
  model: GraphModel | null;
  loaded: LoadedGraph | null;
  /** `loaded` is outdated; a new graph is being computed (e.g. after a reload). */
  stale: boolean;
  /** Changes when the view should fit the graph again (another comparison). */
  fitKey: string;
  progress: GraphProgress | null;
  error: string | null;
  selection: GraphSelection | null;
  focus: GraphFocus | null;
  theme: 'light' | 'dark';
  reviewed: ReadonlySet<string>;
  review: GraphReview | null;
  onOrder(cards: string[][]): void;
  onSelect(path: string, symbolId: string | null): void;
  onNavigate(path: string, symbolId: string | null): void;
}

/** "Layers" toggle (L) with the layer colors in column order; hidden without layers. */
function LayerLegend() {
  const layers = useLayers();
  if (layers.layers.length === 0) return null;
  return (
    <div className="graph-layers" aria-label="Layers">
      <button
        type="button"
        className="graph-layers__toggle"
        aria-pressed={layers.enabled}
        title={layers.enabled ? 'Hide layer colors (L)' : 'Color the configured layers (L)'}
        onClick={layers.toggle}
      >
        Layers
      </button>
      {layers.enabled &&
        layers.layers.map((layer) => (
          <span
            key={layer.name}
            className="layer-chip"
            style={layerStyle(layers.colorOf(layer.name))}
          >
            {layer.name}
          </span>
        ))}
    </div>
  );
}

const PHASE_LABELS: Record<GraphProgress['phase'], string> = {
  listing: 'Listing files',
  parsing: 'Parsing',
  resolving: 'Resolving references',
  building: 'Building graph',
};

export function GraphOverview(props: GraphOverviewProps) {
  const { model, loaded, stale, progress, error } = props;
  if (error) return <div className="notice notice--error">Graph failed: {error}</div>;
  if (!model || !loaded) {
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
  const { stats, warnings } = loaded;
  return (
    <div className="graph-overview">
      <ReactFlowProvider>
        <GraphCanvas {...props} model={model} />
      </ReactFlowProvider>
      <LayerLegend />
      <div className="graph-legend" aria-label="Legend">
        <span className="legend legend--exact">exact</span>
        <span className="legend legend--likely">likely / guess</span>
        <span className="legend legend--bridge">bridge</span>
        <span className="legend legend--weak">type use (selected)</span>
        <span className="muted" title={warnings.join('\n')}>
          {stale ? (
            'Updating graph…'
          ) : (
            <>
              {stats.indexedFiles} files · {stats.parsedFiles} parsed ·{' '}
              {(stats.durationMs / 1000).toFixed(1)} s{stats.cached ? ' (cached)' : ''}
              {warnings.length > 0 ? ` · ${warnings.length} warnings` : ''}
            </>
          )}
        </span>
      </div>
    </div>
  );
}
