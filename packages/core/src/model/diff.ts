/** Status of a file between the two sides of a change set (mirrors git's A/D/M/R/C/T). */
export type FileStatus = 'added' | 'deleted' | 'modified' | 'renamed' | 'copied' | 'type-changed';

/** How a file is presented: regular source, a test, or generated code. */
export type FileCategory = 'source' | 'test' | 'generated';

export type DiffLineKind = 'context' | 'add' | 'del';

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  /** 1-based line number on the old side; null for added lines. */
  oldLine: number | null;
  /** 1-based line number on the new side; null for deleted lines. */
  newLine: number | null;
  /** Set when git reported "\ No newline at end of file" after this line. */
  noNewlineAtEof: boolean;
}

export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Text after the closing `@@` (usually the enclosing function signature). */
  section: string;
  lines: DiffLine[];
}

export interface FileDiff {
  /** Display path: the new path, or the old path for deletions. */
  path: string;
  oldPath: string | null;
  newPath: string | null;
  status: FileStatus;
  /** Rename/copy similarity in percent. */
  similarity: number | null;
  oldMode: string | null;
  newMode: string | null;
  oldBlob: string | null;
  newBlob: string | null;
  binary: boolean;
  /** True for submodule (gitlink) entries. */
  submodule: boolean;
  additions: number;
  deletions: number;
  /** Stable hash of the change itself; used to detect "changed since viewed". */
  diffHash: string;
  hunks: Hunk[];
}

export type FileDiffSummary = Omit<FileDiff, 'hunks'>;

export function summarizeFileDiff(file: FileDiff): FileDiffSummary {
  const { hunks: _hunks, ...summary } = file;
  return summary;
}
