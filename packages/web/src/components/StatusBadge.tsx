import type { FileStatus } from '@graph-review/core';

const LETTERS: Record<FileStatus, string> = {
  added: 'A',
  deleted: 'D',
  modified: 'M',
  renamed: 'R',
  copied: 'C',
  'type-changed': 'T',
};

export function StatusBadge({ status }: { status: FileStatus }) {
  return (
    <span className={`status-badge status-badge--${status}`} title={status}>
      {LETTERS[status]}
    </span>
  );
}
