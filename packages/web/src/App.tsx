import type { EdgeEndpoint, GraphEdge } from '@graph-review/core';
import { commentCountsByPath } from '@graph-review/core/comments';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { useComments } from './api/useComments.js';
import { useGraph } from './api/useGraph.js';
import { useReviewSession } from './api/useReviewSession.js';
import { useReviewState } from './api/useReviewState.js';
import { CommitPicker } from './components/CommitPicker.js';
import {
  CommentsContext,
  useDraftStore,
  type CommentsUi,
} from './components/comments/CommentsContext.js';
import { FinishReview } from './components/comments/FinishReview.js';
import { DetailPanel } from './components/DetailPanel.js';
import { HelpOverlay } from './components/HelpOverlay.js';
import { HintBar } from './components/HintBar.js';
import { FileListOverview } from './components/overview/FileListOverview.js';
import type { RelationItem, Relations } from './components/RelationList.js';
import { TopBar } from './components/TopBar.js';
import type { GraphFocus } from './graph/GraphCanvas.js';
import { GraphOverview } from './graph/GraphOverview.js';
import { GraphModel } from './graph/model.js';
import type { GraphReview } from './graph/nodes.js';
import { useAction, KeymapProvider } from './keymap/KeymapProvider.js';
import type { KeyContext } from './keymap/registry.js';
import { draftCommentCount, writeBlocker } from './lib/comments.js';
import { flattenGroups, groupFiles, sameFile, stepFile, type FileRef } from './lib/file-groups.js';
import { LayersContext, useLayerHighlight, type LayerHighlight } from './lib/layers.js';
import { needsReview, nextUnreviewed, reviewCounter, reviewOf } from './lib/review.js';
import { usePersistentState } from './lib/usePersistentState.js';
import {
  poppedOutPane,
  usePopOuts,
  usePopOutWindow,
  useSharedState,
  type PaneId,
} from './lib/windows.js';

type Pane = 'overview' | 'diff';
type Overlay = 'none' | 'picker' | 'help' | 'finish';
type Theme = 'light' | 'dark';
type OverviewMode = 'graph' | 'list';

interface Selection extends FileRef {
  symbolId: string | null;
}

const prefersDark = () => window.matchMedia('(prefers-color-scheme: dark)').matches;

/** The pane this window shows when it is a pop-out; fixed for the window's lifetime. */
const POPPED_OUT = poppedOutPane();
const PANE_LABELS: Record<PaneId, string> = { graph: 'Overview', detail: 'Diff' };

export function App() {
  const [pane, setPane] = useState<Pane>(POPPED_OUT === 'detail' ? 'diff' : 'overview');
  const [overlay, setOverlay] = useState<Overlay>('none');
  const [editorFocused, setEditorFocused] = useState(false);
  const context: KeyContext = overlay !== 'none' ? overlay : editorFocused ? 'editor' : pane;
  return (
    <KeymapProvider context={context}>
      <Workspace
        pane={pane}
        setPane={setPane}
        overlay={overlay}
        setOverlay={setOverlay}
        setEditorFocused={setEditorFocused}
      />
    </KeymapProvider>
  );
}

interface WorkspaceProps {
  pane: Pane;
  setPane(pane: Pane): void;
  overlay: Overlay;
  setOverlay(overlay: Overlay): void;
  setEditorFocused(focused: boolean): void;
}

interface Notice {
  id: number;
  message: string;
  url: string | null;
}

function relationItems(
  model: GraphModel,
  edges: readonly GraphEdge[],
  end: 'from' | 'to',
): RelationItem[] {
  const seen = new Set<string>();
  const items: RelationItem[] = [];
  for (const edge of edges) {
    const target: EdgeEndpoint = edge[end];
    if (seen.has(target.symbolId)) continue;
    seen.add(target.symbolId);
    const symbol = model.symbol(target.symbolId);
    items.push({
      key: target.symbolId,
      path: target.path,
      symbolId: target.symbolId,
      label: symbol?.name ?? target.symbolId,
      file: target.path.slice(target.path.lastIndexOf('/') + 1),
      kind: edge.kind,
      confidence: edge.confidence,
    });
  }
  return items;
}

function Workspace({ pane, setPane, overlay, setOverlay, setEditorFocused }: WorkspaceProps) {
  const { session, files, loading, error, select, reload } = useReviewSession();
  // Shared with pop-out windows, which register after these hooks (see usePopOutWindow).
  const [selected, setSelected] = useSharedState<Selection | null>('selection', null);
  const [focus, setFocus] = useSharedState<GraphFocus | null>('focus', null);
  const [graphOrder, setGraphOrder] = useSharedState<string[]>('graphOrder', []);
  const popOuts = usePopOuts();
  usePopOutWindow(POPPED_OUT);
  const [overviewMode, setOverviewMode] = usePersistentState<OverviewMode>('overview', 'graph');
  const [mode, setMode] = usePersistentState<'split' | 'unified'>('diffMode', 'split');
  const [wrap, setWrap] = usePersistentState('diffWrap', false);
  const [theme, setTheme] = usePersistentState<Theme>('theme', prefersDark() ? 'dark' : 'light');

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  const layers = useLayerHighlight(session?.config.layers);

  const changeSets = useMemo(() => (files ? groupFiles(files) : []), [files]);
  const order = useMemo(() => flattenGroups(changeSets), [changeSets]);
  const revision = session
    ? session.comparison.changeSets.map((cs) => `${cs.id}:${cs.baseRev}..${cs.headRev}`).join(' ')
    : null;
  const reviewState = useReviewState(revision);
  const { review, setViewed, setSymbolChecked } = reviewState;
  const { comments, loadError: commentsError, actions: commentActions } = useComments(revision);
  const pullRequest = session?.scope.pullRequest ?? null;
  const { store: draftStore, map: draftMap } = useDraftStore(
    pullRequest ? `${session?.repo.root}#${pullRequest.number}` : null,
  );
  const [notice, setNotice] = useState<Notice | null>(null);
  const notify = useCallback((message: string, url: string | null = null) => {
    setNotice((previous) => ({ id: (previous?.id ?? 0) + 1, message, url }));
  }, []);
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), notice.url ? 12_000 : 6000);
    return () => clearTimeout(timer);
  }, [notice]);
  const commentsUi = useMemo<CommentsUi>(
    () => ({
      comments,
      actions: commentActions,
      drafts: draftStore,
      draftMap,
      blocker: writeBlocker(comments),
      notify,
      setEditorFocused,
    }),
    [comments, commentActions, draftStore, draftMap, notify, setEditorFocused],
  );
  const commentCounts = useMemo(
    () => commentCountsByPath(comments?.threads ?? []),
    [comments?.threads],
  );
  const commentsAvailable = !!comments && !comments.unavailable;
  const refresh = () => {
    if (review?.sync.mode === 'github') reviewState.refresh();
    if (commentsAvailable) commentActions.refresh();
  };
  const counter = useMemo(() => reviewCounter(changeSets, review), [changeSets, review]);
  const graphChangeSetId =
    (selected && changeSets.some((cs) => cs.id === selected.changeSetId)
      ? selected.changeSetId
      : null) ??
    changeSets[0]?.id ??
    null;
  const graph = useGraph(overviewMode === 'graph' ? graphChangeSetId : null, revision);
  const model = useMemo(() => (graph.data ? new GraphModel(graph.data.graph) : null), [graph.data]);
  // Fit the graph to the view for another comparison, not when a reload replaces it.
  const fitKey = session
    ? `${graphChangeSetId}|${session.comparison.isFullScope ? 'scope' : session.comparison.commits.join(',')}`
    : '';

  const graphFiles = review?.changeSets.find((cs) => cs.id === graphChangeSetId)?.files ?? null;
  // A joined key keeps the set stable across review updates that do not change it.
  const reviewedKey = Object.entries(graphFiles ?? {})
    .filter(([, file]) => file.status === 'viewed')
    .map(([path]) => path)
    .sort()
    .join('\n');
  const reviewed = useMemo(
    () => new Set(reviewedKey ? reviewedKey.split('\n') : []),
    [reviewedKey],
  );
  const graphReview = useMemo<GraphReview | null>(
    () =>
      graphFiles && graphChangeSetId
        ? {
            files: graphFiles,
            comments: commentCounts,
            setViewed: (paths, viewed) => setViewed(graphChangeSetId, paths, viewed),
            setSymbolChecked: (path, symbolId, checked) =>
              setSymbolChecked({ changeSetId: graphChangeSetId, path }, symbolId, checked),
          }
        : null,
    [graphFiles, graphChangeSetId, commentCounts, setViewed, setSymbolChecked],
  );
  const onGraphOrder = useCallback((paths: string[]) => setGraphOrder(paths), [setGraphOrder]);

  const firstFile = useMemo<Selection | null>(
    () => (order[0] ? { ...order[0], symbolId: null } : null),
    [order],
  );
  const inDiff = (ref: FileRef | null) => !!ref && order.some((f) => sameFile(f, ref));
  // Keep the selection valid when the comparison changes; graph context files are valid too.
  const current: Selection | null =
    selected &&
    (inDiff(selected) ||
      (selected.changeSetId === graphChangeSetId && !!model?.files.has(selected.path)))
      ? selected
      : firstFile;
  const changeSet = changeSets.find((cs) => cs.id === current?.changeSetId) ?? null;
  const symbol = current?.symbolId && model ? (model.symbol(current.symbolId) ?? null) : null;
  const relations = useMemo<Relations | null>(() => {
    if (!model || !current || !model.files.has(current.path)) return null;
    return {
      calls: relationItems(model, model.callees(current.path, current.symbolId), 'to'),
      calledBy: relationItems(model, model.callers(current.path, current.symbolId), 'from'),
    };
  }, [model, current]);

  const selectPath = (path: string, symbolId: string | null) => {
    if (graphChangeSetId) setSelected({ changeSetId: graphChangeSetId, path, symbolId });
  };
  const navigate = (path: string, symbolId: string | null) => {
    selectPath(path, symbolId);
    setFocus((previous) => ({ path, symbolId, seq: (previous?.seq ?? 0) + 1 }));
  };
  const stepList = (delta: number) => {
    const next = stepFile(order, current, delta);
    if (!next) return;
    setSelected({ ...next, symbolId: null });
    if (overviewMode === 'graph') navigate(next.path, null);
  };

  const currentReview = inDiff(current) ? reviewOf(review, current) : null;
  const categories = useMemo(
    () =>
      new Map(
        changeSets.flatMap((cs) =>
          cs.groups.flatMap((g) => g.files.map((f) => [`${cs.id}\0${f.path}`, f.category])),
        ),
      ),
    [changeSets],
  );
  const goToNextUnreviewed = () => {
    // Graph: cards in visual (call) order first; the list order covers everything else.
    const graphRefs =
      overviewMode === 'graph' && graphChangeSetId
        ? graphOrder.map((path) => ({ changeSetId: graphChangeSetId, path }))
        : [];
    const seen = new Set(graphRefs.map((ref) => ref.path));
    const sequence = [
      ...graphRefs,
      ...order.filter((ref) => ref.changeSetId !== graphChangeSetId || !seen.has(ref.path)),
    ];
    const next = nextUnreviewed(sequence, current, (ref) => {
      const category = categories.get(`${ref.changeSetId}\0${ref.path}`);
      const status = reviewOf(review, ref)?.status;
      return !!category && !!status && needsReview({ category, status });
    });
    if (!next) return;
    setSelected({ ...next, symbolId: null });
    if (overviewMode === 'graph') navigate(next.path, null);
  };
  const toggleViewed = () => {
    if (current && currentReview) {
      setViewed(current.changeSetId, [current.path], currentReview.status !== 'viewed');
    }
  };

  useAction('review.nextUnreviewed', goToNextUnreviewed, !!review);
  useAction('review.toggleViewed', toggleViewed, !!currentReview);
  useAction('review.refresh', refresh, review?.sync.mode === 'github' || commentsAvailable);
  useAction('review.finish', () => setOverlay('finish'), commentsAvailable);
  useAction('file.next', () => stepList(1));
  useAction('file.prev', () => stepList(-1));
  useAction('overview.down', () => stepList(1), overviewMode === 'list');
  useAction('overview.up', () => stepList(-1), overviewMode === 'list');
  useAction('overview.open', () => setPane('diff'));
  useAction('overview.toggleMode', () =>
    setOverviewMode(overviewMode === 'graph' ? 'list' : 'graph'),
  );
  useAction('focus.toggle', () => setPane(pane === 'overview' ? 'diff' : 'overview'));
  useAction('diff.toggleMode', () => setMode(mode === 'split' ? 'unified' : 'split'));
  useAction('diff.toggleWrap', () => setWrap(!wrap));
  useAction('picker.open', () => setOverlay('picker'), !!session);
  useAction('theme.toggle', () => setTheme(theme === 'dark' ? 'light' : 'dark'));
  useAction('help.toggle', () => setOverlay('help'));
  useAction('review.reload', () => void reload(), !!session);

  const showGraph = POPPED_OUT ? POPPED_OUT === 'graph' : !popOuts.popped.has('graph');
  const showDetail = POPPED_OUT ? POPPED_OUT === 'detail' : !popOuts.popped.has('detail');
  const toggleWindow = (target: PaneId) => {
    if (POPPED_OUT) window.close();
    else if (popOuts.popped.has(target)) popOuts.dock(target);
    else if (!popOuts.popOut(target)) {
      notify('The browser blocked the pop-out window; allow pop-ups for this page.');
    }
  };
  useAction('window.popOut', () => toggleWindow(pane === 'overview' ? 'graph' : 'detail'));
  const windowButton = (target: PaneId) => (
    <button
      type="button"
      className="window-button"
      title={POPPED_OUT ? 'Dock into the main window (o)' : 'Open in its own window (o)'}
      onClick={() => toggleWindow(target)}
    >
      {POPPED_OUT ? 'Dock' : 'Pop out'}
    </button>
  );
  useEffect(() => {
    if (POPPED_OUT) document.title = `${PANE_LABELS[POPPED_OUT]} · graph-review`;
  }, []);

  const fullScope =
    !!session && session.comparison.isFullScope && session.comparison.changeSets.length === 1;
  const remoteMoved =
    comments?.remoteHeadSha && comments.headSha && comments.remoteHeadSha !== comments.headSha;

  return (
    <Providers comments={commentsUi} layers={layers}>
      <div className="app">
        <TopBar
          session={session}
          counter={counter}
          sync={review?.sync ?? null}
          comments={comments}
          draftCount={draftCommentCount(comments)}
          loading={loading}
          theme={theme}
          onOpenPicker={() => setOverlay('picker')}
          onNextUnreviewed={goToNextUnreviewed}
          onRefreshReview={refresh}
          onFinishReview={() => setOverlay('finish')}
          onToggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
        />
        {error && <div className="banner banner--error">{error}</div>}
        {(commentsError ?? (comments?.status === 'error' ? comments.error : null)) && (
          <div className="banner banner--error">
            Review threads could not be loaded from GitHub: {commentsError ?? comments?.error}.
            Press r to retry.
          </div>
        )}
        {remoteMoved && (
          <div className="banner banner--warning banner--action">
            <span>
              The pull request has new commits on GitHub (head {comments.remoteHeadSha?.slice(0, 8)}
              ); this session shows {comments.headSha?.slice(0, 8)}. Reload to review them: your
              selection and drafts stay, and files changed since you viewed them are flagged.
            </span>
            <button
              type="button"
              className="primary"
              disabled={loading}
              onClick={() => void reload()}
            >
              {loading ? 'Reloading…' : 'Reload'}
            </button>
          </div>
        )}
        {!POPPED_OUT &&
          showGraph !== showDetail &&
          [...popOuts.popped].map((popped) => (
            <div key={popped} className="banner banner--action">
              <span>{PANE_LABELS[popped]} is open in its own window.</span>
              <button type="button" onClick={() => popOuts.dock(popped)}>
                Dock
              </button>
            </div>
          ))}
        {reviewState.error && (
          <div className="banner banner--error banner--dismissible" role="alert">
            {reviewState.error}
            <button type="button" className="link-button" onClick={reviewState.dismissError}>
              Dismiss
            </button>
          </div>
        )}
        {session?.comparison.conflict && (
          <div className="banner banner--warning">
            The selected commits do not apply cleanly (
            {session.comparison.conflict.commit.slice(0, 8)} conflicts in{' '}
            {session.comparison.conflict.paths.join(', ')}). Showing each commit separately.
          </div>
        )}
        {session?.config.error && (
          <div className="banner banner--warning">
            .graph-review.yml is invalid, using defaults: {session.config.error}
          </div>
        )}
        <Panes
          graph={
            showGraph && (
              <div className="pane pane--overview" onMouseDown={() => setPane('overview')}>
                <div className="overview-toolbar">
                  <div className="segmented" role="group" aria-label="Overview">
                    <button
                      type="button"
                      aria-pressed={overviewMode === 'graph'}
                      onClick={() => setOverviewMode('graph')}
                    >
                      Graph
                    </button>
                    <button
                      type="button"
                      aria-pressed={overviewMode === 'list'}
                      onClick={() => setOverviewMode('list')}
                    >
                      Files
                    </button>
                  </div>
                  {overviewMode === 'graph' && changeSets.length > 1 && (
                    <select
                      value={graphChangeSetId ?? ''}
                      onChange={(event) => {
                        const first = changeSets.find((cs) => cs.id === event.target.value);
                        const ref = first && flattenGroups([first])[0];
                        if (ref) setSelected({ ...ref, symbolId: null });
                      }}
                    >
                      {changeSets.map((cs) => (
                        <option key={cs.id} value={cs.id}>
                          {cs.label}
                        </option>
                      ))}
                    </select>
                  )}
                  <span className="spacer" />
                  {windowButton('graph')}
                </div>
                {files && files.changeSets.every((cs) => cs.files.length === 0) ? (
                  <div className="notice">No changes in this comparison.</div>
                ) : overviewMode === 'graph' ? (
                  <GraphOverview
                    model={model}
                    loaded={graph.data}
                    stale={graph.stale}
                    fitKey={fitKey}
                    progress={graph.progress}
                    error={graph.error}
                    selection={current && current.changeSetId === graphChangeSetId ? current : null}
                    focus={focus}
                    theme={theme}
                    reviewed={reviewed}
                    review={graphReview}
                    onOrder={onGraphOrder}
                    onSelect={selectPath}
                    onNavigate={navigate}
                  />
                ) : (
                  <FileListOverview
                    changeSets={changeSets}
                    selected={current}
                    focused={pane === 'overview'}
                    review={review}
                    commentCounts={commentCounts}
                    onSelect={(ref) => setSelected({ ...ref, symbolId: null })}
                    onSetViewed={setViewed}
                  />
                )}
              </div>
            )
          }
          detail={
            showDetail && (
              <div className="pane" onMouseDown={() => setPane('diff')}>
                <DetailPanel
                  windowButton={windowButton('detail')}
                  selected={current}
                  symbol={symbol}
                  changeSet={changeSet}
                  inDiff={inDiff(current)}
                  fullScope={fullScope}
                  relations={relations}
                  review={currentReview}
                  focused={pane === 'diff'}
                  mode={mode}
                  wrap={wrap}
                  theme={theme}
                  onModeChange={setMode}
                  onNavigate={navigate}
                  onViewedChange={(viewed) =>
                    current && setViewed(current.changeSetId, [current.path], viewed)
                  }
                />
              </div>
            )
          }
          placeholder={
            <div className="docked-placeholder">
              Both panes are open in their own windows.
              <div>
                <button type="button" onClick={() => popOuts.dock('graph')}>
                  Dock overview
                </button>{' '}
                <button type="button" onClick={() => popOuts.dock('detail')}>
                  Dock diff
                </button>
              </div>
            </div>
          }
        />
        <HintBar />
        {overlay === 'picker' && session && (
          <CommitPicker
            session={session}
            onClose={() => setOverlay('none')}
            onApply={(request) => {
              setOverlay('none');
              void select(request);
            }}
          />
        )}
        {overlay === 'help' && <HelpOverlay onClose={() => setOverlay('none')} />}
        {overlay === 'finish' && <FinishReview onClose={() => setOverlay('none')} />}
        {notice && (
          <div className="toast" role="status" key={notice.id}>
            {notice.message}
            {notice.url && (
              <a href={notice.url} target="_blank" rel="noreferrer">
                Open on GitHub
              </a>
            )}
            <button type="button" className="link-button" onClick={() => setNotice(null)}>
              ✕
            </button>
          </div>
        )}
      </div>
    </Providers>
  );
}

function Providers({
  comments,
  layers,
  children,
}: {
  comments: CommentsUi;
  layers: LayerHighlight;
  children: ReactNode;
}) {
  return (
    <CommentsContext.Provider value={comments}>
      <LayersContext.Provider value={layers}>{children}</LayersContext.Provider>
    </CommentsContext.Provider>
  );
}

/** Side by side and resizable when both panes are shown; a lone pane takes the whole width. */
function Panes({
  graph,
  detail,
  placeholder,
}: {
  graph: ReactNode;
  detail: ReactNode;
  placeholder: ReactNode;
}) {
  if (graph && detail) {
    return (
      <Group orientation="horizontal" className="workspace">
        <Panel defaultSize="55" minSize={260} className="workspace__panel">
          {graph}
        </Panel>
        <Separator className="workspace__separator" />
        <Panel minSize={320} className="workspace__panel">
          {detail}
        </Panel>
      </Group>
    );
  }
  return <div className="workspace workspace--single">{graph || detail || placeholder}</div>;
}
