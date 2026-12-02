import type { DiffLine, FileDiff, FileStatus, Hunk } from '@graph-review/core';
import { computeDiffHash } from './diff-hash.js';
import { unquoteGitPath } from './quote.js';

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;
const NULL_OID = /^0+$/;
const HEADER_KEYS = [
  'old mode',
  'new mode',
  'deleted file mode',
  'new file mode',
  'similarity index',
  'rename from',
  'rename to',
  'copy from',
  'copy to',
  'index',
  '---',
  '+++',
] as const;

type FileDraft = Omit<FileDiff, 'diffHash' | 'path'>;

/**
 * Parses `git diff` / `git diff-tree -p` output produced with `a/` and `b/` prefixes
 * and `--full-index`. Handles renames, copies, mode changes, binary files, submodules,
 * quoted paths and "\ No newline at end of file" markers.
 */
export function parseUnifiedDiff(text: string): FileDiff[] {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const files: FileDiff[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (!line.startsWith('diff --git ')) {
      i++;
      continue;
    }
    const draft = emptyDraft();
    const fromHeader = parseDiffGitLine(line.slice('diff --git '.length));
    i = parseExtendedHeader(lines, i + 1, draft);
    while (i < lines.length && (lines[i] ?? '').startsWith('@@')) {
      i = parseHunk(lines, i, draft);
    }
    files.push(finalize(draft, fromHeader));
  }
  return files;
}

function emptyDraft(): FileDraft {
  return {
    oldPath: null,
    newPath: null,
    status: 'modified',
    similarity: null,
    oldMode: null,
    newMode: null,
    oldBlob: null,
    newBlob: null,
    binary: false,
    submodule: false,
    additions: 0,
    deletions: 0,
    hunks: [],
  };
}

/** Consumes header lines up to the first hunk or next file; returns the next line index. */
function parseExtendedHeader(lines: string[], start: number, draft: FileDraft): number {
  let i = start;
  for (; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.startsWith('diff --git ') || line.startsWith('@@')) break;
    const key = HEADER_KEYS.find((k) => line.startsWith(`${k} `)) ?? '';
    const value = line.slice(key.length + 1);
    switch (key) {
      case 'old mode':
        draft.oldMode = value;
        break;
      case 'new mode':
        draft.newMode = value;
        break;
      case 'deleted file mode':
        draft.status = 'deleted';
        draft.oldMode = value;
        break;
      case 'new file mode':
        draft.status = 'added';
        draft.newMode = value;
        break;
      case 'similarity index':
        draft.similarity = Number.parseInt(value, 10);
        break;
      case 'rename from':
      case 'copy from':
        draft.status = key === 'rename from' ? 'renamed' : 'copied';
        draft.oldPath = unquoteGitPath(value);
        break;
      case 'rename to':
      case 'copy to':
        draft.newPath = unquoteGitPath(value);
        break;
      case 'index':
        parseIndexLine(value, draft);
        break;
      case '---':
        draft.oldPath = parseSidePath(value, 'a/');
        break;
      case '+++':
        draft.newPath = parseSidePath(value, 'b/');
        break;
      default:
        if (line.startsWith('Binary files ') || line === 'GIT binary patch') draft.binary = true;
    }
  }
  return i;
}

function parseIndexLine(value: string, draft: FileDraft): void {
  const [range = '', mode] = value.split(' ');
  const [oldBlob = '', newBlob = ''] = range.split('..');
  draft.oldBlob = NULL_OID.test(oldBlob) ? null : oldBlob;
  draft.newBlob = NULL_OID.test(newBlob) ? null : newBlob;
  if (mode) {
    draft.oldMode ??= mode;
    draft.newMode ??= mode;
  }
}

function parseSidePath(value: string, prefix: string): string | null {
  // git appends a tab after names containing spaces.
  const raw = value.endsWith('\t') ? value.slice(0, -1) : value;
  if (raw === '/dev/null') return null;
  const path = unquoteGitPath(raw);
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/** Best-effort split of `a/<old> b/<new>`; only used when no other header names the paths. */
function parseDiffGitLine(rest: string): { oldPath: string; newPath: string } {
  if (rest.startsWith('"')) {
    const end = findClosingQuote(rest);
    const oldPath = unquoteGitPath(rest.slice(0, end + 1));
    const newPath = unquoteGitPath(rest.slice(end + 2));
    return { oldPath: stripPrefix(oldPath, 'a/'), newPath: stripPrefix(newPath, 'b/') };
  }
  if (rest.endsWith('"')) {
    const start = rest.lastIndexOf(' "');
    return {
      oldPath: stripPrefix(rest.slice(0, start), 'a/'),
      newPath: stripPrefix(unquoteGitPath(rest.slice(start + 1)), 'b/'),
    };
  }
  // Same path on both sides: "a/P b/P" has length 2 * |P| + 5.
  const half = (rest.length - 5) / 2;
  if (Number.isInteger(half) && rest.slice(2, 2 + half) === rest.slice(5 + half)) {
    const path = rest.slice(2, 2 + half);
    return { oldPath: path, newPath: path };
  }
  const split = rest.indexOf(' b/');
  return { oldPath: stripPrefix(rest.slice(0, split), 'a/'), newPath: rest.slice(split + 3) };
}

function findClosingQuote(s: string): number {
  for (let i = 1; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === '"') return i;
  }
  return s.length - 1;
}

function stripPrefix(path: string, prefix: string): string {
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

function parseHunk(lines: string[], start: number, draft: FileDraft): number {
  const match = HUNK_HEADER.exec(lines[start] ?? '');
  if (!match) return start + 1;
  const hunk: Hunk = {
    oldStart: Number(match[1]),
    oldLines: match[2] === undefined ? 1 : Number(match[2]),
    newStart: Number(match[3]),
    newLines: match[4] === undefined ? 1 : Number(match[4]),
    section: match[5] ?? '',
    lines: [],
  };
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  let oldRemaining = hunk.oldLines;
  let newRemaining = hunk.newLines;
  let i = start + 1;
  const push = (line: DiffLine) => hunk.lines.push(line);
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const marker = line[0];
    if (marker === '\\') {
      const last = hunk.lines.at(-1);
      if (last) last.noNewlineAtEof = true;
      i++;
      continue;
    }
    if (oldRemaining <= 0 && newRemaining <= 0) break;
    const text = line.slice(1);
    if (marker === '+') {
      push({ kind: 'add', text, oldLine: null, newLine: newLine++, noNewlineAtEof: false });
      newRemaining--;
      draft.additions++;
    } else if (marker === '-') {
      push({ kind: 'del', text, oldLine: oldLine++, newLine: null, noNewlineAtEof: false });
      oldRemaining--;
      draft.deletions++;
    } else if (marker === ' ' || line === '') {
      push({
        kind: 'context',
        text,
        oldLine: oldLine++,
        newLine: newLine++,
        noNewlineAtEof: false,
      });
      oldRemaining--;
      newRemaining--;
    } else {
      break;
    }
    i++;
  }
  draft.hunks.push(hunk);
  return i;
}

function finalize(draft: FileDraft, fromHeader: { oldPath: string; newPath: string }): FileDiff {
  // Without ---/+++ lines (binary or mode-only changes) the paths come from the diff --git line.
  if (draft.status !== 'added') draft.oldPath ??= fromHeader.oldPath;
  if (draft.status !== 'deleted') draft.newPath ??= fromHeader.newPath;
  draft.status = refineStatus(draft);
  draft.submodule = draft.oldMode === '160000' || draft.newMode === '160000';
  const path = draft.newPath ?? draft.oldPath ?? fromHeader.newPath;
  return { ...draft, path, diffHash: computeDiffHash({ ...draft, path }) };
}

function refineStatus(draft: FileDraft): FileStatus {
  const objectType = (mode: string | null) => mode?.slice(0, 2);
  if (
    draft.status === 'modified' &&
    draft.oldMode &&
    draft.newMode &&
    objectType(draft.oldMode) !== objectType(draft.newMode)
  ) {
    return 'type-changed';
  }
  return draft.status;
}
