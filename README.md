# graphrev

Review git changes as a call graph in a local browser UI.

![graphrev showing a pull request of a small shop app as a call graph](docs/images/graph-review-screenshot.png)

_Changed files as cards: entry points (the checkout page) on the left, callees to the right, lines
from each call site to the symbol it calls (purple: generated API client → C# endpoint), the
selected file's diff on the right._

The CLI starts a server on `127.0.0.1`, resolves the comparison (pull request, branch range or
any commit selection) and opens the browser. It never touches the working tree, the index or
refs; the only write to the repository is `git fetch` of missing PR commits (objects only).

Design and roadmap: [docs/DESIGN.md](docs/DESIGN.md). Current state: **M6** (navigation history
`N`, uniform `j`/`k`/`J`/`K`, `V`, layer highlighting, drafts and preferences kept on the server;
see [docs/PLAN-M6.md](docs/PLAN-M6.md)) on top of M5 (`init`, "since my last review", reload in
place, pop-out windows, performance) and M1–M4 (git layer and all comparison modes, tree-sitter
call graph for C# and TypeScript/TSX with a Swagger bridge, viewed state with GitHub sync, GitHub
review comments).

## Requirements

- Node.js ≥ 22, npm ≥ 10
- git ≥ 2.40 (uses `git merge-tree --write-tree --merge-base`)
- GitHub CLI (`gh`, logged in with `gh auth login`) for `--pr`: PR metadata comes from
  `gh pr view`, the GraphQL token from `gh auth token`

## Install

```sh
npm install -g graphrev
```

This puts the `graphrev` command on your PATH. Check your install with `graphrev --version`.

### From source

```sh
git clone https://github.com/thimonpelka/graph-review.git
cd graph-review
npm install
npm run build      # tsc -b for all packages, then the Vite build of the web UI
npm link           # optional: puts `graphrev` on your PATH (links this checkout)
```

Without `npm link`, run `node <checkout>/packages/cli/dist/bin.js` instead of `graphrev`.

## Quick start

```sh
cd path/to/your/repo
graphrev init --stdout          # look at a suggested .graphrev.yml
graphrev init                   # write it (then review and commit it)
graphrev --pr 42              # review a GitHub pull request
graphrev --pr 42 --since-last-review
graphrev --base main --head feature
graphrev --commits abc123,def456
```

The browser opens on the review UI; press `?` there for all keys. Stop the server with `Ctrl+C`.

### Try it on a demo repo

`scripts/create-demo-repo.mjs` creates a small git repository with an invented online shop (React
frontend with an OpenAPI client, C# minimal API with use cases, services and stores) and a
`feature/place-order` branch that changes the whole chain:

```sh
node scripts/create-demo-repo.mjs ../graph-review-demo
graphrev --repo ../graph-review-demo --base main --head feature/place-order
```

For the [impact view](#impact-view), select `api/UseCases/PlaceOrderUseCase.cs`, press `i` and
raise both depths to 3 (`]` `]` `}` `}`): callers through the generated client up to the checkout
hook, the use case test in the Tests group, callees through `IOrderService` down to the order
journal; "Type uses" and "Guesses" each add files.

## Commands and options

```
graphrev [--repo <path>] --pr <number> [--since-last-review]
graphrev [--repo <path>] --base <ref> [--head <ref>] [--two-dot]
graphrev [--repo <path>] --commits <sha>[,<sha>...] | <a>..<b> | <a>...<b>
graphrev init [--repo <path>] [--stdout] [--force]
```

| Option                | Meaning                                                                                                                                                        |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--repo <path>`       | Repository to review (default: current directory).                                                                                                             |
| `--pr <number>`       | GitHub pull request; `#123` works too. Missing commits are fetched from `--remote` (`refs/pull/<n>/head`, the base branch).                                    |
| `--since-last-review` | PR mode: start with the commits since your last submitted review (see below). The terminal prints which commits were chosen and why.                           |
| `--base <ref>`        | Base of the comparison; three-dot (merge-base) semantics like GitHub.                                                                                          |
| `--head <ref>`        | Head of the comparison (default `HEAD`).                                                                                                                       |
| `--two-dot`           | Diff `--base` and `--head` directly instead of from their merge base.                                                                                          |
| `--commits <list>`    | Comma-separated commits (non-contiguous selections are combined), or a range `a..b` / `a...b`.                                                                 |
| `--config <file>`     | Use this config instead of `.graphrev.yml` at the base revision.                                                                                           |
| `--remote <name>`     | Remote to fetch missing PR commits from (default `origin`).                                                                                                    |
| `--port <number>`     | Port to listen on (default: a random free port).                                                                                                               |
| `--no-github-sync`    | PR mode: keep viewed state local instead of syncing it with GitHub's "Viewed" checkboxes.                                                                      |
| `--read-only-github`  | PR mode: only read from GitHub. Viewed state stays local; commenting, resolving and submitting are disabled. Reading threads and your last review still works. |
| `--no-open`           | Do not open the browser.                                                                                                                                       |
| `--verbose`           | Log HTTP requests.                                                                                                                                             |
| `-h`, `--help`        | Help. `-v`, `--version` prints the version.                                                                                                                    |

### `graphrev init`

Inspects the repository's `HEAD` (read from git's object database, so uncommitted files are
ignored) and suggests a `.graphrev.yml` with short comments: generated and test patterns that
the built-in defaults miss, entry points (route pages, endpoint and controller files), layers in
call order (page → endpoint → use case → service → store), OpenAPI client bridges and the
defaults for `collapseThreshold` / `contextDepth`. Only patterns that match files are suggested,
each with its file count.

| Option     | Meaning                                                   |
| ---------- | --------------------------------------------------------- |
| `--stdout` | Print the suggestion instead of writing the file.         |
| `--force`  | Overwrite an existing `.graphrev.yml` (else: exit 1). |
| `--repo`   | Repository to inspect; the file is written at its root.   |

Review the result and commit it: comparisons read the config from their **base** revision, so a
change under review cannot alter how it is presented.

## Using the UI

The top bar shows the comparison (click it or press `p` for the commit picker), the review
counter, "Next unreviewed", the GitHub sync state, "Finish review" (PR mode) and the theme
toggle. Left: the call graph (or the plain file list, `g`). Right: the diff of the selected file
(unified by default, `s` switches to split) with its callers / callees. The bottom bar always shows the keys that work right now.

### Call graph

Changed files are cards, laid out left to right by call depth: entry points (pages, endpoints
without callers) first, callees further right, configured `layers` in column order. Edges run
from the calling symbol's row to the callee's row; solid = exact, dashed = likely / guess,
purple = cross-language bridge (generated OpenAPI client → server endpoint). Unchanged files on
short call paths between changed files are shown dashed; chains longer than `collapseThreshold`
collapse into one "⋯ N files" card. Tests, unconnected generated files and files without
connections sit in framed groups below the flow. Hover an edge or a symbol to highlight its whole
chain; `←` / `→` (or `h` / `l`) follow callers / callees.

To keep large PRs readable, several calls between the same two cards are drawn as one
card-to-card line, thicker the more calls it carries and labeled `×N`; hovering it traces all of
them. The selected card's own edges are drawn per symbol row again, and every edge not touching
it fades until the selection is cleared (hover tracing still wins). This applies to the impact
view as well.

With `layers` configured, each layer's columns are drawn as a tinted, labeled band and its cards
get a stripe in the layer color (also when viewed and slim); the legend at the top left shows
the colors in column order. The same color marks the file's dot in the file list and its layer
chip in the diff header. In the impact view, whose columns are distances rather than layers,
there are no bands; each card gets a halo in its layer color instead. "Layers" in the legend (or `L`) switches the coloring off and on; the
choice is remembered, and it is on by default.

The whole head revision is indexed (plus the base side of changed files), read straight from the
object database. Resolution is name based (tree-sitter, no compiler): imports and tsconfig
`paths`; C# usings, namespaces, receiver types of parameters / fields / locals, extension
methods, base types, `class X : IFoo` and `AddScoped<IFoo, Foo>()`-style registrations;
minimal-API `Map*` routes including statically known `Map*Group` prefixes.

### Impact view

"What does this change touch?" The impact view puts the selected file (or the selected symbol)
in the middle, its callers to the left and its callees to the right, across the **whole
repository**, not only the change set. "Impact" in the graph toolbar or `i` opens it for the
selected file; `i` again or `Escape` returns to the review graph with its previous viewport. It
replaces the graph in the same pane, so it works in the pop-out window too.

- **Focus and seeds.** A changed file starts from its changed symbols (added, modified, deleted;
  callers of deleted symbols come from the base revision; calls the change removed are not
  shown as callees), a selected symbol from just that
  symbol, an unchanged file from all its symbols. A changed file whose hunks hit no symbol uses
  the whole file and says so in a note.
- **Depth.** Callers and callees have separate depths (the steppers `↑ callers` / `↓ callees` in
  the toolbar, `[` / `]` and `{` / `}`), starting at the configured `impact.upstream` /
  `impact.downstream` (default 1) and not remembered across impact sessions. Depth counts symbol
  steps: a file is reached through the symbols that actually call (or are called by) the seeds,
  not through any symbol of an imported file. Each card shows its distance (`↑2`, `↓1`).
- **Free hops.** Stepping from an interface member to its implementation (`implement`) and
  passing through a generated file (e.g. the OpenAPI client between a frontend call and the
  server endpoint) does not use up depth (at most 3 free hops in a row). Such pass-through cards
  are drawn narrow and dimmed so the path stays visible.
- **Edges followed.** Calls, constructions, bridges and implementations with `exact` or `likely`
  confidence. Toolbar toggles add **Type uses** (references, inheritance) and **Guesses** (edges
  resolved by name only); both are off by default and remembered. DI registrations are never
  followed. Only the traversed edges are drawn.
- **Tests.** Test files that reach the focus go into a separate "Tests" group (the legend counts
  them) instead of the flow, and are not followed further. Focusing a test file shows its
  callees like any other file.
- **Cards.** The focus has an accent ring. Unchanged cards list only the symbols on the path;
  click / `j` / `k` select cards and the diff panel shows the diff (changed files) or the source
  (unchanged files); viewed and comments work as usual.
- **Re-focus.** `Enter` or a double-click on a card or symbol makes it the new focus; `N` goes
  back to the previous focus.
- **Budget.** At most `impact.maxFiles` cards (default 150), nearest first. A banner says
  "Showing 150 of ~N affected files"; cards whose neighbours were cut get a "+N more callers /
  callees" row, and clicking it re-focuses on that card. Cards cut by the depth get the same row.

### Commit picker and "since my last review"

Click a commit, shift-click (or `Shift+↑/↓`, `J` / `K`) for a range, ctrl-click (or `Space`) for a
non-contiguous selection; `Enter` applies the selection. `a` (or "All commits") shows the whole
comparison at once and closes the picker. Merge commits that bring the
base branch in are hidden unless "Show base merges" is ticked.

**Since my last review** (button or `s`, PR mode) asks GitHub for your most recent submitted
review of the PR (comment, approval, change request, also dismissed ones) and selects the commits
after the commit it was made on. Press `Enter` to show them. Cases:

- No submitted review: nothing is selected and the picker says so.
- No new commits since: the picker says so.
- The reviewed commit is no longer on the branch (force-push / rebase): it is fetched if needed,
  and the current commits whose changes it did not contain (compared by `git patch-id`) are
  selected; when it cannot be fetched, the commits committed after the review are selected. The
  picker explains which fallback was used.

`--since-last-review` does the same at startup.

### Review state

Tick a file as viewed with `v`, the checkbox in the detail panel, on its card or in the file
list. Viewed cards shrink to a dimmed title line and keep their edges (the graph is laid out
again; a pending jump pans to the card's new position); `n` jumps to the next file that still
needs review (graph cards in call order, then the side groups), and `V` does both in one key.

- **Counter** `reviewed N / M` counts sources and tests; generated files are counted separately
  and skipped by `n`; their group offers "mark all viewed".
- **Changed since viewed**: every tick records the file's diff hash (which ignores line numbers).
  When the diff differs later, the file is unreviewed again with a "changed" badge.
- **PR mode** syncs with GitHub's "Viewed" checkbox: fetched on open and with `r`, ticks written
  in the background (coalesced, retried on network / 5xx errors, rolled back with an error banner
  when they fail for good). GitHub's `DISMISSED` (changed by a push) shows as changed since
  viewed. `--no-github-sync` or `--read-only-github` keep everything local.
- **Commit subsets**: a tick made while viewing some commits counts for the full PR only if the
  file's diff in the subset equals its full-PR diff; otherwise it is stored for that subset only.

### Comments (PR mode)

- New comments go into your GitHub **pending review** (visible only to you until submitted). It is
  created on the first comment, anchored to the PR head the session shows; an existing pending
  review of yours is reused.
- Click a line (shift-click or select text for a range) and press `c`, or use the `+` next to a
  diff line. Without a selected line, `c` comments on the whole file. Lines outside the PR diff
  (expanded context, unchanged files, commit subsets) get a top-level PR comment with a permalink;
  it is published immediately and asks for confirmation first.
- Threads are fetched on open, with `r` and every 60 s, shown inline at their line (all commits
  selected) or listed above the diff; outdated threads have their own section. Reply, resolve /
  unresolve, edit or delete drafts.
- **Finish review** (`f`): summary with GitHub-rendered preview, Comment / Approve / Request
  changes. GitHub's errors are shown as is.
- Text being typed is kept as a draft per PR until sent, on the server (see
  [Files](#files-caches-and-performance)), so it survives reloads, crashes and restarts on another
  port, and is shared by all windows of the session (a pop-out and the main window never
  overwrite each other's drafts). `Ctrl+Enter` saves, `Esc` leaves.

### New commits: reload in place

When the PR gets new commits on GitHub, a banner offers **Reload** (also `R` at any time, in any
mode). Reloading resolves the comparison again (fetching the new PR head), recomputes the file
list and graph — only new blobs are parsed, the rest comes from the cache — and re-evaluates
viewed state, so files changed since you viewed them are flagged. The selected file, a selected
commit subset (while all its commits still exist), the graph's zoom and position, expanded
cards and comment drafts stay. New comments are anchored to the new head.

### Pop-out windows

"Pop out" in the graph toolbar or the diff header (or `o` for the focused pane) opens that pane in
its own browser window, e.g. the graph on a second screen. All windows stay in sync: selection
and graph navigation through a `BroadcastChannel`; viewed state, comments, drafts and preferences
through the server push. The main window shows the remaining pane full width with a "Dock" bar;
closing the pop-out (or "Dock" / `o` in it) docks the pane back. Allow pop-ups for `127.0.0.1` if
the browser blocks the window.

### Keybindings

Arrow keys have vim equivalents (`h` `j` `k` `l`). The navigation keys are the same in the
overview and the diff: `j` / `k` (also `↓` / `↑` in the overview) open the next / previous
file and `J` / `K` jump to the next / previous change (hunk). Files are stepped in one order in
both panes: the graph's visual order (columns left to right, then the side groups) in graph mode,
the list order in file-list mode. Every file you open is remembered: `N` goes back through the
visited files like a browser's Back, and `n` goes forward again before it moves on to the next
file that needs review.

| Key                           | Where      | Action                                                      |
| ----------------------------- | ---------- | ----------------------------------------------------------- |
| `j` / `k`                     | everywhere | Next / previous file                                        |
| `J` / `K`                     | everywhere | Next / previous change (hunk) in the diff                   |
| `Tab`                         | everywhere | Switch focus between overview and diff                      |
| `n`                           | everywhere | Forward after `N`, else next file that needs review         |
| `N`                           | everywhere | Back to the previously visited file                         |
| `v`                           | everywhere | Toggle Viewed of the current file                           |
| `V`                           | everywhere | Mark viewed, then next file that needs review (`v` `n`)     |
| `c`                           | everywhere | Comment on the selected lines, or on the file               |
| `f`                           | PR mode    | Finish review                                               |
| `r`                           | everywhere | Refetch GitHub viewed state and threads                     |
| `R`                           | everywhere | Reload the comparison in place (new commits)                |
| `o`                           | everywhere | Pop the focused pane out into its own window / dock it back |
| `p`                           | everywhere | Commit picker                                               |
| `s` / `w`                     | everywhere | Split / unified diff (default unified); line wrapping       |
| `t`                           | everywhere | Light / dark theme                                          |
| `L`                           | layers set | Toggle layer highlighting (bands, stripes, dots)            |
| `?`                           | everywhere | Help with all keys                                          |
| `←` `h` / `→` `l`             | overview   | Follow the first caller / callee (pans the graph)           |
| `↓` / `↑`                     | overview   | Next / previous file (like `j` / `k`)                       |
| `g`                           | overview   | Toggle call graph and file list                             |
| `Enter`                       | overview   | Focus the diff of the selected file                         |
| `i`                           | graph      | Impact view of the selected file or symbol / back           |
| `Esc`                         | impact     | Back to the review graph                                    |
| `Enter`                       | impact     | Re-focus on the selected card or symbol                     |
| `[` / `]`                     | impact     | Callers depth − / +                                         |
| `{` / `}`                     | impact     | Callees depth − / +                                         |
| `↓` `j` / `↑` `k`             | picker     | Move the cursor                                             |
| `Shift+↓` `J` / `Shift+↑` `K` | picker     | Extend the range                                            |
| `Space`                       | picker     | Toggle the commit under the cursor (non-contiguous)         |
| `a`                           | picker     | All commits: apply the whole comparison and close           |
| `s`                           | picker     | Select the commits since your last review (PR mode)         |
| `Enter` / `Esc`               | picker     | Apply / close                                               |
| `Ctrl+Enter` / `Esc`          | editor     | Save / leave (text kept as a draft)                         |

Keys never fire while typing in a text field (comment editor, finish-review summary).

## Configuration: `.graphrev.yml`

Read from the comparison's **base** revision (or `--config <file>`), so a change under review
cannot alter its own rules. When the base has no `.graphrev.yml`, the file in the working tree
is used instead (e.g. one not committed yet); the startup output and a banner say so. All keys are
optional; an invalid file falls back to the defaults with a warning banner. `graphrev init`
writes a starting point. The pre-rename `.graph-review.yml` is still read when no `.graphrev.yml`
is present, so existing configs keep working.

```yaml
generated: ['apps/shop-web/generated/**', '**/*.module.scss.d.ts']
tests: ['**/*.test.tsx', '**/*Tests.cs']
entryPoints: ['apps/shop-web/app/routes/**/page.tsx', '**/Endpoints/*Endpoints.cs']
layers:
  - { name: page, match: 'apps/shop-web/app/routes/**' }
  - { name: endpoint, match: ['**/Endpoints/**', '**/Controllers/**'] }
  - { name: usecase, match: '**/UseCases/**' }
  - { name: service, match: '**/Services/**' }
  - { name: store, match: ['**/*Store.cs', '**/*Repository.cs'] }
bridges:
  - { kind: swagger, client: 'apps/shop-web/generated/api/*.ts' }
collapseThreshold: 3
contextDepth: 6
impact: { upstream: 1, downstream: 1, maxFiles: 150 }
```

| Key                  | Default         | Meaning                                                                                                                                                                                                                                                                                                   |
| -------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useDefaultPatterns` | `true`          | Merge the built-in generated / test patterns (`generated/` dirs, `*.g.cs`, lock files, `<auto-generated>` headers, `*.test.*`, `*Tests.cs`, `test/` …). Directory names and dotted markers (`Generated/`, `Tests/`, `*.Designer.cs`, `*.Spec.ts`) match in any casing; your own globs are case-sensitive. |
| `generated`          | `[]`            | Globs of generated files: greyed, outside the flow unless they connect flow files, bulk-markable, skipped by `n`.                                                                                                                                                                                         |
| `tests`              | `[]`            | Globs of tests: grouped below the flow, linked to the file they test.                                                                                                                                                                                                                                     |
| `entryPoints`        | `[]`            | Globs of files that start the flow (leftmost column) even when something calls them.                                                                                                                                                                                                                      |
| `layers`             | `[]`            | `{ name, match, color? }` (`match`: glob or list) in column order; a file takes the first matching layer. Layers are colored from a fixed palette (light and dark theme) in this order; `color` (any CSS color, e.g. `'#4c8bf5'` or `teal`) overrides it.                                                 |
| `bridges`            | `[]`            | Cross-language plugins: `{ kind: swagger, client: <glob or list> }` links openapi-typescript clients (`export interface paths`) to server endpoints.                                                                                                                                                      |
| `collapseThreshold`  | `3`             | Chains of more unchanged intermediate files collapse into one card.                                                                                                                                                                                                                                       |
| `contextDepth`       | `6`             | Most unchanged files on a call path between two changed files for it to be shown (0–20).                                                                                                                                                                                                                  |
| `impact`             | `1`, `1`, `150` | Impact view: `upstream` / `downstream` are the starting callers / callees depths, `maxFiles` the card budget (see [Impact view](#impact-view)). All integers ≥ 1.                                                                                                                                         |

Globs are repo-relative with forward slashes; patterns without `/` match at any depth.

## Files, caches and performance

- `~/.graph-review/cache/analysis.sqlite`: per-blob analysis cache (compact form) and a graph cache
  keyed by both revisions, config, file categories and analyzer versions. Entries unused for 30
  days are dropped. Deleting the file is always safe.
- `~/.graph-review/state.sqlite`: your data, never pruned:
  - review state (viewed ticks) and unsent comment drafts, per repository and review scope (PR
    number or the comparison as written, so they survive new pushes);
  - UI preferences (theme, diff mode, wrapping, overview mode, ...), global for all repositories.

  The browser's `localStorage` only caches drafts and preferences for a fast first render: it
  belongs to the server's origin, which changes with the (random by default) port. Drafts and
  preferences cached there by an earlier version are moved to `state.sqlite` once.

- `$GRAPH_REVIEW_HOME` replaces `~/.graph-review`.
- On the first start without `$GRAPH_REVIEW_HOME`, a home directory from before the tool's
  rename is moved to `~/.graph-review` (once, logged) if `~/.graph-review` does not exist yet.
  (Config file names are handled separately — see [Configuration](#configuration-graphrevyml).)

Indexing, resolution and graph building run in a worker thread (with parser threads below it),
so the server stays responsive; the worker exits after 15 s idle and returns its memory. Graphs
are sent in a compact form (paths and symbols as tables) and compressed (Brotli / gzip).
Measured on a 14.7k-file C#/TypeScript repository (PR with 117 files): cold cache ≈ 10.5 s to
the graph, warm analysis cache ≈ 5.7 s, same comparison again ≈ 1.7 s (mostly `gh`); graph
response ≈ 0.6 MB (≈ 70 KB on the wire); server heap ≈ 30 MB.

## Develop

```sh
npm run dev -- --repo <path> --pr <n>   # tsc --watch + auto-restarting API on :4517 + Vite HMR
npm test                                # Vitest (all packages, runs against sources)
npm run typecheck                       # project references + tests + web
npm run lint
npm run format
```

Tests run against the TypeScript sources: graph building then runs on the test thread and
parsing inline; the worker threads are only used from the built packages.

## Architecture

npm workspaces, ESM, strict TypeScript with project references. Dependencies point towards
`core`; `server` composes; `web` talks to `server` only through the typed `protocol` in `core`.

| Package                   | Responsibility                                                                                                                                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@graph-review/core`      | Domain model (comparison, change sets, file diffs, commits, symbols, edges, graph, review state, comments), analyzer plugin contract, graph building, and `protocol`: the HTTP/WS API including the compact graph wire form. Pure, no I/O. |
| `@graph-review/store`     | SQLite (`node:sqlite`) with per-feature schema modules: a namespaced, compressed key/value cache, the review-state tables, comment drafts and UI preferences.                                                                              |
| `@graph-review/analyzers` | tree-sitter host (`web-tree-sitter`, parser worker threads), C# and TypeScript/TSX plugins, Swagger bridge, project indexer with a compact blob-keyed analysis cache.                                                                      |
| `@graph-review/git`       | git CLI wrapper (no shell, argument arrays), long-lived `cat-file --batch` reader, diff parser, diff hashes, commit listing, patch ids, all comparison modes.                                                                              |
| `@graph-review/config`    | `.graphrev.yml` zod schema and defaults, loading from the base revision, glob matching, classification, and the `init` suggestion.                                                                                                     |
| `@graph-review/github`    | PR metadata via `gh`, GraphQL client (token from `gh auth token`), viewed-state client, threads / pending review / submit / last submitted review, read-only wrapper.                                                                      |
| `@graph-review/server`    | Fastify app: session = repo + comparison (reload, since-last-review), REST + WebSocket push, compression, static UI; graph service running the graph builder in a worker thread with a result cache.                                       |
| `@graph-review/web`       | React + Vite UI: top bar and commit picker, call graph (React Flow, ELK layout in a worker) or file list, diff panel, comments, keymap registry with hint bar, pop-out windows synced over `BroadcastChannel`.                             |
| `graphrev` (cli)          | `graphrev` binary and `init`. Published unscoped; provides the `graphrev` command.                                                                                                                                                  |

Analyzers are plugins (`LanguageAnalyzer`, `BridgeAnalyzer` in `core/src/analyzer`) with plain
JSON inputs and outputs, so an out-of-process analyzer (e.g. Roslyn over stdio) can implement the
same contract. Bump an analyzer's `version` when its output changes; bump `GRAPH_FORMAT` in
`server/src/graph-service.ts` when graph building or its wire form changes, so caches refresh.
