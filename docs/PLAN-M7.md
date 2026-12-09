# M7 plan: impact view

Agreed in a planning session on 2026-12-09. A second graph view, toggled from the review graph,
that puts the selected file (or symbol) in the middle and shows everything it affects: the
callers of its changed symbols to the left and their callees to the right, with a configurable
depth in each direction. Unlike the review graph it is not limited to the files of the change
set: the whole head revision is traversed.

Work packages (WP): WP1 first; WP2 and WP3 then run in parallel (separate worktrees, WP3
against a fixture response); WP4 after both are merged. Each WP lists the files it owns; touch
other WPs' files only where noted.

Definition of done for every WP: `npm run typecheck`, `npm test`, `npm run lint` and
`npm run format:check` pass; new logic has Vitest coverage; README and help texts
(`keymap/actions.ts` descriptions) match the behavior.

## Decisions

| Topic              | Decision                                                                                                                                                                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Granularity        | Symbol-level traversal, drawn as file cards. Upstream depth k = symbols that call the seeds through k steps; downstream likewise for callees. Not file-level (any symbol of a file), which explodes on utility files.                                                             |
| Seeds              | Changed file, no symbol selected: all its changed symbols (added, modified, deleted). A symbol selected: only that symbol, changed or not. Unchanged file: all its symbols. Changed file whose hunks hit no symbol: all its symbols, with a note "no changed symbols, showing whole file". |
| Deleted symbols    | Are seeds; their callers come from the base-side edges `GraphBuilder.deletedEdges` already resolves. Base-side edges are followed upstream only: calls the change removed are not callees (decided after the browser check).                                                                                                                                                                              |
| Edge kinds         | Followed: `call`, `construct`, `bridge`, `implement`. Not followed: `di` (wiring, would make composition roots callers of everything). `reference` and `inherit` only with the "Type uses" toggle.                                                                              |
| Confidence         | `exact` and `likely` followed; `guess` only with the "Guesses" toggle.                                                                                                                                                                                                           |
| Toggles            | "Type uses" and "Guesses" in the impact toolbar, both off by default, persisted as UI preferences (`impactTypeUses`, `impactGuesses`).                                                                                                                                           |
| Depth counting     | `implement` hops and hops through generated files are free (do not consume depth), at most 3 free hops in a row. Pass-through cards are drawn slim/dimmed so the path stays visible. Every other step counts 1.                                                                  |
| Depth              | Separate upstream and downstream depth, integers ≥ 1, no hard maximum (the card budget protects). Defaults from config (`impact.upstream` / `impact.downstream`, default 1); the toolbar steppers override per impact session and are **not** persisted.                         |
| Tests              | Test files reached upstream (at any depth) go into a separate "Tests" group with a count, not into flow columns, and are not traversed further. Focusing a test file traverses its callees normally.                                                                           |
| Budget             | Breadth-first, nearest first, at most `impact.maxFiles` cards (default 150). Cards whose further neighbours were cut get a "+N more callers / callees" stub; clicking a stub re-focuses on that card. A banner says "Showing 150 of ~N affected files".                           |
| Cycles             | Each symbol is visited once (at its smallest distance); cycles terminate.                                                                                                                                                                                                         |
| Architecture       | `GraphBuilder.build` additionally produces a compact repo-wide **impact index** (symbols in wire form, edges as integer tuples, per-file category/layer), cached next to the graph (`<graph key>:impact`). The server loads it lazily, keeps it in memory for the session and runs the traversal on the main thread. |
| API                | `GET /api/impact?changeSet&path&symbol?&up&down&typeUses&guesses`, zod-validated (`up`/`down` integers ≥ 1, else 400). Returns a `ReviewGraph` in the `/api/graph` wire format plus impact metadata (focus, seeds, per-node distance and direction, stubs, truncation).          |
| Layout             | Column = signed distance: callers at −k, focus at 0, callees at +k (normalized), i.e. callers left, focus middle, callees right. Reuses `GraphCanvas`, cards, ELK worker and layer bands.                                                                                         |
| Enter / leave      | "Impact" toggle in the graph toolbar (next to "Layers") and key `i`; it replaces the review graph in the same pane (works in the pop-out). `i` or `Escape` returns to the review graph with its previous viewport.                                                              |
| Inside the view    | Toolbar shows the focus (`Impact: OrderService.cs › PlaceOrder()`). Click / `j` / `k` select cards; the detail panel shows the diff (changed) or source (unchanged); viewed and comments work as usual. `Enter` or double-click re-focuses on the selected card/symbol; re-focus is recorded in the `N` history. |
| Depth keys         | `[` / `]` callers depth −/+, `{` / `}` callees depth −/+; plus steppers `↑ callers [1] ±`, `↓ callees [1] ±` in the toolbar.                                                                                                                                                    |
| Visuals            | Focus card with an accent ring; distance badge (`↑2`, `↓1`) on each card; unchanged cards slim with only their on-path symbols; only traversed edges are drawn.                                                                                                                  |
| Config             | `impact: { upstream: 1, downstream: 1, maxFiles: 150 }`, all optional, `int().min(1)`; written by `graph-review init`.                                                                                                                                                            |

## WP1: core traversal (pure)

Owns: new `core/src/impact/*`, `core/src/protocol` (impact types, append-only),
`config/src/schema.ts` (`impact` block), `config/src/suggest.ts` (`impact:` in the suggestion).

1. `ImpactIndex` type: symbols (wire form), edges `[kind, confidence, from, to, line]` as
   integers into the symbol table, per-file `{ category, layer, changed }`, changed-symbol
   statuses. Encoder/decoder next to `graph-wire.ts`, with a round-trip test.
2. `computeImpact(index, seeds, { up, down, typeUses, guesses, maxFiles })`: two BFS passes
   (reverse edges upstream, forward downstream) over symbols, edge filter per the decisions,
   free hops (`implement`, generated files; cap 3 in a row), test files as upstream leaves,
   budget with nearest-first cut and stub counts, total-affected estimate.
3. `seedsFor(index, path, symbolId | null)` implementing the seed table (incl. deleted symbols and
   the no-changed-symbol fallback flag).
4. Output: `ReviewGraph` (nodes with signed-distance columns, `group: 'flow' | 'test'`, only
   traversed edges, on-path symbols) plus `ImpactMeta` (focus, seeds, distance/direction per
   node, pass-through flags, stubs, `shown`/`total`, fallback note).
5. Config: `impact` schema (`upstream`, `downstream`, `maxFiles`, all `int().min(1)`, defaults
   1 / 1 / 150).
6. Tests on a fixture index with a chain `A → B → C → D → E`, an interface + implementation, a
   generated client with a bridge, a cycle, a test caller and a 200-caller fan-in:
   - up/down 1, 2, 3 and depth beyond the chain length; asymmetric up 2 / down 1;
   - free hops not counted; free-hop cap; cycles terminate;
   - budget: 150 cards, stubs, `total`;
   - toggles: `reference`/`inherit` and `guess` edges only when enabled; `di` never;
   - seeds: file, symbol, unchanged file, no-changed-symbol fallback, deleted symbol;
   - tests grouped and not traversed; a focused test traverses downstream.

## WP2: server

Owns: `server/src/graph.ts`, `server/src/graph-service.ts`, `server/src/session.ts`,
`server/src/app.ts`, `server/src/schemas.ts`, new `server/src/impact.ts`; `core/src/protocol`
endpoint entry (append-only).

1. `GraphBuilder.build` also encodes the impact index from `resolved.index`, `resolved.edges`
   plus the deleted edges, the classifier and the symbol changes; bump `GRAPH_FORMAT`.
2. Cache it under `<graph key>:impact`; the worker returns it with the graph (or stores it and the
   server reads it from the cache). Make sure the `impact` config block does not invalidate the
   graph cache key (it does not affect the graph).
3. Session: lazily load and keep the decoded index per change set; drop it when the change set
   changes.
4. `GET /api/impact`: zod query schema (`up`/`down` coerced integers ≥ 1, booleans for the
   toggles), 404 for an unknown path, 409/202-style status while the graph is still building
   (same convention as `/api/graph`). Depth defaults from the config when absent.
5. Tests: invalid depths (`0`, `-1`, `abc`) → 400; valid request shape; index served from the
   cache after a restart; deleted-symbol seed through the API.

## WP3: web

Owns: new `web/src/graph/ImpactView.tsx`, new `web/src/api/useImpact.ts`,
`web/src/graph/GraphOverview.tsx` (toggle + toolbar), `web/src/graph/nodes.tsx` (badge, ring,
stub), `web/src/graph/model.ts` (impact model), `web/src/styles/graph.css`,
`web/src/keymap/actions.ts` (append-only), `web/src/App.tsx` (impact mode state only).

1. Impact mode state: on/off, focus `(path, symbolId | null)`, depths (from config defaults, reset
   per impact session), toggles (UI preferences). Leaving restores the review graph viewport.
2. `useImpact`: fetch `/api/impact`, refetch on focus/depth/toggle change and after a graph
   rebuild; loading and error states.
3. Toolbar: "Impact" toggle, focus label, two steppers, "Type uses" and "Guesses" toggles,
   truncation banner, fallback note.
4. Cards: focus ring, distance badge, pass-through styling, "+N more" stubs (click = re-focus).
5. Keys: `i` toggle, `Escape` leave, `Enter` / double-click re-focus (recorded in history),
   `[` `]` `{` `}` depths. `j`/`k` walk the impact graph's visual order while it is shown.
6. Help overlay, hint bar texts.
7. Tests: model mapping from a fixture response, depth clamping (never below 1), key resolution,
   history on re-focus.

## WP4: integration, demo, docs (after WP1–WP3)

1. Wire WP3 to the real endpoint; remove the fixture.
2. Extend `scripts/create-demo-repo.mjs` with a chain of depth ≥ 3, an interface with an
   implementation, and a generated API client bridging to an endpoint, so every rule is visible.
3. README: impact view section, keys, `impact` config block. DESIGN.md: M7 note (done in
   planning).

## Verification (after WP4)

Browser test with Claude in Chrome on the demo repo: enter/leave with `i`, re-focus and `N`,
depths 1, 2, 3 and 5 in both directions (asymmetric too), both toggles, the budget banner (lower
`maxFiles` in the demo config), stubs, layers on/off, pop-out, both themes. Then a read-only check
against a large real repository with a 100+ file PR: index size, first-build overhead, impact
response time.

## Deferred

Expanding stubs in place, symbol-level (instead of file-card) rendering, impact for a whole PR
(all changed files as seeds at once), persisting depths across sessions.
