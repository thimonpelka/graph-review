# review-tool

Review git changes as a call graph in a local browser UI. The CLI starts a server on
`127.0.0.1`, resolves the comparison (PR, branch range or any commit selection) and opens
the browser. It never touches the working tree, the index or refs.

Design and roadmap: [docs/DESIGN.md](docs/DESIGN.md). Current state: **M1** (scaffold, git layer
with all comparison modes, config, server, CLI, UI shell with file list and diffs).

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
for a direct diff), `--commits`, `--remote` (default `origin`, used to fetch missing PR refs),
`--port` (default: random free port), `--no-open`, `--verbose`. Press `?` in the UI for all
keybindings.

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

| Package               | Responsibility                                                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@review-tool/core`   | Domain model (comparison, change sets, file diffs, commits, symbols, edges, graph, review state), analyzer plugin contract, and `protocol` (typed HTTP/WS API shared by server and web). Pure, no I/O. |
| `@review-tool/git`    | git CLI wrapper (no shell, arg arrays), long-lived `cat-file --batch` reader, unified-diff parser, diff hashes, commit listing, all comparison modes.                                                  |
| `@review-tool/config` | `.review-tool.yml` zod schema and defaults, loading from the base revision, glob matching, generated/test classification.                                                                              |
| `@review-tool/github` | `gh` CLI access (PR metadata now; viewed-state sync and reviews in M3/M4).                                                                                                                             |
| `@review-tool/server` | Fastify app: session = repo + comparison, REST endpoints, WebSocket push, static UI.                                                                                                                   |
| `@review-tool/web`    | React + Vite UI: top bar with commit picker, swappable overview (file list now, graph in M2), diff panel, keymap registry with hint bar and help.                                                      |
| `@review-tool/cli`    | `review-tool` binary.                                                                                                                                                                                  |

`analyzers` and `store` from the design are added with M2 and M3.

### Config

`.review-tool.yml` is read from the comparison's base revision. All keys are optional; see
`packages/config/src/schema.ts` and the example in the design doc. Built-in generated/test
patterns are merged with configured ones unless `useDefaultPatterns: false`.
