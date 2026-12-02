import { resolve } from 'node:path';
import { CatFileBatch } from './cat-file.js';
import { assertRevision, GitError, runGit, type GitResult, type GitRunOptions } from './exec.js';

export interface BlobContent {
  oid: string;
  size: number;
  binary: boolean;
  content: Buffer;
}

export interface TreeEntry {
  path: string;
  oid: string;
  mode: string;
  size: number;
}

/** Read-only handle on a repository. Never writes the working tree, index or refs. */
export class GitRepository {
  private readonly catFile: CatFileBatch;
  private emptyTreeOid: Promise<string> | null = null;

  private constructor(readonly root: string) {
    this.catFile = new CatFileBatch(root);
  }

  static async open(path: string): Promise<GitRepository> {
    const { stdout } = await runGit(resolve(path), ['rev-parse', '--show-toplevel']);
    return new GitRepository(resolve(stdout.toString('utf8').trim()));
  }

  run(args: readonly string[], options?: GitRunOptions): Promise<GitResult> {
    return runGit(this.root, args, options);
  }

  async text(args: readonly string[], options?: GitRunOptions): Promise<string> {
    return (await this.run(args, options)).stdout.toString('utf8');
  }

  async resolveCommit(rev: string): Promise<string> {
    const sha = await this.tryResolveCommit(rev);
    if (!sha) throw new GitError(`unknown revision: ${rev}`, ['rev-parse', rev], 128, '');
    return sha;
  }

  async tryResolveCommit(rev: string): Promise<string | null> {
    assertRevision(rev);
    const result = await this.run(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], {
      okExitCodes: [1],
    });
    return result.exitCode === 0 ? result.stdout.toString('utf8').trim() : null;
  }

  async mergeBase(a: string, b: string): Promise<string | null> {
    const result = await this.run(['merge-base', assertRevision(a), assertRevision(b)], {
      okExitCodes: [1],
    });
    return result.exitCode === 0 ? result.stdout.toString('utf8').trim() : null;
  }

  async mergeBaseOctopus(revs: readonly string[]): Promise<string | null> {
    const result = await this.run(['merge-base', '--octopus', ...revs.map(assertRevision)], {
      okExitCodes: [1],
    });
    return result.exitCode === 0 ? result.stdout.toString('utf8').trim() : null;
  }

  async isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    const result = await this.run(
      ['merge-base', '--is-ancestor', assertRevision(ancestor), assertRevision(descendant)],
      { okExitCodes: [1] },
    );
    return result.exitCode === 0;
  }

  async treeOf(rev: string): Promise<string> {
    return (await this.text(['rev-parse', '--verify', `${assertRevision(rev)}^{tree}`])).trim();
  }

  /** Oid of the empty tree in this repository's hash algorithm (sha1 or sha256). */
  emptyTree(): Promise<string> {
    this.emptyTreeOid ??= this.text(['hash-object', '-t', 'tree', '--stdin'], { input: '' }).then(
      (s) => s.trim(),
    );
    return this.emptyTreeOid;
  }

  /** Reads `path` at any tree-ish; null if it does not exist or is not a blob. */
  async readBlob(rev: string, path: string): Promise<BlobContent | null> {
    const object = await this.catFile.read(`${assertRevision(rev)}:${path.replaceAll('\\', '/')}`);
    if (!object || object.type !== 'blob') return null;
    return {
      oid: object.oid,
      size: object.size,
      binary: looksBinary(object.content),
      content: object.content,
    };
  }

  /** Reads a blob by object id; null if it does not exist or is not a blob. */
  async readBlobById(oid: string): Promise<BlobContent | null> {
    const object = await this.catFile.read(assertRevision(oid));
    if (!object || object.type !== 'blob') return null;
    return {
      oid: object.oid,
      size: object.size,
      binary: looksBinary(object.content),
      content: object.content,
    };
  }

  /** Reads a UTF-8 text file at a revision; null if missing or binary. */
  async readText(rev: string, path: string): Promise<string | null> {
    const blob = await this.readBlob(rev, path);
    return blob && !blob.binary ? blob.content.toString('utf8') : null;
  }

  /** Every blob (regular file or symlink) in a tree-ish, recursively, in git's path order. */
  async listTree(rev: string): Promise<TreeEntry[]> {
    const output = await this.run([
      'ls-tree',
      '-r',
      '-z',
      '-l',
      '--full-tree',
      assertRevision(rev),
    ]);
    const entries: TreeEntry[] = [];
    for (const record of output.stdout.toString('utf8').split('\0')) {
      const tab = record.indexOf('\t');
      if (tab < 0) continue;
      const [mode = '', type = '', oid = '', size = '0'] = record.slice(0, tab).split(/ +/);
      if (type === 'blob')
        entries.push({ path: record.slice(tab + 1), oid, mode, size: Number(size) });
    }
    return entries;
  }

  async hasCommit(oid: string): Promise<boolean> {
    return (await this.tryResolveCommit(oid)) !== null;
  }

  /** Fetches refspecs from a remote. Only updates FETCH_HEAD / remote-tracking refs. */
  async fetch(remote: string, refspecs: readonly string[]): Promise<void> {
    await this.run([
      'fetch',
      '--quiet',
      '--no-tags',
      '--no-write-fetch-head',
      assertRevision(remote),
      ...refspecs,
    ]);
  }

  dispose(): Promise<void> {
    return this.catFile.dispose();
  }
}

/** Same heuristic as git: a NUL byte in the first 8000 bytes means binary. */
function looksBinary(content: Buffer): boolean {
  return content.subarray(0, 8000).includes(0);
}
