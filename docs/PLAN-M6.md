# M6 plan: navigation, layer highlighting, review fixes

Agreed in a planning session on 2026-12-03. Work packages (WP) are split so WP1–WP3 can be built
in parallel (separate worktrees); WP4 runs after them. Each WP lists the files it owns; touch
other WPs' files only where noted, and keep such edits small (append-only where possible).

Definition of done for every WP: `npm run typecheck`, `npm test`, `npm run lint` and
`npm run format:check` pass; new logic has Vitest coverage; README keybinding table and help
texts (`keymap/actions.ts` descriptions) match the behavior.

## Decisions

| Topic                | Decision                                                                                                                                                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `N`                  | Back through the history of visited files (browser Back). Every change of the selected file is recorded (`n`, `j`/`k`, clicks, callers/callees, `V`). Visited files that were since marked viewed are still visited.                      |
| `n` after `N`        | Forward through the history first (browser Forward); at the newest entry, next unreviewed as today. Any other navigation while back in history truncates the forward part.                                                               |
| `j`/`k` vs `J`/`K`   | Same in every pane: `j`/`k` (and `↓`/`↑` in the overview) = next / previous file, `J`/`K` = next / previous hunk. No more context-dependent swap.                                                                                        |
| File order           | One order for file stepping in all panes: the visual graph order in graph mode, the list order in file-list mode (fixes `J`/`K` in the diff walking the alphabetical list while the graph walks the visual order).                       |
| `V`                  | Mark the current file viewed and go to the next unreviewed file (one key for `v` then `n`).                                                                                                                                               |
| Diff mode default    | `unified`. A stored explicit choice (`graph-review:diffMode`) is kept.                                                                                                                                                                    |
| Layer highlighting   | Tinted, labeled column bands behind each layer's columns **and** a colored stripe on each card of the layer, plus a legend in the graph toolbar.                                                                                         |
| Layer toggle         | "Layers" toggle in the graph toolbar and key `L`, persisted as a UI preference; on by default when layers are configured, hidden when there are none.                                                                                    |
| Layer colors         | Fixed palette assigned in config order (tuned for light and dark theme); optional `color` per `layers` entry overrides it.                                                                                                               |
| Layer extras         | Same color dot in the file-list overview; layer chip in its color in the diff header. (Not: legend click to focus a layer.)                                                                                                              |
| Persistence          | Comment drafts and UI preferences are stored server-side in `state.sqlite` (per repository; drafts per review scope), localStorage only as a cache. Fixes loss on restart (random port = new origin) and cross-window draft overwrites. |
| Relayout on Viewed   | Stays for now. Only fix: after a relayout the pending focus (from `n`, `N`, `V`) pans to the card's **new** position.                                                                                                                    |

## WP1: keys and navigation

Owns: `web/src/keymap/*`, `web/src/App.tsx` (navigation parts), new `web/src/lib/history.ts`,
`web/src/lib/selection.ts`, `web/src/components/HelpOverlay.tsx`, `web/src/components/HintBar.tsx`.

1. `lib/history.ts`: pure navigation history (entries of `FileRef`, cursor; `visit`, `back`,
   `forward`, truncate on visit while back; dedupe consecutive visits; cap ~200). Unit tests.
2. Record every change of the selected file in the history (one place: where the selection is
   set, not in each caller). Back/forward themselves must not record.
3. Actions: `review.prevVisited` on `N`; `review.nextUnreviewed` (`n`) uses forward history
   first. Remove the `contextKeys` swaps: `hunk.next`/`hunk.prev` = `J`/`K` everywhere,
   `file.next`/`file.prev` = `j`/`k` everywhere (overview additionally `↓`/`↑` via
   `overview.down`/`up` or merged into the file actions — one implementation of the order).
4. One file order: graph mode uses the graph's visual order (expose it from `GraphCanvas` /
   model) for `j`/`k` in both panes; list mode uses the list order.
5. `V`: `review.viewedAndNext` — set viewed, then the same step as `n`.
6. `diffMode` default `'unified'` (`App.tsx`).
7. Bug: `KeymapProvider.isTextInput` treats checkboxes as text fields, so after ticking Viewed
   no key works until clicking elsewhere. Only text-like inputs (`text`, `search`, `email`,
   `url`, `number`, `password`, no type) count; checkbox / radio / button do not.
8. Bug: pop-out leaves the key context on a pane that is no longer shown (`App.tsx` ~300).
   When the overview is popped out the main window's context is the diff, and vice versa; in a
   pop-out `Tab` does nothing instead of switching to a missing pane.
9. Tests: history; keymap resolution (no context swaps; `N`, `V`, `L` reserved for WP2);
   isTextInput.

## WP2: layer highlighting

Owns: `config/src/schema.ts` (layer `color`), `config/src/suggest.ts` only if needed,
`web/src/graph/*` (except the focus/pan logic, which WP4 touches), `web/src/styles/graph.css`,
new `web/src/lib/layers.ts`, `web/src/components/overview/FileListOverview.tsx` (dot),
`web/src/components/DetailPanel.tsx` (header chip only). Adds one action `graph.toggleLayers`
(`L`) to `keymap/actions.ts` (append-only; WP1 owns the rest of that file).

1. Config: `layers[].color` optional (CSS color string, validated loosely). Make sure the graph
   response carries the ordered layer list (names + optional colors) to the web UI; if it does
   not yet, add it to the protocol and bump `GRAPH_FORMAT` in `server/src/graph-service.ts`.
2. `lib/layers.ts`: name → color (config color, else palette by config index); palette with
   light/dark variants via CSS variables; tests.
3. Bands: from the laid-out flow, per layer the x-range of its columns (layers occupy disjoint
   column ranges, see `computeColumns` in `core/src/graph/build.ts`) and the full flow height;
   render as a background layer (below edges and cards) with the layer name at the top. Must
   pan/zoom with the canvas and stay cheap on 100+ cards.
4. Card stripe: left border in the layer color, also on viewed (slim) cards; the existing
   `card__layer` chip gets the color.
5. Legend in the graph toolbar (colored chips in layer order) next to a "Layers" toggle;
   `L` toggles; preference persisted (through WP3's preference API when merged, else
   `usePersistentState` — same key `layerHighlight`).
6. File list: colored dot per file with a layer; diff header: layer chip in its color.
7. Toggle off removes bands, stripes, dots and chips coloring (the plain chip text may stay).

## WP3: server-side drafts and preferences

Owns: `store/src/*` (new schema module), `server/src/*` (routes, session), `core/src/protocol`
(new endpoints), `web/src/lib/drafts.ts`, `web/src/lib/usePersistentState.ts`,
`web/src/api/client.ts`, `web/src/components/comments/CommentsContext.ts`.

1. Store: tables for drafts (repo, review scope, key → target JSON, body, updatedAt) and
   preferences (key → JSON, global per user). Migration-safe like the existing schema modules.
2. API: `GET/PUT/DELETE` drafts for the session's scope; `GET/PUT` preferences. Push changes to
   other windows over the existing WebSocket (replaces the missing storage listener for drafts).
3. Web: `DraftStore` loads from the server, writes debounced per draft (not the whole map),
   keeps localStorage as an offline cache and migrates existing localStorage drafts once.
   `usePersistentState` reads the cached value synchronously, then the server value; writes go
   to both.
4. Tests: store round trip, API routes, draft merge across two windows (no overwrite).

## WP4: follow-ups (after WP1–WP3 are merged)

1. Pan after relayout: a focus request (from `n`, `N`, `V`, `j`/`k`) that arrives before the new
   layout is applied pans once the layout for the current view lands (`GraphCanvas.tsx`
   `handledFocus`).
2. Bug: deleted symbols scroll to the wrong line (base-side range matched against new-side line
   numbers, `DetailPanel.tsx` / `lib/scroll-to-line.ts`): scroll to the old-side line.
3. README: keybinding table and intro paragraph (no more context swap), `N` / `V` / `L`,
   unified default, layer highlighting and `color`, persistence location; fix the claim that
   `a` in the picker only selects (it applies), and "column bands" now true.
4. DESIGN.md: short M6 note linking this file.

## Verification (after WP4)

Browser test with Claude in Chrome against cloned repos:

- `jasontaylordev/CleanArchitecture` with a `.graph-review.yml` defining layers (Web →
  Application → Domain / Infrastructure): bands, stripes, legend, toggle, file-list dots, diff
  chip, both themes.
- A larger C#/TypeScript repository and a range with 100+ changed files: navigation (`n`/`N`
  back and forth, `V`, `j`/`k`/`J`/`K` in both panes, after ticking a checkbox), pop-out key
  context, drafts and preferences surviving a server restart on a new port, layout performance
  with bands.

## Deferred

No relayout on Viewed (stable layout), side-group navigation order, `j` expanding collapsed
chains, reload/select race and key repeat, fuzzy file finder, hide-viewed / directory tree in
the file list, per-file scroll memory, legend click to focus a layer.
