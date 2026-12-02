import type { FileDiff } from '@graph-review/core';
import type { CommentsStateResponse } from '@graph-review/core/protocol';
import {
  anchorFromPicks,
  isDraftComment,
  threadPlacement,
  type DiffSide,
  type LineAnchor,
  type LinePick,
  type ReviewThread,
} from '@graph-review/core/comments';
import type { Draft, DraftTarget } from './drafts.js';

export interface LineRange {
  start: LinePick;
  end: LinePick;
}

/** What `c` (or the `+` button) comments on in the detail panel. */
export interface CommentContext {
  path: string;
  changeSetId: string;
  oldPath: string | null;
  newPath: string | null;
  /** The file's PR diff when the shown lines are the PR's lines (all commits); else null. */
  prFile: FileDiff | null;
  /** The file is changed by the PR, so it can take file-level review comments. */
  inPullRequest: boolean;
}

/**
 * Lines inside the PR diff become review comments (drafts in the pending review). Anything
 * else (context lines, unchanged files, commit subsets) becomes a top-level PR comment with a
 * permalink, which GitHub publishes at once. Without a line, the whole file is meant.
 */
export function commentTarget(context: CommentContext, range: LineRange | null): DraftTarget {
  const { path, changeSetId } = context;
  if (!range) {
    if (context.inPullRequest) return { kind: 'thread', path, anchor: null };
    return {
      kind: 'permalink',
      reference: { changeSet: changeSetId, path: context.newPath ?? path, side: 'head' },
    };
  }
  const anchor = context.prFile ? anchorFromPicks(context.prFile, range.start, range.end) : null;
  if (anchor) return { kind: 'thread', path, anchor };
  const { start, end } = range;
  const side = end.side === 'LEFT' ? 'base' : 'head';
  const lines =
    start.side === end.side
      ? { start: Math.min(start.line, end.line), end: Math.max(start.line, end.line) }
      : { start: end.line, end: end.line };
  const linkPath = (side === 'base' ? context.oldPath : context.newPath) ?? path;
  return { kind: 'permalink', reference: { changeSet: changeSetId, path: linkPath, side, lines } };
}

export function anchorLabel(anchor: LineAnchor | null): string {
  if (!anchor) return 'file';
  const side = (s: DiffSide) => (s === 'LEFT' ? 'old ' : '');
  if (anchor.startLine === undefined) return `${side(anchor.side)}line ${anchor.line}`;
  const startSide = anchor.startSide ?? anchor.side;
  return startSide === anchor.side
    ? `${side(anchor.side)}lines ${anchor.startLine}–${anchor.line}`
    : `${side(startSide)}line ${anchor.startLine} – ${side(anchor.side)}line ${anchor.line}`;
}

export function threadLabel(thread: ReviewThread): string {
  const placement = threadPlacement(thread);
  if (placement.kind === 'file') return 'file';
  if (placement.kind === 'line') {
    return anchorLabel({
      side: placement.side,
      line: placement.line,
      ...(placement.startLine !== null
        ? { startLine: placement.startLine, startSide: thread.startSide ?? placement.side }
        : {}),
    });
  }
  const { originalLine: line, originalStartLine: start } = thread;
  if (line === null) return 'outdated';
  return start !== null ? `was lines ${start}–${line}` : `was line ${line}`;
}

export interface LineItems {
  threads: ReviewThread[];
  drafts: Draft[];
}

export interface FileThreads {
  /** Threads and new-thread drafts shown at their line in the diff. */
  inline: Record<DiffSide, Map<number, LineItems>>;
  /** Shown above the diff: file threads, and line threads when the diff cannot place them. */
  listed: ReviewThread[];
  outdated: ReviewThread[];
  /** New-thread and permalink drafts shown above the diff. */
  listedDrafts: Draft[];
}

/** Sorts a file's threads and drafts into the diff and the list above it. */
export function fileThreads(
  threads: readonly ReviewThread[],
  drafts: Iterable<Draft>,
  path: string,
  inline: boolean,
): FileThreads {
  const result: FileThreads = {
    inline: { LEFT: new Map(), RIGHT: new Map() },
    listed: [],
    outdated: [],
    listedDrafts: [],
  };
  const at = (side: DiffSide, line: number) => {
    let items = result.inline[side].get(line);
    if (!items) result.inline[side].set(line, (items = { threads: [], drafts: [] }));
    return items;
  };
  for (const thread of threads) {
    if (thread.path !== path) continue;
    const placement = threadPlacement(thread);
    if (placement.kind === 'outdated') result.outdated.push(thread);
    else if (placement.kind === 'line' && inline)
      at(placement.side, placement.line).threads.push(thread);
    else result.listed.push(thread);
  }
  for (const draft of drafts) {
    const { target } = draft;
    if (target.kind === 'permalink' && target.reference.path === path) {
      result.listedDrafts.push(draft);
    } else if (target.kind === 'thread' && target.path === path) {
      if (target.anchor && inline) at(target.anchor.side, target.anchor.line).drafts.push(draft);
      else result.listedDrafts.push(draft);
    }
  }
  return result;
}

/** The viewer's pending comments, i.e. what the pending review contains. */
export function draftCommentCount(comments: CommentsStateResponse | null): number {
  if (!comments) return 0;
  return comments.threads.reduce((sum, t) => sum + t.comments.filter(isDraftComment).length, 0);
}

/** Local drafts of comments that are typed but not sent to GitHub yet. */
export function unsentDrafts(drafts: Iterable<Draft>): Draft[] {
  return [...drafts].filter((d) => d.target.kind !== 'summary' && d.body.trim() !== '');
}

/** Why comments cannot be written right now; null when they can. */
export function writeBlocker(comments: CommentsStateResponse | null): string | null {
  if (!comments) return 'Loading comments…';
  if (comments.unavailable) return comments.unavailable;
  if (comments.readOnly) return 'GitHub writes are disabled (--read-only-github).';
  return null;
}
