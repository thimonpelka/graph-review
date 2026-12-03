import type { FileDiff, GraphSymbol, SymbolChangeStatus } from '@graph-review/core';
import type { LinePick } from '@graph-review/core/comments';
import type { BlobResponse, FileDiffResponse, FileReview } from '@graph-review/core/protocol';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../api/client.js';
import { useAction } from '../keymap/KeymapProvider.js';
import { commentTarget, fileThreads, type FileThreads, type LineRange } from '../lib/comments.js';
import { layerStyle, useLayers } from '../lib/layers.js';
import type { ChangeSetGroups, FileRef } from '../lib/file-groups.js';
import { useLineSelection } from '../lib/line-selection.js';
import { scrollToLine, symbolLineSide } from '../lib/scroll-to-line.js';
import { useCommentsUi } from './comments/CommentsContext.js';
import { FileComments } from './comments/FileComments.js';
import { RelationList, type Relations } from './RelationList.js';
import { SourceView } from './SourceView.js';
import { StatusBadge } from './StatusBadge.js';
import { ChangedBadge } from './ViewedBox.js';

// The renderer bundles syntax highlighting; load it on first use to keep the shell fast.
const DiffViewer = lazy(async () => ({ default: (await import('./DiffViewer.js')).DiffViewer }));

/** Diffs above this many changed lines are rendered only on request. */
const LARGE_DIFF_LINES = 4000;

interface Loaded {
  ref: FileRef;
  /** Null for unchanged (context) files, which show their content instead. */
  diff: FileDiffResponse | null;
  oldBlob: BlobResponse | null;
  newBlob: BlobResponse | null;
}

type LoadResult =
  { ref: FileRef; loaded: Loaded; error: null } | { ref: FileRef; loaded: null; error: string };

export interface DetailPanelProps {
  selected: FileRef | null;
  /** Selected symbol inside the file; the view scrolls to it. */
  symbol: GraphSymbol | null;
  /** Change status of `symbol`; a deleted symbol's range is a base-revision (old-side) range. */
  symbolStatus: SymbolChangeStatus | null;
  changeSet: ChangeSetGroups | null;
  /** Whether the file is part of the change set (else it is a context file from the graph). */
  inDiff: boolean;
  /** All commits of the PR are shown, so diff lines are the PR's lines (inline comments). */
  fullScope: boolean;
  relations: Relations | null;
  /** Review state of the selected file; null for context files. */
  review: FileReview | null;
  focused: boolean;
  mode: 'split' | 'unified';
  wrap: boolean;
  theme: 'light' | 'dark';
  onModeChange(mode: 'split' | 'unified'): void;
  onNavigate(path: string, symbolId: string): void;
  onViewedChange(viewed: boolean): void;
  /** Pops the panel out into its own window, or docks it back. */
  windowButton: ReactNode;
}

async function load(ref: FileRef, changeSet: ChangeSetGroups, inDiff: boolean): Promise<Loaded> {
  if (!inDiff) {
    const newBlob = await api('GET /api/blob', {
      query: { rev: changeSet.headRev, path: ref.path },
    });
    return { ref, diff: null, oldBlob: null, newBlob };
  }
  const diff = await api('GET /api/files/diff', {
    query: { changeSet: ref.changeSetId, path: ref.path },
  });
  const { file } = diff;
  const readSide = (rev: string, path: string | null) =>
    path && !file.binary && !file.submodule ? api('GET /api/blob', { query: { rev, path } }) : null;
  const [oldBlob, newBlob] = await Promise.all([
    readSide(changeSet.baseRev, file.oldPath),
    readSide(changeSet.headRev, file.newPath),
  ]);
  return { ref, diff, oldBlob, newBlob };
}

export function DetailPanel(props: DetailPanelProps) {
  const {
    selected,
    symbol,
    symbolStatus,
    changeSet,
    inDiff,
    relations,
    review,
    focused,
    mode,
    onModeChange,
    onNavigate,
    onViewedChange,
  } = props;
  const [result, setResult] = useState<LoadResult | null>(null);
  const [forcedLarge, setForcedLarge] = useState<FileRef | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const ui = useCommentsUi();
  const lines = useLineSelection(bodyRef, `${selected?.changeSetId}\0${selected?.path}`);
  const layers = useLayers();
  const layer = selected
    ? changeSet?.groups.flatMap((g) => g.files).find((f) => f.path === selected.path)?.layer
    : undefined;
  const layerColor = layers.colorOf(layer);

  useEffect(() => {
    if (!selected || !changeSet) return undefined;
    let cancelled = false;
    load(selected, changeSet, inDiff).then(
      (loaded) => !cancelled && setResult({ ref: selected, loaded, error: null }),
      (e: Error) => !cancelled && setResult({ ref: selected, loaded: null, error: e.message }),
    );
    return () => {
      cancelled = true;
    };
  }, [selected, changeSet, inDiff]);

  const settled = result?.ref === selected ? result : null;
  const current = settled?.loaded ?? null;
  const symbolLine = symbol && symbol.path === selected?.path ? symbol.range.startLine : null;
  // Context files show the new revision only; in a diff a deleted symbol sits on the old side.
  const symbolSide = inDiff ? symbolLineSide(symbolStatus) : 'new';
  const loadedFile = current?.diff?.file ?? null;
  const diffShown =
    !!loadedFile &&
    !loadedFile.binary &&
    !loadedFile.submodule &&
    loadedFile.hunks.length > 0 &&
    (loadedFile.additions + loadedFile.deletions <= LARGE_DIFF_LINES || forcedLarge === selected);
  const inline = props.fullScope && diffShown;
  const notInlineReason = !props.fullScope
    ? 'line comments need all commits selected'
    : diffShown
      ? null
      : 'the diff is not shown';

  // Draft bodies change on every keystroke; the layout only depends on which drafts exist.
  const draftKeys = [...ui.draftMap.keys()].join('\n');
  const threads = useMemo<FileThreads | null>(
    () =>
      selected
        ? fileThreads(ui.comments?.threads ?? [], ui.draftMap.values(), selected.path, inline)
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see draftKeys
    [ui.comments?.threads, draftKeys, selected, inline],
  );

  const startComment = (range: LineRange | null) => {
    if (!selected) return;
    if (ui.blocker) {
      ui.notify(ui.blocker);
      return;
    }
    ui.drafts.open(
      commentTarget(
        {
          path: selected.path,
          changeSetId: selected.changeSetId,
          oldPath: inDiff ? (loadedFile?.oldPath ?? null) : null,
          newPath: inDiff ? (loadedFile?.newPath ?? null) : selected.path,
          prFile: inline ? loadedFile : null,
          inPullRequest: inDiff,
        },
        range,
      ),
    );
  };
  const symbolRange: LineRange | null =
    !inDiff && symbol && symbol.path === selected?.path
      ? {
          start: { side: 'RIGHT', line: symbol.range.startLine },
          end: { side: 'RIGHT', line: symbol.range.endLine },
        }
      : null;
  useAction('comment.add', () => startComment(lines.current() ?? symbolRange), !!selected);
  const addAtLine = (line: LinePick) => {
    const cursor = lines.cursor;
    const atEnd = (pick: LinePick | undefined) =>
      pick?.side === line.side && pick.line === line.line;
    startComment(
      cursor && (atEnd(cursor.start) || atEnd(cursor.end)) ? cursor : { start: line, end: line },
    );
  };

  // The diff renders asynchronously (lazy chunk, highlighting), so wait for the line to appear.
  useEffect(() => {
    if (!current || symbolLine === null || !bodyRef.current) return undefined;
    return scrollToLine(bodyRef.current, symbolLine, symbolSide);
  }, [current, symbolLine, symbolSide, mode]);

  if (!selected) {
    return <div className="detail-panel detail-panel--empty">Select a file to see its diff.</div>;
  }
  const error = settled?.error ?? null;
  const file = current?.diff?.file;

  return (
    <div className={`detail-panel${focused ? ' is-focused' : ''}`}>
      <header className="detail-panel__header">
        {file && <StatusBadge status={file.status} />}
        <span className="detail-panel__path" title={selected.path}>
          {file?.oldPath && file.oldPath !== file.newPath && file.newPath && (
            <span className="muted">{file.oldPath} → </span>
          )}
          {selected.path}
        </span>
        {file && (
          <span className="detail-panel__stats">
            <span className="add">+{file.additions}</span>{' '}
            <span className="del">−{file.deletions}</span>
          </span>
        )}
        {current?.diff && (
          <span className={`chip chip--${current.diff.category}`}>{current.diff.category}</span>
        )}
        {current && !current.diff && <span className="chip">unchanged context</span>}
        {layer && (
          <span
            className={`chip chip--layer${layerColor ? ' is-colored' : ''}`}
            style={layerStyle(layerColor)}
          >
            {layer}
          </span>
        )}
        <span className="spacer" />
        {review?.status === 'changed-since-viewed' && <ChangedBadge />}
        {review && (
          <label
            className={`viewed-toggle${review.status === 'viewed' ? ' is-viewed' : ''}${review.syncing ? ' is-syncing' : ''}`}
            title={
              review.syncing
                ? 'Saving to GitHub…'
                : review.viewedAt
                  ? `Viewed ${new Date(review.viewedAt).toLocaleString()} (v)`
                  : 'Mark as viewed (v)'
            }
          >
            <input
              type="checkbox"
              className="viewed-box"
              checked={review.status === 'viewed'}
              onChange={(event) => onViewedChange(event.target.checked)}
            />{' '}
            Viewed
          </label>
        )}
        <div className="segmented" role="group" aria-label="Diff layout">
          <button
            type="button"
            aria-pressed={mode === 'split'}
            onClick={() => onModeChange('split')}
          >
            Split
          </button>
          <button
            type="button"
            aria-pressed={mode === 'unified'}
            onClick={() => onModeChange('unified')}
          >
            Unified
          </button>
        </div>
        {props.windowButton}
      </header>
      {symbol && symbol.path === selected.path && (
        <div className="detail-panel__symbol" title={symbol.qualifiedName}>
          <span className="muted">{symbol.kind}</span> {symbol.signature ?? symbol.name}
        </div>
      )}
      {relations && <RelationList relations={relations} onNavigate={onNavigate} />}
      <div
        className="detail-panel__body"
        ref={bodyRef}
        data-line-scope={lines.scope}
        onMouseDown={lines.onMouseDown}
      >
        {lines.css && <style>{lines.css}</style>}
        {error && <div className="notice notice--error">{error}</div>}
        {!error && !current && <div className="notice">Loading…</div>}
        {current && threads && (
          <FileComments
            threads={threads}
            notInlineReason={notInlineReason}
            canCommentOnFile={inDiff}
            onCommentOnFile={() => startComment(null)}
          />
        )}
        {current && !current.diff && (
          <ContextBody
            blob={current.newBlob}
            symbol={symbol?.path === selected.path ? symbol : null}
          />
        )}
        {current && file && (
          <DiffBody
            {...props}
            current={current}
            file={file}
            forceLarge={forcedLarge === selected}
            onForce={() => setForcedLarge(selected)}
            lineItems={inline ? (threads?.inline ?? null) : null}
            canAddComment={!ui.blocker && !!ui.comments}
            onAddComment={addAtLine}
          />
        )}
      </div>
    </div>
  );
}

function ContextBody({ blob, symbol }: { blob: BlobResponse | null; symbol: GraphSymbol | null }) {
  if (!blob?.exists) return <div className="notice">File not found at the head revision.</div>;
  if (blob.content === null) {
    return <div className="notice">{blob.binary ? 'Binary file.' : 'File too large to show.'}</div>;
  }
  return <SourceView content={blob.content} highlight={symbol?.range ?? null} />;
}

function describeContentlessChange(file: FileDiff): string {
  switch (file.status) {
    case 'added':
      return 'Empty file added.';
    case 'deleted':
      return 'Empty file deleted.';
    case 'renamed':
    case 'copied':
      return `File ${file.status} without content changes.`;
    default:
      return `Mode changed: ${file.oldMode ?? '?'} → ${file.newMode ?? '?'}`;
  }
}

interface DiffBodyProps extends DetailPanelProps {
  current: Loaded;
  file: FileDiff;
  forceLarge: boolean;
  onForce(): void;
  lineItems: FileThreads['inline'] | null;
  canAddComment: boolean;
  onAddComment(line: LinePick): void;
}

function DiffBody({
  current,
  file,
  mode,
  wrap,
  theme,
  forceLarge,
  onForce,
  lineItems,
  canAddComment,
  onAddComment,
}: DiffBodyProps) {
  if (file.binary) return <div className="notice">Binary file changed.</div>;
  if (file.submodule)
    return (
      <div className="notice">
        Submodule updated: {file.oldBlob?.slice(0, 10)} → {file.newBlob?.slice(0, 10)}
      </div>
    );
  if (file.hunks.length === 0)
    return <div className="notice">{describeContentlessChange(file)}</div>;
  if (file.additions + file.deletions > LARGE_DIFF_LINES && !forceLarge) {
    return (
      <div className="notice">
        Large diff ({file.additions + file.deletions} changed lines).{' '}
        <button type="button" className="link-button" onClick={onForce}>
          Render anyway
        </button>
      </div>
    );
  }
  return (
    <Suspense fallback={<div className="notice">Loading diff viewer…</div>}>
      <DiffViewer
        file={file}
        oldContent={current.oldBlob?.content ?? (file.oldPath ? null : '')}
        newContent={current.newBlob?.content ?? (file.newPath ? null : '')}
        mode={mode}
        wrap={wrap}
        theme={theme}
        lineItems={lineItems}
        canAddComment={canAddComment}
        onAddComment={onAddComment}
      />
    </Suspense>
  );
}
