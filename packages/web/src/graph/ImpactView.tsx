import { ReactFlowProvider } from '@xyflow/react';
import type { ImpactState } from '../api/useImpact.js';
import { GraphCanvas, type GraphFocus, type GraphSelection } from './GraphCanvas.js';
import { truncationText, type ImpactToggles } from './impact.js';
import type { GraphModel } from './model.js';
import type { GraphReview } from './nodes.js';

/** What the graph pane needs to show the impact view and its toolbar. */
export interface ImpactMode {
  /** The impact view replaces the review graph. */
  active: boolean;
  /** Enter / leave (`i`); entering needs a selected file. */
  onToggle(): void;
  canEnter: boolean;
  state: ImpactState;
  /** Model of the impact graph shown (the latest response). */
  model: GraphModel | null;
  /** `OrderService.cs › PlaceOrder()`. */
  label: string;
  /** Depths shown in the steppers: the session's override, else the response's. */
  up: number | null;
  down: number | null;
  toggles: ImpactToggles;
  onDepth(direction: 'up' | 'down', delta: number): void;
  onToggleOption(option: keyof ImpactToggles): void;
  onRefocus(path: string, symbolId: string | null): void;
}

function Stepper({
  label,
  arrow,
  value,
  keys,
  onStep,
}: {
  label: string;
  arrow: string;
  value: number | null;
  keys: [string, string];
  onStep(delta: number): void;
}) {
  return (
    <span className="impact-stepper" role="group" aria-label={`${label} depth`}>
      <span className="impact-stepper__label">
        {arrow} {label}
      </span>
      <button
        type="button"
        disabled={value !== null && value <= 1}
        title={`Fewer ${label} levels (${keys[0]})`}
        onClick={() => onStep(-1)}
      >
        −
      </button>
      <span className="impact-stepper__value" aria-live="polite">
        {value ?? '…'}
      </span>
      <button type="button" title={`More ${label} levels (${keys[1]})`} onClick={() => onStep(1)}>
        +
      </button>
    </span>
  );
}

/** The impact view's part of the graph toolbar: focus, depths, toggles and notices. */
export function ImpactToolbar({ impact }: { impact: ImpactMode }) {
  const meta = impact.state.data?.meta ?? null;
  const truncated = meta ? truncationText(meta) : null;
  return (
    <div className="impact-bar" aria-label="Impact view">
      <div className="impact-bar__row">
        <span className="impact-bar__focus" title="Focus of the impact view (Enter re-focuses)">
          Impact: <strong>{impact.label}</strong>
        </span>
        <Stepper
          label="callers"
          arrow="↑"
          value={impact.up}
          keys={['[', ']']}
          onStep={(delta) => impact.onDepth('up', delta)}
        />
        <Stepper
          label="callees"
          arrow="↓"
          value={impact.down}
          keys={['{', '}']}
          onStep={(delta) => impact.onDepth('down', delta)}
        />
        <button
          type="button"
          className="impact-toggle"
          aria-pressed={impact.toggles.typeUses}
          title="Also follow type uses (references, inheritance)"
          onClick={() => impact.onToggleOption('typeUses')}
        >
          Type uses
        </button>
        <button
          type="button"
          className="impact-toggle"
          aria-pressed={impact.toggles.guesses}
          title="Also follow edges resolved by name only (guesses)"
          onClick={() => impact.onToggleOption('guesses')}
        >
          Guesses
        </button>
        {impact.state.loading && <span className="muted">Updating…</span>}
      </div>
      {impact.state.error && (
        <div className="impact-bar__note impact-bar__note--error" role="alert">
          Impact failed: {impact.state.error}
        </div>
      )}
      {truncated && (
        <div className="impact-bar__note impact-bar__note--warning" role="status">
          {truncated}. Lower the depths or re-focus on a card to see the rest.
        </div>
      )}
      {meta?.fallback && (
        <div className="impact-bar__note" role="status">
          {meta.note ?? 'no changed symbols, showing whole file'}
        </div>
      )}
    </div>
  );
}

export interface ImpactViewProps {
  impact: ImpactMode;
  selection: GraphSelection | null;
  focus: GraphFocus | null;
  theme: 'light' | 'dark';
  reviewed: ReadonlySet<string>;
  review: GraphReview | null;
  onOrder(cards: string[][]): void;
  onSelect(path: string, symbolId: string | null): void;
  onNavigate(path: string, symbolId: string | null): void;
}

/** The impact graph in place of the review graph: same canvas, cards and layout. */
export function ImpactView(props: ImpactViewProps) {
  const { impact } = props;
  const data = impact.state.data;
  if (!data || !impact.model) {
    return (
      <div className="graph-status">
        {impact.state.error ? (
          <div className="notice notice--error">Impact failed: {impact.state.error}</div>
        ) : (
          <div>Computing impact…</div>
        )}
      </div>
    );
  }
  const focus = data.meta.focus;
  return (
    <ReactFlowProvider>
      <GraphCanvas
        model={impact.model}
        impact={data.meta}
        // A new focus fits the view again; depth and toggle changes keep it.
        fitKey={`impact:${focus.path}#${focus.symbolId ?? ''}`}
        selection={props.selection}
        focus={props.focus}
        theme={props.theme}
        reviewed={props.reviewed}
        review={props.review}
        onOrder={props.onOrder}
        onSelect={props.onSelect}
        onNavigate={props.onNavigate}
        onRefocus={impact.onRefocus}
      />
    </ReactFlowProvider>
  );
}
