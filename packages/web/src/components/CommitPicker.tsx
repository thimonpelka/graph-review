import type { CommitInfo } from '@graph-review/core';
import type {
  LastReviewResponse,
  SelectComparisonRequest,
  SessionInfo,
} from '@graph-review/core/protocol';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.js';
import { useAction } from '../keymap/KeymapProvider.js';
import {
  clickCommit,
  isContiguous,
  orderedSelection,
  type CommitSelection,
} from '../lib/selection.js';

export interface CommitPickerProps {
  session: SessionInfo;
  onApply(request: SelectComparisonRequest): void;
  onClose(): void;
}

export function CommitPicker({ session, onApply, onClose }: CommitPickerProps) {
  const [showBaseMerges, setShowBaseMerges] = useState(false);
  const [commits, setCommits] = useState<CommitInfo[] | null>(null);
  const [hiddenMerges, setHiddenMerges] = useState(0);
  const [selection, setSelection] = useState<CommitSelection | null>(null);
  const [cursor, setCursor] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [sinceReview, setSinceReview] = useState<LastReviewResponse | 'loading' | null>(null);
  const isPullRequest = !!session.scope.pullRequest;

  useEffect(() => {
    let cancelled = false;
    api('GET /api/commits', {
      query: { includeBaseMerges: showBaseMerges ? 'true' : 'false' },
    }).then(
      (response) => {
        if (cancelled) return;
        setCommits(response.commits);
        setHiddenMerges(response.hiddenBaseMerges);
      },
      (e: Error) => !cancelled && setError(e.message),
    );
    return () => {
      cancelled = true;
    };
  }, [showBaseMerges]);

  const order = useMemo(() => commits?.map((c) => c.sha) ?? [], [commits]);
  // Until the user clicks, mirror the comparison currently shown.
  const effective: CommitSelection = selection ?? {
    selected: new Set(session.comparison.isFullScope ? order : session.comparison.commits),
    anchor: null,
  };
  const chosen = orderedSelection(effective, order);

  const click = (sha: string, range: boolean, toggle: boolean) => {
    setCursor(order.indexOf(sha));
    setSelection(clickCommit(effective, order, sha, { range, toggle }));
  };
  const moveCursor = (delta: number, extend: boolean) => {
    const next = Math.max(0, Math.min(order.length - 1, cursor + delta));
    setCursor(next);
    const sha = order[next];
    if (extend && sha) {
      const anchored = effective.anchor
        ? effective
        : { ...effective, anchor: order[cursor] ?? sha };
      setSelection(clickCommit(anchored, order, sha, { range: true, toggle: false }));
    }
  };
  /** Preset: selects the commits since the viewer's last review; Apply shows them. */
  const selectSinceReview = () => {
    if (!isPullRequest || sinceReview === 'loading') return;
    setSinceReview('loading');
    api('GET /api/last-review').then(
      (result) => {
        setSinceReview(result);
        if (result.commits.length > 0) {
          setSelection({ selected: new Set(result.commits), anchor: null });
          setCursor(Math.max(0, order.indexOf(result.commits[0] ?? '')));
        }
      },
      (e: Error) => {
        setSinceReview(null);
        setError(e.message);
      },
    );
  };
  const apply = () => {
    if (chosen.length === 0) return;
    onApply(chosen.length === order.length ? { kind: 'scope' } : { kind: 'commits', shas: chosen });
  };

  useAction('picker.down', () => moveCursor(1, false));
  useAction('picker.up', () => moveCursor(-1, false));
  useAction('picker.extendDown', () => moveCursor(1, true));
  useAction('picker.extendUp', () => moveCursor(-1, true));
  useAction('picker.toggle', () => {
    const sha = order[cursor];
    if (sha) click(sha, false, true);
  });
  useAction('picker.all', () => onApply({ kind: 'scope' }));
  useAction('picker.sinceLastReview', selectSinceReview, isPullRequest);
  useAction('picker.apply', apply);
  useAction('picker.close', onClose);

  const summary =
    chosen.length === 0
      ? 'No commits selected'
      : `${chosen.length} of ${order.length} commits · ${isContiguous(effective, order) ? 'contiguous' : 'non-contiguous'}`;

  return (
    <div className="picker-backdrop" onMouseDown={onClose}>
      <div
        className="picker"
        role="dialog"
        aria-label="Select commits"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="picker__header">
          <strong>Commits</strong>
          <span className="muted">click · shift-click range · ctrl-click toggle</span>
          <span className="spacer" />
          {hiddenMerges > 0 || showBaseMerges ? (
            <label className="picker__merges">
              <input
                type="checkbox"
                checked={showBaseMerges}
                onChange={(e) => setShowBaseMerges(e.target.checked)}
              />
              Show base merges{hiddenMerges > 0 ? ` (${hiddenMerges})` : ''}
            </label>
          ) : null}
        </header>
        <ol className="picker__list">
          {error && <li className="notice notice--error">{error}</li>}
          {!commits && !error && <li className="notice">Loading…</li>}
          {commits?.map((commit, index) => (
            <li
              key={commit.sha}
              className={`picker__row${effective.selected.has(commit.sha) ? ' is-selected' : ''}${
                index === cursor ? ' is-cursor' : ''
              }`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => click(commit.sha, e.shiftKey, e.ctrlKey || e.metaKey)}
            >
              <input
                type="checkbox"
                readOnly
                tabIndex={-1}
                checked={effective.selected.has(commit.sha)}
              />
              <code className="picker__sha">{commit.sha.slice(0, 8)}</code>
              <span className="picker__subject" title={commit.body || commit.subject}>
                {commit.subject}
              </span>
              {commit.bringsBase && <span className="chip">base merge</span>}
              {commit.isMerge && !commit.bringsBase && <span className="chip">merge</span>}
              <span className="picker__author">{commit.author.name}</span>
              <time className="picker__date" dateTime={commit.author.date}>
                {new Date(commit.author.date).toLocaleDateString()}
              </time>
            </li>
          ))}
        </ol>
        {sinceReview && sinceReview !== 'loading' && (
          <div
            className={`picker__notice${sinceReview.basis === 'patch-id' || sinceReview.basis === 'date' ? ' picker__notice--warning' : ''}`}
            role="status"
          >
            {sinceReview.message}
          </div>
        )}
        <footer className="picker__footer">
          <span>{summary}</span>
          <span className="spacer" />
          {isPullRequest && (
            <button
              type="button"
              disabled={sinceReview === 'loading'}
              title="Select the commits since your last submitted review (s)"
              onClick={selectSinceReview}
            >
              {sinceReview === 'loading' ? 'Asking GitHub…' : 'Since my last review'}
            </button>
          )}
          <button type="button" onClick={() => onApply({ kind: 'scope' })}>
            All commits
          </button>
          <button type="button" className="primary" disabled={chosen.length === 0} onClick={apply}>
            Apply
          </button>
        </footer>
      </div>
    </div>
  );
}
