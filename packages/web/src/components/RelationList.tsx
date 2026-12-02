import type { EdgeConfidence, EdgeKind } from '@graph-review/core';

export interface RelationItem {
  key: string;
  path: string;
  symbolId: string;
  label: string;
  file: string;
  kind: EdgeKind;
  confidence: EdgeConfidence;
}

export interface Relations {
  calls: RelationItem[];
  calledBy: RelationItem[];
}

/** "calls →" / "called by ←" lists; choosing an entry selects it and pans the graph. */
export function RelationList({
  relations,
  onNavigate,
}: {
  relations: Relations;
  onNavigate(path: string, symbolId: string): void;
}) {
  if (relations.calls.length === 0 && relations.calledBy.length === 0) return null;
  return (
    <div className="relations">
      <RelationColumn title="called by ←" items={relations.calledBy} onNavigate={onNavigate} />
      <RelationColumn title="calls →" items={relations.calls} onNavigate={onNavigate} />
    </div>
  );
}

function RelationColumn({
  title,
  items,
  onNavigate,
}: {
  title: string;
  items: RelationItem[];
  onNavigate(path: string, symbolId: string): void;
}) {
  return (
    <section className="relations__column">
      <h4>
        {title} <span className="muted">{items.length}</span>
      </h4>
      <ul>
        {items.map((item) => (
          <li key={item.key}>
            <button
              type="button"
              className={`relation relation--${item.confidence} relation--${item.kind}`}
              title={`${item.path} (${item.kind}, ${item.confidence})`}
              onClick={() => onNavigate(item.path, item.symbolId)}
            >
              <span className="relation__symbol">{item.label}</span>
              <span className="relation__file">{item.file}</span>
            </button>
          </li>
        ))}
        {items.length === 0 && <li className="muted">none</li>}
      </ul>
    </section>
  );
}
