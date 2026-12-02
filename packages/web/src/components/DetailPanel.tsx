import type { FileDiff } from '@review-tool/core';
import type { BlobResponse, FileDiffResponse } from '@review-tool/core/protocol';
import { lazy, Suspense, useEffect, useState } from 'react';
import { api } from '../api/client.js';
import type { ChangeSetGroups, FileRef } from '../lib/file-groups.js';
import { StatusBadge } from './StatusBadge.js';

// The renderer bundles syntax highlighting; load it on first use to keep the shell fast.
const DiffViewer = lazy(async () => ({ default: (await import('./DiffViewer.js')).DiffViewer }));

/** Diffs above this many changed lines are rendered only on request. */
const LARGE_DIFF_LINES = 4000;

interface Loaded {
  ref: FileRef;
  diff: FileDiffResponse;
  oldBlob: BlobResponse | null;
  newBlob: BlobResponse | null;
}

type LoadResult =
  { ref: FileRef; loaded: Loaded; error: null } | { ref: FileRef; loaded: null; error: string };

export interface DetailPanelProps {
  selected: FileRef | null;
  changeSet: ChangeSetGroups | null;
  focused: boolean;
  mode: 'split' | 'unified';
  wrap: boolean;
  theme: 'light' | 'dark';
  onModeChange(mode: 'split' | 'unified'): void;
}

export function DetailPanel(props: DetailPanelProps) {
  const { selected, changeSet, focused, mode, onModeChange } = props;
  const [result, setResult] = useState<LoadResult | null>(null);
  const [forcedLarge, setForcedLarge] = useState<FileRef | null>(null);

  useEffect(() => {
    if (!selected || !changeSet) return undefined;
    let cancelled = false;
    void (async () => {
      try {
        const diff = await api('GET /api/files/diff', {
          query: { changeSet: selected.changeSetId, path: selected.path },
        });
        const { file } = diff;
        const readSide = (rev: string, path: string | null) =>
          path && !file.binary && !file.submodule
            ? api('GET /api/blob', { query: { rev, path } })
            : null;
        const [oldBlob, newBlob] = await Promise.all([
          readSide(changeSet.baseRev, file.oldPath),
          readSide(changeSet.headRev, file.newPath),
        ]);
        if (!cancelled) {
          setResult({
            ref: selected,
            loaded: { ref: selected, diff, oldBlob, newBlob },
            error: null,
          });
        }
      } catch (e) {
        if (!cancelled) setResult({ ref: selected, loaded: null, error: (e as Error).message });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selected, changeSet]);

  if (!selected) {
    return <div className="detail-panel detail-panel--empty">Select a file to see its diff.</div>;
  }
  const settled = result?.ref === selected ? result : null;
  const current = settled?.loaded ?? null;
  const error = settled?.error ?? null;
  const file = current?.diff.file;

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
        {current && (
          <span className={`chip chip--${current.diff.category}`}>{current.diff.category}</span>
        )}
        <span className="spacer" />
        <label className="viewed-toggle" title="Viewed state arrives in M3">
          <input type="checkbox" disabled /> Viewed
        </label>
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
      <div className="detail-panel__body">
        {error && <div className="notice notice--error">{error}</div>}
        {!error && !current && <div className="notice">Loading…</div>}
        {current && file && (
          <DiffBody
            {...props}
            current={current}
            forceLarge={forcedLarge === selected}
            onForce={() => setForcedLarge(selected)}
          />
        )}
      </div>
    </div>
  );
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
  mode,
  wrap,
  theme,
  forceLarge,
  onForce,
}: DetailPanelProps & { current: Loaded; forceLarge: boolean; onForce(): void }) {
  const { file } = current.diff;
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
