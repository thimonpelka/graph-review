export type FileReviewStatus = 'unreviewed' | 'viewed' | 'changed-since-viewed';

/** Identity under which a local viewed mark is stored. */
export interface FileReviewKey {
  repo: string;
  baseSha: string;
  headSha: string;
  path: string;
  diffHash: string;
}

export interface FileReviewState {
  path: string;
  status: FileReviewStatus;
  diffHash: string;
  viewedAt: string | null;
  source: 'local' | 'github';
  /** Optional per-symbol ticks inside a card. */
  checkedSymbols: string[];
}

export interface ReviewState {
  files: Record<string, FileReviewState>;
  reviewed: number;
  total: number;
}
