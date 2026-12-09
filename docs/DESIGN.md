# graph-review — Design

A local CLI + browser UI for reviewing code changes as a **call graph** instead of GitHub's flat file list.
Developed against a large C#/.NET + TypeScript/React monorepo (PRs of 100+ files touching backend and frontend). Must work on any git repo.

This is a long-lived tool, not a prototype: clear package boundaries, typed contracts, plug-in points, tests.

## Usage

```
graph-review [--repo <path>] --pr <number>
graph-review [--repo <path>] --base <ref> --head <ref>
graph-review [--repo <path>] --commits <sha>[,<sha>...] | <a>..<b>
graph-review init            # write a suggested .graph-review.yml
```
Starts a local HTTP + WebSocket server on 127.0.0.1 and opens the browser. Never touches the working tree.

## Stack

- TypeScript everywhere, Node ≥ 22, **npm workspaces** monorepo, ESM, strict TS, project references.
- Server: Node HTTP (Fastify) + WebSocket. UI: React + Vite. Tests: Vitest.
- Parsing: `web-tree-sitter` (WASM, no native builds on Windows) with C#, TypeScript, TSX grammars. Parsing runs in worker threads.
- Graph layout: ELK.js (layered, left→right). Graph rendering: React Flow (or equivalent).
- Diff rendering: `@git-diff-view/react` or Monaco diff editor.
- GitHub: auth token from `gh auth token`; REST + GraphQL.
- Local state: SQLite (`better-sqlite3` or `node:sqlite`) in `~/.graph-review/`.

## Packages

```
packages/
  core/        domain model (ChangeSet, FileDiff, Symbol, Edge, Graph, ReviewState), analyzer plugin interface, graph building/pruning — pure, no I/O
  git/         ref resolution, diff for every comparison mode, read file-at-revision (git show / cat-file --batch), commit listing
  config/      .graph-review.yml schema (zod), defaults, loading from base revision
  analyzers/   tree-sitter host + csharp/, typescript/, bridge-swagger/; symbol index cache keyed by blob sha
  github/      PR metadata, viewed-state sync, pending reviews, threads
  store/       SQLite persistence for local review state + caches
  server/      HTTP/WS API, orchestration (session = repo + comparison)
  web/         React UI
  cli/         `graph-review` entry
```
Dependency direction: `core` ← everything; `server` composes; `web` only talks to `server` via a typed API contract shared from `core` (or a `protocol` module in core).

### Analyzer plugin interface (contract)

Analyzers are language plugins. A future Roslyn analyzer will be an out-of-process .NET program speaking JSON over stdio implementing the same contract.
- `languages / file matchers`
- `indexFile(path, content) → Symbol[]` (classes, interfaces, methods, functions, components; ranges; containment)
- `extractReferences(path, content, symbols) → Reference[]` (call sites with line, target name, qualifiers, imports/usings)
- `resolve(references, SymbolIndex) → Edge[]` with `confidence: 'exact' | 'likely' | 'guess'`
Bridges (cross-language, e.g. Swagger client ↔ C# endpoint route) are a separate plugin type producing edges with `kind: 'bridge'`.

## Comparison modes

| Mode | Semantics |
|---|---|
| PR / branch X→Y | three-dot: `merge-base(X,Y)..Y` (matches GitHub) |
| contiguous commits | `parent(first)..last` |
| non-contiguous commits | apply selected commits in order onto `parent(first)` with `git merge-tree --merge-base` (no index involved; requires git ≥ 2.40), diff result. On conflict fall back to per-commit sequential view. |
| since my last review | commits after the head SHA of the user's last submitted review |
Merge commits that bring the base branch in are hidden by default.

## Graph model & UX

- **Node = file card**; inside: symbols (methods/functions). Changed symbols show diff stats; unchanged symbols are collapsed signatures.
- **Edges** go from the call-site (symbol + line) to the callee symbol. Solid = exact, dashed = likely/guess, distinct color = bridge (frontend↔backend).
- **Layout**: layered left→right by call depth. Entry points (no incoming edges within subgraph, or matched by `entryPoints` config) leftmost. Config `layers` hint column ordering.
- **Shown files**: changed files + unchanged files that lie on a call path between changed files. If a chain of unchanged intermediates exceeds `collapseThreshold` (default 3), collapse into one "⋯ N files" node (expandable). Unchanged files render minimal (name + on-path symbols), expandable to see full content.
- **Groups outside the flow**: tests (pinned/associated to their subject), generated files (greyed, bulk-markable), unconnected files (by type). Anything unresolvable is shown unconnected — never hidden.
- **Interface→impl** resolution: `class X : IFoo`, plus DI registrations (`AddScoped<IFoo, Foo>()` etc.).

### Screen layout

- Top bar: comparison picker (commits list: shift-click range, ctrl-click non-contiguous), `reviewed N / M`, next-unreviewed, refresh, finish review.
- Left: graph canvas (cards with name, +/- counts, symbol list, short diff preview; reviewed cards dimmed & slim, edges kept).
- Right: detail panel for selected file/symbol — full diff (split/unified toggle, syntax highlight, word-diff, expand context), Viewed checkbox, comments/threads, "calls →" / "called by ←" navigation that pans the graph.
- **Bottom: always-visible keybinding hint bar** (context-sensitive, like lazygit/htop); `?` opens full help.
- Keys: `j/k` next/prev hunk, `n` next unreviewed, `v` toggle viewed, `c` comment, `←/→` follow callers/callees, `?` help.
- Panels resizable; graph or panel can pop out to a separate window.

## Review state

- Per-file viewed (+ optional per-symbol ticks inside a card as an aid).
- PR mode: bidirectional sync with GitHub `markFileAsViewed` / `unmarkFileAsViewed` (GraphQL), and read `viewerViewedState`.
- Non-PR mode: SQLite keyed by `(repo, base sha, head sha, path, diff hash)`.
  - *Deviation (M3):* marks are keyed by `(repo, review scope, view, path)` and store the diff hash plus base/head sha as data. The scope is the PR number or the comparison as written (`main...feature`), so a new push still finds the earlier tick and can flag it as changed; keying by head sha would drop every tick on each push. PR mode stores the same marks locally (hash at tick time, offline fallback).
- If a file's diff hash changes, it reverts to unreviewed with a "changed since viewed" badge.
- Viewed in a commit-subset view counts for the full PR only if the file's full-PR diff hash is unchanged; otherwise it is stored for that subset view.

## Comments (PR mode only)

- New comments go into a **GitHub pending review** (real drafts); submit from tool with Comment / Approve / Request changes + body.
- Line, line-range (LEFT/RIGHT side), and file-level comments. Unchanged/context code: offer a top-level PR comment with a permalink.
- Existing threads shown inline; reply, resolve/unresolve; outdated threads listed per file.
- Refresh on open, on demand, and every 60 s.

## Config: `.graph-review.yml` (committed in the reviewed repo, read from the **base** revision)

```yaml
generated: ["apps/shop-web/generated/**", "**/*.module.scss.d.ts"]
tests: ["**/*.test.tsx", "**/*Tests.cs", "**/*TestHarness.cs"]
entryPoints: ["**/routes/**/page.tsx", "**/Endpoints/*Endpoints.cs"]
layers:
  - { name: page, match: "**/routes/**" }
  - { name: endpoint, match: "**/Endpoints/**" }
  - { name: usecase, match: "**/UseCases/**" }
  - { name: service, match: "**/Services/**" }
  - { name: store, match: "**/*Store.cs" }
bridges:
  - { kind: swagger, client: "apps/shop-web/generated/api/*.ts" }
collapseThreshold: 3
```
All keys optional; built-in defaults detect `generated/` dirs, `<auto-generated>` headers, common test naming.

## Milestones

1. **M1 Core & CLI** — monorepo scaffold, core model + protocol, git layer (all comparison modes), config, server, CLI, UI shell: file list + diffs, layout skeleton, keybinding bar.
2. **M2 Graph** — tree-sitter analyzers (C#, TS/TSX), cached symbol index, resolution (imports, interface→impl, DI), swagger bridge, graph build/prune/collapse, ELK layout, cards & edges, test/generated/unconnected groups.
3. **M3 Review state** — viewed + GitHub sync, SQLite, changed-since-viewed, counter, next-unreviewed.
4. **M4 Comments** — pending review, line/range/file comments, threads, submit, refresh.
5. **M5 Polish** — `init`, since-last-review, pop-out, perf.
6. **M6 Navigation & layers** — visited-file history (`N`), uniform `j`/`k`/`J`/`K`, `V`, unified diff default, layer bands/stripes/legend (`L`, `layers[].color`), drafts and UI preferences in `state.sqlite`, follow-ups (pan after relayout, deleted-symbol scroll). Plan and decisions: [PLAN-M6.md](PLAN-M6.md).
7. **M7 Impact view** — toggle (`i`) from the review graph to a view centred on the selected file or symbol: callers of its changed symbols to the left, callees to the right, across the whole repository (not just the change set), with configurable upstream/downstream depth (≥ 1, default 1, `impact` config block), free hops through interfaces and generated clients, tests as a side group, a 150-card budget. Plan and decisions: [PLAN-M7.md](PLAN-M7.md).

Later: Roslyn analyzer plugin, more languages.

## Testing

Vitest unit tests per package; a fixture repo (generated by a test setup script) with a known call chain across C# and TS for exact graph assertions. Manual acceptance against a large real-world PR in such a monorepo, plus the demo repo from `scripts/create-demo-repo.mjs`.
