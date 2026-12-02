import type { SessionInfo } from '@review-tool/core/protocol';

export interface TopBarProps {
  session: SessionInfo | null;
  totalFiles: number;
  loading: boolean;
  theme: 'light' | 'dark';
  onOpenPicker(): void;
  onToggleTheme(): void;
}

const MODE_LABELS: Record<SessionInfo['comparison']['mode'], string> = {
  'three-dot': 'merge-base diff',
  'two-dot': 'direct diff',
  contiguous: 'commit range',
  'non-contiguous': 'combined commits',
  'per-commit': 'per commit (conflict)',
};

export function TopBar({
  session,
  totalFiles,
  loading,
  theme,
  onOpenPicker,
  onToggleTheme,
}: TopBarProps) {
  const pr = session?.scope.pullRequest;
  const comparison = session?.comparison;
  return (
    <header className="top-bar">
      <span className="top-bar__brand">review-tool</span>
      <span className="top-bar__repo">{session?.repo.name}</span>
      {pr ? (
        <a
          className="top-bar__scope"
          href={pr.url}
          target="_blank"
          rel="noreferrer"
          title={pr.title}
        >
          #{pr.number} {pr.title}
        </a>
      ) : (
        <span className="top-bar__scope">{session?.scope.label}</span>
      )}
      <button
        type="button"
        className="top-bar__picker"
        onClick={onOpenPicker}
        disabled={!session}
        title="Select commits (p)"
      >
        {comparison
          ? comparison.isFullScope
            ? `All ${comparison.commits.length} commits`
            : comparison.label
          : '…'}
        <span className="muted"> · {comparison ? MODE_LABELS[comparison.mode] : ''}</span>
        <span className="top-bar__caret">▾</span>
      </button>
      {loading && <span className="spinner" aria-label="Loading" />}
      <span className="spacer" />
      <span className="top-bar__counter" title="Review state arrives in M3">
        reviewed <strong>0</strong> / {totalFiles}
      </span>
      <button
        type="button"
        className="icon-button"
        onClick={onToggleTheme}
        title="Toggle theme (t)"
      >
        {theme === 'dark' ? '☀' : '☾'}
      </button>
    </header>
  );
}
