import type { SymbolKind } from '@graph-review/core';
import type { FileCommentCounts } from '@graph-review/core/comments';
import type { FileReview } from '@graph-review/core/protocol';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { createContext, memo, useContext } from 'react';
import { CommentBadge } from '../components/comments/CommentBadge.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { ChangedBadge, ViewedBox } from '../components/ViewedBox.js';
import { layerStyle, useLayers } from '../lib/layers.js';
import { distanceBadge } from './impact.js';
import {
  CARD,
  HEADER_HANDLE,
  inHandle,
  outHandle,
  rowOffset,
  type ChainCard,
  type FileCard,
} from './model.js';

export interface GraphActions {
  select(path: string, symbolId: string | null): void;
  toggleChain(id: string): void;
  toggleFile(path: string): void;
  /** Highlights the call chains through a symbol (null clears). */
  trace(symbolId: string | null): void;
  /** Impact view only: centre the view on a card / symbol (double-click, stubs). */
  refocus?(path: string, symbolId: string | null): void;
}

export const GraphActionsContext = createContext<GraphActions | null>(null);

/** Review state of the graph's change set; separate from the layout so ticks do not relayout. */
export interface GraphReview {
  files: Readonly<Record<string, FileReview>>;
  /** Open threads and the viewer's drafts per path. */
  comments: ReadonlyMap<string, FileCommentCounts>;
  setViewed(paths: readonly string[], viewed: boolean): void;
  setSymbolChecked(path: string, symbolId: string, checked: boolean): void;
}

export const GraphReviewContext = createContext<GraphReview | null>(null);

function useGraphActions(): GraphActions {
  const actions = useContext(GraphActionsContext);
  if (!actions) throw new Error('graph nodes need GraphActionsContext');
  return actions;
}

export type FileFlowNode = Node<{ card: FileCard; selectedSymbol: string | null }, 'file'>;
export type ChainFlowNode = Node<{ card: ChainCard }, 'chain'>;
export type FrameFlowNode = Node<
  { label: string; width: number; height: number; group: string; paths: string[] },
  'frame'
>;

const KIND_LABELS: Record<SymbolKind, string> = {
  module: 'mod',
  namespace: 'ns',
  class: 'C',
  interface: 'I',
  struct: 'S',
  record: 'R',
  enum: 'E',
  type: 'T',
  method: 'M',
  constructor: 'new',
  property: 'P',
  field: 'F',
  function: 'ƒ',
  component: '⚛',
  hook: 'use',
  endpoint: 'api',
  variable: 'v',
};

function splitPath(path: string): { name: string; dir: string } {
  const slash = path.lastIndexOf('/');
  return { name: path.slice(slash + 1), dir: slash >= 0 ? path.slice(0, slash) : '' };
}

const hiddenHandle = { opacity: 0, width: 6, height: 6, minWidth: 0, minHeight: 0 } as const;

export const FileCardNode = memo(function FileCardNode({
  data,
  selected,
}: NodeProps<FileFlowNode>) {
  const { card, selectedSymbol } = data;
  const { node } = card;
  const actions = useGraphActions();
  const review = useContext(GraphReviewContext);
  const fileReview = node.changed ? (review?.files[node.path] ?? null) : null;
  const checked = new Set(fileReview?.checkedSymbols);
  const { name, dir } = splitPath(node.path);
  const impact = card.impact;
  const preview = impact?.passThrough ? [] : node.preview.slice(0, CARD.previewLines);
  const layerColor = useLayers().colorOf(node.layer);
  const badge = impact ? distanceBadge(impact) : null;
  const refocus = actions.refocus;
  const classes = [
    'card',
    `card--${node.group}`,
    node.changed ? 'card--changed' : 'card--context',
    node.category === 'generated' ? 'card--generated' : '',
    card.reviewed ? 'card--reviewed' : '',
    layerColor ? 'card--layered' : '',
    layerColor && impact ? 'card--haloed' : '',
    impact?.direction === 'focus' ? 'card--focus' : '',
    impact?.passThrough ? 'card--pass' : '',
    selected ? 'is-selected' : '',
  ];
  return (
    <div
      className={classes.join(' ')}
      style={{ ...layerStyle(layerColor), width: card.width, height: card.height }}
    >
      {[null, ...card.rows.map((r) => r.symbol.id)].map((symbolId) => {
        const top = rowOffset(card, symbolId);
        return (
          <span key={symbolId ?? HEADER_HANDLE}>
            <Handle
              type="target"
              position={Position.Left}
              id={symbolId ? inHandle(symbolId) : HEADER_HANDLE}
              isConnectable={false}
              style={{ ...hiddenHandle, top }}
            />
            <Handle
              type="source"
              position={Position.Right}
              id={symbolId ? outHandle(symbolId) : HEADER_HANDLE}
              isConnectable={false}
              style={{ ...hiddenHandle, top }}
            />
          </span>
        );
      })}
      <header
        className="card__header"
        title={refocus ? `${node.path}\nDouble-click to centre the impact view here` : node.path}
        onClick={(event) => {
          event.stopPropagation();
          actions.select(node.path, null);
        }}
        onDoubleClick={
          refocus
            ? (event) => {
                event.stopPropagation();
                refocus(node.path, null);
              }
            : undefined
        }
      >
        <div className="card__title">
          {badge && (
            <span
              className={`card__distance card__distance--${impact?.direction}`}
              title={
                impact?.direction === 'up'
                  ? `Caller, ${badge.slice(1)} step(s) from the focus`
                  : `Callee, ${badge.slice(1)} step(s) from the focus`
              }
            >
              {badge}
            </span>
          )}
          {node.status ? (
            <StatusBadge status={node.status} />
          ) : (
            <span className="card__context">ctx</span>
          )}
          <span className="card__name">{name}</span>
          {fileReview?.status === 'changed-since-viewed' && <ChangedBadge />}
          {node.changed && <CommentBadge counts={review?.comments.get(node.path)} />}
          {node.changed && (
            <span className="card__stats">
              <span className="add">+{node.additions}</span>{' '}
              <span className="del">−{node.deletions}</span>
            </span>
          )}
          {fileReview && review && (
            <ViewedBox
              review={fileReview}
              onChange={(viewed) => review.setViewed([node.path], viewed)}
            />
          )}
        </div>
        {!card.reviewed && (
          <div className="card__path">
            {node.layer && <span className="card__layer">{node.layer}</span>}
            {dir}
          </div>
        )}
      </header>
      <ul className="card__rows">
        {card.rows.map(({ symbol, change, depth }) => (
          <li
            key={symbol.id}
            data-symbol={symbol.id}
            className={[
              'card__row',
              change ? `is-${change.status}` : 'is-unchanged',
              selectedSymbol === symbol.id ? 'is-selected' : '',
              checked.has(symbol.id) ? 'is-checked' : '',
            ].join(' ')}
            style={{ paddingLeft: 8 + depth * 12 }}
            title={symbol.signature ?? symbol.qualifiedName}
            onClick={(event) => {
              event.stopPropagation();
              actions.select(node.path, symbol.id);
            }}
            onDoubleClick={
              refocus
                ? (event) => {
                    event.stopPropagation();
                    refocus(node.path, symbol.id);
                  }
                : undefined
            }
            onMouseEnter={() => actions.trace(symbol.id)}
            onMouseLeave={() => actions.trace(null)}
          >
            {change && fileReview && review && (
              <input
                type="checkbox"
                className="card__tick"
                checked={checked.has(symbol.id)}
                title="Tick this symbol as reviewed (an aid; the file counts once it is viewed)"
                onClick={(event) => event.stopPropagation()}
                onChange={(event) =>
                  review.setSymbolChecked(node.path, symbol.id, event.target.checked)
                }
              />
            )}
            <span className={`kind kind--${symbol.kind}`}>{KIND_LABELS[symbol.kind]}</span>
            <span className="card__symbol">{symbol.name}</span>
            {change &&
              change.status !== 'deleted' &&
              (change.additions > 0 || change.deletions > 0) && (
                <span className="card__row-stats">
                  {change.additions > 0 && <span className="add">+{change.additions}</span>}
                  {change.deletions > 0 && <span className="del">−{change.deletions}</span>}
                </span>
              )}
            {change?.status === 'deleted' && <span className="card__row-stats del">deleted</span>}
          </li>
        ))}
        {(card.hiddenRows > 0 || card.expanded) && (
          <li
            className="card__row card__toggle"
            onClick={(event) => {
              event.stopPropagation();
              actions.toggleFile(node.path);
            }}
          >
            {card.expanded ? '▴ show changed only' : `▸ ${card.hiddenRows} unchanged`}
          </li>
        )}
        {impact && (impact.stubs.callers > 0 || impact.stubs.callees > 0) && (
          <li className="card__row card__stubs">
            {(['callers', 'callees'] as const).map((label) => {
              const count = impact.stubs[label];
              if (count <= 0) return null;
              return (
                <button
                  key={label}
                  type="button"
                  className="link-button card__stub"
                  title={`Not shown (depth or card budget). Click to centre the impact view on ${name}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    refocus?.(node.path, null);
                  }}
                >
                  {label === 'callers' ? `← +${count} more callers` : `+${count} more callees →`}
                </button>
              );
            })}
          </li>
        )}
      </ul>
      {preview.length > 0 && (
        <pre className="card__preview">
          {preview.map((line, i) => (
            <div key={i} className={line.kind === 'add' ? 'add' : 'del'}>
              {line.kind === 'add' ? '+' : '−'}
              {line.text}
            </div>
          ))}
        </pre>
      )}
    </div>
  );
});

export const ChainCardNode = memo(function ChainCardNode({ data }: NodeProps<ChainFlowNode>) {
  const { card } = data;
  const actions = useGraphActions();
  const names = card.node.paths.map((p) => splitPath(p).name);
  return (
    <div
      className="card card--chain"
      style={{ width: card.width, height: card.height }}
      title={card.node.paths.join('\n')}
      onClick={(event) => {
        event.stopPropagation();
        actions.toggleChain(card.id);
      }}
    >
      <Handle
        type="target"
        position={Position.Left}
        id={HEADER_HANDLE}
        isConnectable={false}
        style={hiddenHandle}
      />
      <Handle
        type="source"
        position={Position.Right}
        id={HEADER_HANDLE}
        isConnectable={false}
        style={hiddenHandle}
      />
      <div className="card__chain-title">⋯ {names.length} unchanged files</div>
      <div className="card__chain-names">
        {names[0]} → … → {names.at(-1)}
      </div>
    </div>
  );
});

export const FrameNode = memo(function FrameNode({ data }: NodeProps<FrameFlowNode>) {
  const review = useContext(GraphReviewContext);
  const unviewed =
    data.group === 'generated' && review
      ? data.paths.filter((path) => review.files[path] && review.files[path].status !== 'viewed')
      : [];
  return (
    <div className="frame" style={{ width: data.width, height: data.height }}>
      <div className="frame__label">
        {data.label}
        {unviewed.length > 0 && (
          <button
            type="button"
            className="link-button frame__bulk"
            onClick={(event) => {
              event.stopPropagation();
              review?.setViewed(unviewed, true);
            }}
          >
            mark all {unviewed.length} viewed
          </button>
        )}
      </div>
    </div>
  );
});

export const NODE_TYPES = { file: FileCardNode, chain: ChainCardNode, frame: FrameNode };
