import type { CodeSymbol, FileDiff } from '@review-tool/core';
import type { BlobResponse, FileDiffResponse, FileReview } from '@review-tool/core/protocol';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { api } from '../api/client.js';
import type { ChangeSetGroups, FileRef } from '../lib/file-groups.js';
import { scrollToLine } from '../lib/scroll-to-line.js';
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
  symbol: CodeSymbol | null;
  changeSet: ChangeSetGroups | null;
  /** Whether the file is part of the change set (else it is a context file from the graph). */
  inDiff: boolean;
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

  // The diff renders asynchronously (lazy chunk, highlighting), so wait for the line to appear.
  useEffect(() => {
    if (!current || symbolLine === null || !bodyRef.current) return undefined;
    return scrollToLine(bodyRef.current, symbolLine);
  }, [current, symbolLine, mode]);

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
      </header>
      {symbol && symbol.path === selected.path && (
        <div className="detail-panel__symbol" title={symbol.qualifiedName}>
          <span className="muted">{symbol.kind}</span> {symbol.signature ?? symbol.name}
        </div>
      )}
      {relations && <RelationList relations={relations} onNavigate={onNavigate} />}
      <div className="detail-panel__body" ref={bodyRef}>
        {error && <div className="notice notice--error">{error}</div>}
        {!error && !current && <div className="notice">Loading…</div>}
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
          />
        )}
      </div>
    </div>
  );
}

function ContextBody({ blob, symbol }: { blob: BlobResponse | null; symbol: CodeSymbol | null }) {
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

function DiffBody({
  current,
  file,
  mode,
  wrap,
  theme,
  forceLarge,
  onForce,
}: DetailPanelProps & { current: Loaded; file: FileDiff; forceLarge: boolean; onForce(): void }) {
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
      />
    </Suspense>
  );
}
