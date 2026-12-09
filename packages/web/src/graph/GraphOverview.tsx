import type { GraphProgress } from '@graph-review/core/protocol';
import { ReactFlowProvider } from '@xyflow/react';
import { useState } from 'react';
import type { LoadedGraph } from '../api/useGraph.js';
import { layerStyle, useLayers } from '../lib/layers.js';
import {
  GraphCanvas,
  viewportMemory,
  type GraphFocus,
  type GraphSelection,
} from './GraphCanvas.js';
import { ImpactToolbar, ImpactView, type ImpactMode } from './ImpactView.js';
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
  /** The impact view (toggle, toolbar, graph); null hides the toggle. */
  impact: ImpactMode | null;
}

/** "Impact" toggle (i) next to "Layers". */
function ImpactToggle({ impact }: { impact: ImpactMode }) {
  return (
    <button
      type="button"
      className="graph-tools__toggle"
      aria-pressed={impact.active}
      disabled={!impact.active && !impact.canEnter}
      title={
        impact.active
          ? 'Back to the review graph (i or Esc)'
          : 'Show what the selected file or symbol affects: callers left, callees right, across the whole repository (i)'
      }
      onClick={impact.onToggle}
    >
      Impact
    </button>
  );
}

/** "Layers" toggle (L) with the layer colors in column order; hidden without layers. */
function LayerLegend() {
  const layers = useLayers();
  if (layers.layers.length === 0) return null;
  return (
    <div className="graph-layers" aria-label="Layers">
      <button
        type="button"
        className="graph-tools__toggle"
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
  const { model, loaded, progress, error } = props;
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
  return <LoadedOverview {...props} model={model} loaded={loaded} />;
}

function LoadedOverview(props: GraphOverviewProps & { model: GraphModel; loaded: LoadedGraph }) {
  const { model, loaded, stale, impact, ...canvasProps } = props;
  // The review graph's viewport survives a trip to the impact view (its canvas remounts).
  const [memory] = useState(viewportMemory);
  const { stats, warnings } = loaded;
  const impactActive = !!impact?.active;
  const meta = impactActive ? (impact.state.data?.meta ?? null) : null;
  return (
    <div className={`graph-overview${impactActive ? ' graph-overview--impact' : ''}`}>
      {impactActive ? (
        <ImpactView
          impact={impact}
          selection={props.selection}
          focus={props.focus}
          theme={props.theme}
          reviewed={props.reviewed}
          review={props.review}
          onOrder={props.onOrder}
          onSelect={props.onSelect}
          onNavigate={props.onNavigate}
        />
      ) : (
        <ReactFlowProvider>
          <GraphCanvas {...canvasProps} model={model} viewportMemory={memory} />
        </ReactFlowProvider>
      )}
      <div className="graph-toolbar">
        <div className="graph-tools">
          {impact && <ImpactToggle impact={impact} />}
          <LayerLegend />
        </div>
        {impactActive && <ImpactToolbar impact={impact} />}
      </div>
      <div className="graph-legend" aria-label="Legend">
        <span className="legend legend--exact">exact</span>
        <span className="legend legend--likely">likely / guess</span>
        <span className="legend legend--bridge">bridge</span>
        <span className="legend legend--weak">type use (selected)</span>
        <span className="muted" title={warnings.join('\n')}>
          {meta ? (
            <>
              impact: {meta.shown} of {meta.total} files · {meta.tests} tests · ↑{meta.up} ↓
              {meta.down}
            </>
          ) : stale ? (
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
