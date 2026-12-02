import type { FileDiff } from '@graph-review/core';
import type { LinePick } from '@graph-review/core/comments';
import { DiffModeEnum, DiffView, SplitSide } from '@git-diff-view/react';
import '@git-diff-view/react/styles/diff-view-pure.css';
import { useMemo, useRef } from 'react';
import { useAction } from '../keymap/KeymapProvider.js';
import type { FileThreads, LineItems } from '../lib/comments.js';
import { LineComments } from './comments/Threads.js';
import { normalizeContent, toUnifiedDiffText } from '../lib/diff-text.js';
import { languageOf } from '../lib/language.js';

export interface DiffViewerProps {
  file: FileDiff;
  /** Full old/new contents enable syntax highlighting with full context and context expansion. */
  oldContent: string | null;
  newContent: string | null;
  mode: 'split' | 'unified';
  wrap: boolean;
  theme: 'light' | 'dark';
  /** Threads and new-comment editors at their lines; null when comments are not inline. */
  lineItems: FileThreads['inline'] | null;
  /** Show the "+" button on diff lines. */
  canAddComment: boolean;
  onAddComment(line: LinePick): void;
}

type ExtendData = Record<string, { data: LineItems }>;

function toExtendData(items: ReadonlyMap<number, LineItems>): ExtendData {
  return Object.fromEntries([...items].map(([line, data]) => [String(line), { data }]));
}

export function DiffViewer(props: DiffViewerProps) {
  const {
    file,
    oldContent,
    newContent,
    mode,
    wrap,
    theme,
    lineItems,
    canAddComment,
    onAddComment,
  } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const data = useMemo(
    () => ({
      oldFile: {
        fileName: file.oldPath ?? file.path,
        fileLang: languageOf(file.oldPath ?? file.path),
        content: oldContent === null ? null : normalizeContent(oldContent),
      },
      newFile: {
        fileName: file.newPath ?? file.path,
        fileLang: languageOf(file.newPath ?? file.path),
        content: newContent === null ? null : normalizeContent(newContent),
      },
      hunks: [toUnifiedDiffText(file)],
    }),
    [file, oldContent, newContent],
  );

  const extendData = useMemo(
    () =>
      lineItems
        ? { oldFile: toExtendData(lineItems.LEFT), newFile: toExtendData(lineItems.RIGHT) }
        : undefined,
    [lineItems],
  );

  useAction('hunk.next', () => jumpToChange(containerRef.current, 1));
  useAction('hunk.prev', () => jumpToChange(containerRef.current, -1));

  return (
    <div className="diff-viewer" ref={containerRef}>
      <DiffView
        key={`${file.path}:${file.diffHash}`}
        data={data}
        diffViewMode={mode === 'split' ? DiffModeEnum.Split : DiffModeEnum.Unified}
        diffViewTheme={theme}
        diffViewHighlight
        diffViewWrap={wrap}
        diffViewFontSize={13}
        diffViewAddWidget={canAddComment}
        onAddWidgetClick={(line, side) =>
          onAddComment({ side: side === SplitSide.old ? 'LEFT' : 'RIGHT', line })
        }
        {...(extendData ? { extendData } : {})}
        renderExtendLine={({ data }: { data: LineItems }) => <LineComments items={data} />}
      />
    </div>
  );
}

/**
 * Scrolls to the next/previous block of changed rows. The renderer marks changed rows
 * with `data-state="diff"`; a block starts where the previous row is not changed.
 */
function jumpToChange(container: HTMLElement | null, direction: 1 | -1): void {
  const scroller = container?.closest('.detail-panel__body');
  if (!container || !scroller) return;
  const rows = Array.from(container.querySelectorAll<HTMLElement>('tr[data-state="diff"]'));
  const starts = rows.filter((row) => {
    const prev = row.previousElementSibling;
    return !(prev instanceof HTMLElement && prev.dataset.state === 'diff');
  });
  const top = scroller.getBoundingClientRect().top;
  const offsets = [
    ...new Set(starts.map((row) => Math.round(row.getBoundingClientRect().top - top))),
  ].sort((a, b) => a - b);
  const margin = 48;
  const target =
    direction === 1
      ? offsets.find((offset) => offset > margin + 1)
      : offsets.filter((offset) => offset < margin - 1).at(-1);
  if (target !== undefined) scroller.scrollBy({ top: target - margin, behavior: 'smooth' });
}
