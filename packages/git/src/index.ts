export { applyCommits, type ApplyResult, type CommitToApply } from './apply.js';
export { listCommits, patchIds, readCommits } from './commits.js';
export { resolveComparison, type CommitsSpec, type RefsSpec } from './comparison.js';
export { diffTrees } from './diff.js';
export { computeDiffHash } from './diff-hash.js';
export { parseUnifiedDiff } from './diff-parser.js';
export { assertRevision, GitError, runGit, type GitResult, type GitRunOptions } from './exec.js';
export { unquoteGitPath } from './quote.js';
export { GitRepository, type BlobContent, type TreeEntry } from './repository.js';
