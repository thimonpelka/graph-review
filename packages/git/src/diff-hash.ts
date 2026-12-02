import { createHash } from 'node:crypto';
import type { FileDiff } from '@graph-review/core';

/**
 * Hashes what changed in a file, not where: hunk line numbers are excluded so unrelated
 * edits elsewhere in the base do not invalidate a "viewed" mark.
 */
export function computeDiffHash(file: Omit<FileDiff, 'diffHash'>): string {
  const hash = createHash('sha256');
  hash.update(
    [
      file.status,
      file.oldPath ?? '',
      file.newPath ?? '',
      file.oldMode ?? '',
      file.newMode ?? '',
    ].join('\0'),
  );
  if (file.binary || file.submodule) {
    hash.update(`\0${file.oldBlob ?? ''}\0${file.newBlob ?? ''}`);
  }
  for (const hunk of file.hunks) {
    hash.update('\0@@');
    for (const line of hunk.lines) {
      hash.update(`\n${line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}${line.text}`);
      if (line.noNewlineAtEof) hash.update('\n\\');
    }
  }
  return hash.digest('hex').slice(0, 32);
}
