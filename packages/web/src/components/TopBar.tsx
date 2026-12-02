import type {
  CommentsStateResponse,
  ReviewSyncInfo,
  SessionInfo,
} from '@graph-review/core/protocol';
import type { ReviewCounter } from '@graph-review/core/review';

export interface TopBarProps {
  session: SessionInfo | null;
  counter: ReviewCounter;
  sync: ReviewSyncInfo | null;
  comments: CommentsStateResponse | null;
  /** The viewer's pending comments. */
  draftCount: number;
  loading: boolean;
  theme: 'light' | 'dark';
  onOpenPicker(): void;
  onNextUnreviewed(): void;
  onRefreshReview(): void;
  onFinishReview(): void;
  onToggleTheme(): void;
}

const COUNTER_RULE =
  'Files viewed in this comparison. Generated files are counted separately and do not ' +
  'count towards N / M; a file that changed since it was viewed is not reviewed.';

const MODE_LABELS: Record<SessionInfo['comparison']['mode'], string> = {
  'three-dot': 'merge-base diff',
  'two-dot': 'direct diff',
  contiguous: 'commit range',
  'non-contiguous': 'combined commits',
  'per-commit': 'per commit (conflict)',
};

export function TopBar({
  session,
  counter,
  sync,
  comments,
  draftCount,
  loading,
  theme,
  onOpenPicker,
  onNextUnreviewed,
  onRefreshReview,
  onFinishReview,
  onToggleTheme,
}: TopBarProps) {
  const pr = session?.scope.pullRequest;
  const comparison = session?.comparison;
  return (
    <header className="top-bar">
      <span className="top-bar__brand">graph-review</span>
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
      <span className="top-bar__counter" title={COUNTER_RULE}>
        reviewed <strong>{counter.reviewed}</strong> / {counter.total}
        {counter.generated.total > 0 && (
          <span className="muted">
            {' '}
            · generated {counter.generated.reviewed}/{counter.generated.total}
          </span>
        )}
        <span className="top-bar__meter" aria-hidden="true">
          <span style={{ width: `${(counter.reviewed / Math.max(1, counter.total)) * 100}%` }} />
        </span>
      </span>
      <button
        type="button"
        className="top-bar__button"
        onClick={onNextUnreviewed}
        disabled={counter.reviewed === counter.total}
        title="Next unreviewed file (n)"
      >
        Next unreviewed ›
      </button>
      {sync && <SyncIndicator sync={sync} onRefresh={onRefreshReview} />}
      {comments?.readOnly && (
        <span
          className="sync sync--local"
          title="Started with --read-only-github: nothing is written to GitHub"
        >
          read-only
        </span>
      )}
      {comments && !comments.unavailable && (
        <button
          type="button"
          className="top-bar__button top-bar__finish"
          onClick={onFinishReview}
          title={`Finish your review (f)${comments.fetchedAt ? `. Threads fetched ${new Date(comments.fetchedAt).toLocaleTimeString()}` : ''}`}
        >
          Finish review
          {draftCount > 0 && <span className="top-bar__count">{draftCount}</span>}
        </button>
      )}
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

function SyncIndicator({ sync, onRefresh }: { sync: ReviewSyncInfo; onRefresh(): void }) {
  if (sync.mode === 'local') {
    return (
      <span className="sync sync--local" title="Viewed state is stored on this machine only">
        local
      </span>
    );
  }
  const pending = sync.pending > 0 ? ` · saving ${sync.pending}` : '';
  const title =
    sync.status === 'error'
      ? `GitHub viewed state could not be loaded: ${sync.error ?? 'unknown error'}. Local state is shown. Click to retry (r).`
      : `Viewed state is synced with GitHub${sync.fetchedAt ? `, fetched ${new Date(sync.fetchedAt).toLocaleTimeString()}` : ''}. Click to refresh (r).`;
  return (
    <button
      type="button"
      className={`sync sync--${sync.status ?? 'ok'}`}
      onClick={onRefresh}
      title={title}
    >
      {sync.status === 'loading' ? (
        <span className="spinner" aria-label="Syncing" />
      ) : (
        <span aria-hidden="true">{sync.status === 'error' ? '⚠' : '⟳'}</span>
      )}
      GitHub{pending}
    </button>
  );
}
