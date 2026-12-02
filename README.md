# review-tool

Review git changes as a call graph in a local browser UI. The CLI starts a server on
`127.0.0.1`, resolves the comparison (PR, branch range or any commit selection) and opens
the browser. It never touches the working tree, the index or refs.

Design and roadmap: [docs/DESIGN.md](docs/DESIGN.md). Current state: **M4** (comments: pending-review
drafts, line / range / file comments, threads with reply and resolve, finish review) on top of M3
(review state: per-file Viewed with GitHub sync, changed-since-viewed, counter, next unreviewed), M2 (call graph:
tree-sitter analyzers for C# and TypeScript/TSX, Swagger bridge, cached symbol index, graph canvas)
and M1 (git layer with all comparison modes, config, server, CLI, diff panel, keybindings).

## Requirements

- Node.js ≥ 22, npm ≥ 10
- git ≥ 2.40 (uses `git merge-tree --write-tree --merge-base`)
- GitHub CLI (`gh`, logged in) for `--pr`

## Install and build

```sh
npm install
npm run build      # tsc -b for all packages, then the Vite build of the web UI
```

## Run

```sh
# from this repository
npx review-tool --repo <path> --pr 42
node packages/cli/dist/bin.js --repo <path> --base main --head feature
node packages/cli/dist/bin.js --repo <path> --commits abc123,def456   # non-contiguous selection
node packages/cli/dist/bin.js --repo <path> --commits v1.2..v1.3

# make `review-tool` available everywhere (links this checkout globally)
npm link
```

Options: `--repo` (default: cwd), `--pr`, `--base`/`--head` (three-dot; add `--two-dot`
for a direct diff), `--commits`, `--config <file>` (use a local config instead of
`.review-tool.yml` at the base revision), `--remote` (default `origin`, used to fetch missing PR
refs), `--no-github-sync` (PR mode: keep viewed state local), `--read-only-github` (PR mode: read
threads, never write anything to GitHub; viewed state stays local), `--port` (default: random free port), `--no-open`, `--verbose`. Press `?` in the UI for
all keybindings.

### Call graph

The left pane shows changed files as cards, laid out left to right by call depth: entry points
(pages, endpoints without callers) first, callees further right, configured `layers` as column
bands. Edges run from the calling symbol's row to the callee's row; solid = exact, dashed =
likely / guess, purple = cross-language bridge (generated OpenAPI client → server endpoint).
Unchanged files on short call paths between changed files are shown dashed; chains longer than
`collapseThreshold` collapse into one "⋯ N files" card. Tests, unconnected generated files and
files without connections sit in framed groups below the flow. Hover an edge or a symbol to
highlight its whole chain; `←`/`→` follow callers/callees, `g` switches to the plain file list.

The whole head revision is indexed (plus the base side of changed files), read straight from the
object database. Analyses are cached per blob in `~/.review-tool/cache/analysis.sqlite`
(`$REVIEW_TOOL_HOME` overrides `~/.review-tool`), so later runs only parse changed blobs.
Resolution is name based (tree-sitter, no compiler): imports and tsconfig `paths`; C# usings,
namespaces, receiver types of parameters / fields / locals, extension methods, base types,
`class X : IFoo` and `AddScoped<IFoo, Foo>()`-style registrations; minimal-API `Map*` routes
including statically known `Map*Group` prefixes.

### Review state

Tick a file as viewed with `v`, the checkbox in the detail panel, on its card or in the file
list. Viewed cards shrink to a dimmed title line and keep their edges; `n` (or "Next unreviewed")
jumps to the next file that still needs review: graph cards in call order (columns left to right,
top to bottom), then the side groups. Changed symbols can be ticked individually inside a card as
an aid; only the file tick counts.

- **Counter** `reviewed N / M` counts sources and tests. Generated files are counted separately
  (`generated g / G`) and skipped by `n`; their group offers "mark all viewed".
- **Changed since viewed**: every tick records the file's diff hash (which ignores line
  numbers). When the diff differs later, the file is unreviewed again with a "changed" badge.
- **PR mode** syncs with GitHub's own "Viewed" checkbox (GraphQL, token from `gh auth token`):
  state is fetched on open and with `r` / the GitHub button; ticks apply at once and are written in
  the background (coalesced per file, retried on network/5xx errors). A write that fails for good
  is rolled back with an error banner. GitHub's `DISMISSED` (changed by a push) shows as changed
  since viewed. GitHub is authoritative for the full PR, but a locally recorded hash that no
  longer matches also flags the file. `--no-github-sync` keeps everything local.
- **Commit subsets**: a tick made while viewing some commits counts for the full PR only if the
  file's diff in the subset equals its full-PR diff (the subset holds every change to the file);
  otherwise it is stored for that subset only.
- **Storage**: `~/.review-tool/state.sqlite`, per repository and review scope (PR number, or the
  comparison as written, e.g. `main...feature`, so ticks survive new pushes).

### Comments (PR mode)

- **Drafts**: new comments go into your GitHub _pending review_ (visible only to you on
  github.com until submitted). It is created on the first comment, anchored to the PR head the
  session reviews; an existing pending review of yours is reused (GitHub allows one per PR).
- **Where**: click a line (shift-click or select text for a range) and press `c`, or use the `+`
  next to a diff line. Lines inside the PR diff take review comments on either side (LEFT = base,
  RIGHT = head); a range must stay within one hunk. Without a selected line, `c` comments on the
  whole file. Lines outside the diff (expanded context, unchanged files from the graph, commit
  subsets) get a **top-level PR comment with a permalink** to the code at that commit; it is
  published immediately and asks for confirmation first.
- **Threads** are fetched on open, with `r`, and every 60 s, and shown inline at their line
  (all commits selected) or listed above the diff; outdated threads have their own section.
  Reply (added to the pending review), resolve / unresolve, edit or delete your drafts. Cards
  and file rows show open threads and your draft count.
- **Finish review** (`f` or the top-bar button): summary (Markdown with GitHub-rendered
  preview), Comment / Approve / Request changes; works without inline comments too. GitHub's
  errors (e.g. approving your own PR) are shown as is.
- Text being typed is kept in `localStorage` per PR until it is sent, so a reload does not lose
  it. `Ctrl+Enter` saves, `Esc` leaves the editor.

### Comparison modes

| Mode                        | How it is computed                                                                                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--pr`, `--base/--head`     | `merge-base(base, head)..head`, like GitHub. PR refs are fetched (`refs/pull/N/head`) when missing locally.                                                                                      |
| contiguous commits          | `parent(first)..last`                                                                                                                                                                            |
| non-contiguous commits      | Commits are cherry-picked in topological order onto `parent(first)` with `git merge-tree` (object database only). On conflict the result falls back to one change set per commit plus a warning. |
| merge commits from the base | Listed but hidden by default in the commit picker.                                                                                                                                               |

## Develop

```sh
npm run dev -- --repo <path> --pr <n>   # tsc --watch + auto-restarting API on :4517 + Vite HMR
npm test                                # Vitest (all packages, runs against sources)
npm run typecheck                       # project references + tests + web
npm run lint
npm run format
```

## Architecture

npm workspaces, ESM, strict TypeScript with project references.

| Package                  | Responsibility                                                                                                                                                                                                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@review-tool/core`      | Domain model (comparison, change sets, file diffs, commits, symbols, edges, graph, review state), analyzer plugin contract, graph building (hunks → symbols, context paths, collapse, groups, columns), and `protocol` (typed HTTP/WS API shared by server and web). Pure, no I/O. |
| `@review-tool/store`     | SQLite (`node:sqlite`) with per-feature schema modules: a namespaced, compressed key/value cache table and the review-state tables (viewed marks, symbol ticks).                                                                                                                   |
| `@review-tool/analyzers` | tree-sitter host (`web-tree-sitter`, worker threads), C# and TypeScript/TSX plugins, Swagger bridge, and the project indexer with blob-keyed caching.                                                                                                                              |
| `@review-tool/git`       | git CLI wrapper (no shell, arg arrays), long-lived `cat-file --batch` reader, unified-diff parser, diff hashes, commit listing, all comparison modes.                                                                                                                              |
| `@review-tool/config`    | `.review-tool.yml` zod schema and defaults, loading from the base revision, glob matching, generated/test classification.                                                                                                                                                          |
| `@review-tool/github`    | GitHub access: PR metadata via `gh`, GraphQL client (token from `gh auth token`), viewed-state client behind `ViewedStateClient`, threads / pending review / submit behind `ReviewCommentsClient` (plus a read-only wrapper).                                                      |
| `@review-tool/server`    | Fastify app: session = repo + comparison, REST endpoints, WebSocket push, static UI.                                                                                                                                                                                               |
| `@review-tool/web`       | React + Vite UI: top bar with commit picker, call-graph canvas (React Flow, ELK layout in a worker) or file list, diff panel with calls / called-by, keymap registry with hint bar and help.                                                                                       |
| `@review-tool/cli`       | `review-tool` binary.                                                                                                                                                                                                                                                              |

### Config

`.review-tool.yml` is read from the comparison's base revision. All keys are optional; see
`packages/config/src/schema.ts` and the example in the design doc. Built-in generated/test
patterns are merged with configured ones unless `useDefaultPatterns: false`.
