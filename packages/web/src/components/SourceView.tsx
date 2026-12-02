import { normalizeContent } from '../lib/diff-text.js';

export interface SourceViewProps {
  content: string;
  /** Lines to emphasize (the selected symbol). */
  highlight: { startLine: number; endLine: number } | null;
}

/** Read-only file content with line numbers, for unchanged context files. */
export function SourceView({ content, highlight }: SourceViewProps) {
  const lines = normalizeContent(content).split('\n');
  if (lines.at(-1) === '') lines.pop();
  return (
    <div className="source-view">
      {lines.map((text, index) => {
        const line = index + 1;
        const marked =
          highlight !== null && line >= highlight.startLine && line <= highlight.endLine;
        return (
          <div key={line} className={`source-view__line${marked ? ' is-marked' : ''}`}>
            <span className="source-view__number" data-source-line={line}>
              {line}
            </span>
            <span className="source-view__text">{text || ' '}</span>
          </div>
        );
      })}
    </div>
  );
}
