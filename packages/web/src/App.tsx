import { useEffect, useMemo, useState, type ComponentType } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { useReviewSession } from './api/useReviewSession.js';
import { CommitPicker } from './components/CommitPicker.js';
import { DetailPanel } from './components/DetailPanel.js';
import { HelpOverlay } from './components/HelpOverlay.js';
import { HintBar } from './components/HintBar.js';
import { FileListOverview } from './components/overview/FileListOverview.js';
import type { OverviewProps } from './components/overview/types.js';
import { TopBar } from './components/TopBar.js';
import { useAction, KeymapProvider } from './keymap/KeymapProvider.js';
import type { KeyContext } from './keymap/registry.js';
import { flattenGroups, groupFiles, stepFile, type FileRef } from './lib/file-groups.js';
import { usePersistentState } from './lib/usePersistentState.js';

type Pane = 'overview' | 'diff';
type Overlay = 'none' | 'picker' | 'help';
type Theme = 'light' | 'dark';

/** Left-hand overview; M2 replaces this with the graph canvas. */
const Overview: ComponentType<OverviewProps> = FileListOverview;

const prefersDark = () => window.matchMedia('(prefers-color-scheme: dark)').matches;

export function App() {
  const [pane, setPane] = useState<Pane>('overview');
  const [overlay, setOverlay] = useState<Overlay>('none');
  const context: KeyContext = overlay === 'none' ? pane : overlay;
  return (
    <KeymapProvider context={context}>
      <Workspace pane={pane} setPane={setPane} overlay={overlay} setOverlay={setOverlay} />
    </KeymapProvider>
  );
}

interface WorkspaceProps {
  pane: Pane;
  setPane(pane: Pane): void;
  overlay: Overlay;
  setOverlay(overlay: Overlay): void;
}

function Workspace({ pane, setPane, overlay, setOverlay }: WorkspaceProps) {
  const { session, files, loading, error, select } = useReviewSession();
  const [selected, setSelected] = useState<FileRef | null>(null);
  const [mode, setMode] = usePersistentState<'split' | 'unified'>('diffMode', 'split');
  const [wrap, setWrap] = usePersistentState('diffWrap', false);
  const [theme, setTheme] = usePersistentState<Theme>('theme', prefersDark() ? 'dark' : 'light');

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const changeSets = useMemo(() => (files ? groupFiles(files) : []), [files]);
  const order = useMemo(() => flattenGroups(changeSets), [changeSets]);
  const totalFiles = order.length;

  // Keep the selection valid when the comparison changes.
  const current =
    selected &&
    order.some((f) => f.changeSetId === selected.changeSetId && f.path === selected.path)
      ? selected
      : (order[0] ?? null);
  const changeSet = changeSets.find((cs) => cs.id === current?.changeSetId) ?? null;

  const step = (delta: number) => setSelected(stepFile(order, current, delta));
  useAction('file.next', () => step(1));
  useAction('file.prev', () => step(-1));
  useAction('overview.down', () => step(1));
  useAction('overview.up', () => step(-1));
  useAction('overview.open', () => setPane('diff'));
  useAction('focus.toggle', () => setPane(pane === 'overview' ? 'diff' : 'overview'));
  useAction('diff.toggleMode', () => setMode(mode === 'split' ? 'unified' : 'split'));
  useAction('diff.toggleWrap', () => setWrap(!wrap));
  useAction('picker.open', () => setOverlay('picker'), !!session);
  useAction('theme.toggle', () => setTheme(theme === 'dark' ? 'light' : 'dark'));
  useAction('help.toggle', () => setOverlay('help'));

  return (
    <div className="app">
      <TopBar
        session={session}
        totalFiles={totalFiles}
        loading={loading}
        theme={theme}
        onOpenPicker={() => setOverlay('picker')}
        onToggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
      />
      {error && <div className="banner banner--error">{error}</div>}
      {session?.comparison.conflict && (
        <div className="banner banner--warning">
          The selected commits do not apply cleanly (
          {session.comparison.conflict.commit.slice(0, 8)} conflicts in{' '}
          {session.comparison.conflict.paths.join(', ')}). Showing each commit separately.
        </div>
      )}
      {session?.config.error && (
        <div className="banner banner--warning">
          .review-tool.yml is invalid, using defaults: {session.config.error}
        </div>
      )}
      <Group orientation="horizontal" className="workspace">
        <Panel defaultSize="32" minSize={220} className="workspace__panel">
          <div className="pane" onMouseDown={() => setPane('overview')}>
            {files && files.changeSets.every((cs) => cs.files.length === 0) ? (
              <div className="notice">No changes in this comparison.</div>
            ) : (
              <Overview
                changeSets={changeSets}
                selected={current}
                focused={pane === 'overview'}
                onSelect={(ref) => setSelected(ref)}
              />
            )}
          </div>
        </Panel>
        <Separator className="workspace__separator" />
        <Panel minSize={320} className="workspace__panel">
          <div className="pane" onMouseDown={() => setPane('diff')}>
            <DetailPanel
              selected={current}
              changeSet={changeSet}
              focused={pane === 'diff'}
              mode={mode}
              wrap={wrap}
              theme={theme}
              onModeChange={setMode}
            />
          </div>
        </Panel>
      </Group>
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
    </div>
  );
}
