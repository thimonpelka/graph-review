/**
 * Review comments shared by server and web: the thread model, GitHub's anchoring rules for
 * line comments, thread placement and permalinks. Pure, no I/O.
 */
import type { FileDiff } from '../model/diff.js';

/** GitHub's diff side: LEFT is the base (old) side, RIGHT the head (new) side. */
export type DiffSide = 'LEFT' | 'RIGHT';

export interface ReviewComment {
  /** GraphQL node id. */
  id: string;
  author: string | null;
  authorAvatarUrl: string | null;
  body: string;
  /** Rendered and sanitized by GitHub. */
  bodyHTML: string;
  createdAt: string;
  lastEditedAt: string | null;
  url: string;
  /** `pending` comments belong to the viewer's unsubmitted review (drafts). */
  state: 'pending' | 'submitted';
  viewerDidAuthor: boolean;
  viewerCanUpdate: boolean;
  viewerCanDelete: boolean;
}

export interface ReviewThread {
  id: string;
  path: string;
  /** `file` threads are about the whole file and have no lines. */
  subject: 'line' | 'file';
  /** Position in the PR's current diff; null when outdated or for file threads. */
  side: DiffSide | null;
  line: number | null;
  startSide: DiffSide | null;
  startLine: number | null;
  /** Position in the diff the thread was written against. */
  originalLine: number | null;
  originalStartLine: number | null;
  /** Commit the first comment was written against (for links to outdated code). */
  originalCommitSha: string | null;
  isResolved: boolean;
  /** The code the thread refers to changed after it was written. */
  isOutdated: boolean;
  resolvedBy: string | null;
  viewerCanReply: boolean;
  viewerCanResolve: boolean;
  viewerCanUnresolve: boolean;
  comments: ReviewComment[];
}

/** A line or line-range anchor in the PR's diff. */
export interface LineAnchor {
  side: DiffSide;
  line: number;
  /** First line of a multi-line range; omitted for single lines. */
  startSide?: DiffSide;
  startLine?: number;
}

export type ThreadPlacement =
  | { kind: 'line'; side: DiffSide; line: number; startLine: number | null }
  | { kind: 'file' }
  | { kind: 'outdated' };

/** Where a thread is shown: inline at its line, with the file, or in the outdated section. */
export function threadPlacement(thread: ReviewThread): ThreadPlacement {
  if (thread.subject === 'file') return { kind: 'file' };
  if (thread.isOutdated || thread.line === null || thread.side === null) {
    return { kind: 'outdated' };
  }
  return { kind: 'line', side: thread.side, line: thread.line, startLine: thread.startLine };
}

export function isDraftComment(comment: ReviewComment): boolean {
  return comment.state === 'pending' && comment.viewerDidAuthor;
}

export interface FileCommentCounts {
  /** Unresolved threads. */
  open: number;
  /** The viewer's pending (unsubmitted) comments. */
  drafts: number;
}

/** Badge counts per path. */
export function commentCountsByPath(
  threads: readonly ReviewThread[],
): Map<string, FileCommentCounts> {
  const counts = new Map<string, FileCommentCounts>();
  for (const thread of threads) {
    let entry = counts.get(thread.path);
    if (!entry) counts.set(thread.path, (entry = { open: 0, drafts: 0 }));
    if (!thread.isResolved) entry.open++;
    entry.drafts += thread.comments.filter(isDraftComment).length;
  }
  return counts;
}

/** Diff position of a commentable line: hunk index and row index inside the hunk. */
interface LinePosition {
  hunk: number;
  row: number;
}

export interface CommentableLines {
  LEFT: ReadonlyMap<number, LinePosition>;
  RIGHT: ReadonlyMap<number, LinePosition>;
}

/**
 * Lines GitHub accepts line comments on: every line inside a hunk of the PR diff. Deleted and
 * context lines exist on the LEFT side (old line numbers), added and context lines on the
 * RIGHT side (new line numbers). Lines outside hunks cannot take line comments.
 */
export function commentableLines(file: FileDiff): CommentableLines {
  const left = new Map<number, LinePosition>();
  const right = new Map<number, LinePosition>();
  if (file.binary || file.submodule) return { LEFT: left, RIGHT: right };
  file.hunks.forEach((hunk, h) => {
    hunk.lines.forEach((line, row) => {
      if (line.oldLine !== null) left.set(line.oldLine, { hunk: h, row });
      if (line.newLine !== null) right.set(line.newLine, { hunk: h, row });
    });
  });
  return { LEFT: left, RIGHT: right };
}

export function isCommentableLine(file: FileDiff, side: DiffSide, line: number): boolean {
  return commentableLines(file)[side].has(line);
}

/**
 * Validates a line anchor against GitHub's rules; returns why it is invalid, or null.
 * A range must lie within one hunk and start before (or at) its end.
 */
export function lineAnchorError(file: FileDiff, anchor: LineAnchor): string | null {
  const lines = commentableLines(file);
  const end = lines[anchor.side].get(anchor.line);
  if (!end) return `line ${anchor.line} (${anchor.side}) is not part of the diff of ${file.path}`;
  if (anchor.startLine === undefined) return null;
  const startSide = anchor.startSide ?? anchor.side;
  const start = lines[startSide].get(anchor.startLine);
  if (!start) {
    return `line ${anchor.startLine} (${startSide}) is not part of the diff of ${file.path}`;
  }
  if (start.hunk !== end.hunk) return 'a comment range must stay within one hunk';
  if (start.row > end.row) return 'a comment range must start before it ends';
  return null;
}

/** A clicked or selected line in the diff. */
export interface LinePick {
  side: DiffSide;
  line: number;
}

/**
 * Builds the anchor for a selection between two picked lines (in any order). Returns null
 * when the lines cannot form a comment range (outside the diff, or in different hunks).
 */
export function anchorFromPicks(file: FileDiff, a: LinePick, b: LinePick): LineAnchor | null {
  const lines = commentableLines(file);
  const pa = lines[a.side].get(a.line);
  const pb = lines[b.side].get(b.line);
  if (!pa || !pb || pa.hunk !== pb.hunk) return null;
  const [start, end] = pa.row <= pb.row ? [a, b] : [b, a];
  if (start.side === end.side && start.line === end.line) {
    return { side: end.side, line: end.line };
  }
  return { side: end.side, line: end.line, startSide: start.side, startLine: start.line };
}

export interface RepositoryRef {
  host: string;
  owner: string;
  name: string;
}

/** `https://<host>/<owner>/<repo>/blob/<sha>/<path>#L<a>-L<b>` (GitHub renders it as a snippet). */
export function permalink(
  repo: RepositoryRef,
  sha: string,
  path: string,
  lines?: { start: number; end: number },
): string {
  const encodedPath = path.split('/').map(encodeURIComponent).join('/');
  const base = `https://${repo.host}/${repo.owner}/${repo.name}/blob/${sha}/${encodedPath}`;
  if (!lines) return base;
  const start = Math.min(lines.start, lines.end);
  const end = Math.max(lines.start, lines.end);
  return start === end ? `${base}#L${start}` : `${base}#L${start}-L${end}`;
}

/** The permalink goes on its own line first, where GitHub embeds the code. */
export function permalinkCommentBody(link: string, body: string): string {
  return `${link}\n\n${body.trim()}`;
}

/** How a submitted review is filed. */
export type ReviewVerdict = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES';
