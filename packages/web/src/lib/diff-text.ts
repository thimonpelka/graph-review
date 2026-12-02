import type { FileDiff } from '@graph-review/core';

/** Line endings are normalized for display; CR-only changes still show as changed lines. */
function display(text: string): string {
  return text.endsWith('\r') ? text.slice(0, -1) : text;
}

/** Rebuilds unified diff text (the input format of the diff renderer) from the parsed model. */
export function toUnifiedDiffText(file: FileDiff): string {
  const oldName = file.oldPath ? `a/${file.oldPath}` : '/dev/null';
  const newName = file.newPath ? `b/${file.newPath}` : '/dev/null';
  const out = [`--- ${oldName}`, `+++ ${newName}`];
  for (const hunk of file.hunks) {
    const section = hunk.section ? ` ${hunk.section}` : '';
    out.push(
      `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@${section}`,
    );
    for (const line of hunk.lines) {
      const prefix = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
      out.push(`${prefix}${display(line.text)}`);
      if (line.noNewlineAtEof) out.push('\\ No newline at end of file');
    }
  }
  return `${out.join('\n')}\n`;
}

export function normalizeContent(content: string): string {
  return content.replaceAll('\r\n', '\n');
}
