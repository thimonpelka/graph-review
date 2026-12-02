import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { GitError, gitArgs, gitEnv } from './exec.js';

export interface GitObject {
  oid: string;
  type: string;
  size: number;
  content: Buffer;
}

interface Pending {
  resolve: (value: GitObject | null) => void;
  reject: (error: Error) => void;
}

/**
 * Long-lived `git cat-file --batch` process. Requests are answered strictly in order,
 * so a FIFO of pending promises is matched against the response stream.
 */
export class CatFileBatch {
  private child: ChildProcessWithoutNullStreams | null = null;
  private readonly pending: Pending[] = [];
  private chunks: Buffer[] = [];
  private buffered = 0;
  private header: { oid: string; type: string; size: number } | null = null;

  constructor(private readonly cwd: string) {}

  /** Reads an object by any `<rev>:<path>` or object name; null when it does not exist. */
  read(objectName: string): Promise<GitObject | null> {
    if (/[\r\n]/.test(objectName)) {
      return Promise.reject(new GitError('object name must not contain newlines', [], null, ''));
    }
    const child = this.ensureStarted();
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      child.stdin.write(`${objectName}\n`);
    });
  }

  /** Stops the process; resolves once it has exited (Windows keeps its cwd locked until then). */
  async dispose(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.failAll(new GitError('cat-file process disposed', [], null, ''));
    if (!child || child.exitCode !== null) return;
    const exited = new Promise<void>((resolve) => child.once('close', () => resolve()));
    child.stdin.end();
    await exited;
  }

  private ensureStarted(): ChildProcessWithoutNullStreams {
    if (this.child) return this.child;
    const child = spawn('git', gitArgs(['cat-file', '--batch']), {
      cwd: this.cwd,
      env: gitEnv(),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.stdout.on('data', (chunk: Buffer) => this.onData(chunk));
    child.stdin.on('error', () => undefined);
    child.on('error', (error) => this.onExit(new GitError(error.message, ['cat-file'], null, '')));
    child.on('close', (code) => {
      if (this.child === child) {
        this.onExit(
          new GitError(`git cat-file exited: ${stderr.trim()}`, ['cat-file'], code, stderr),
        );
      }
    });
    this.child = child;
    this.resetBuffer();
    return child;
  }

  private onExit(error: Error): void {
    this.child = null;
    this.failAll(error);
  }

  private failAll(error: Error): void {
    for (const p of this.pending.splice(0)) p.reject(error);
    this.resetBuffer();
  }

  private resetBuffer(): void {
    this.chunks = [];
    this.buffered = 0;
    this.header = null;
  }

  private onData(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.buffered += chunk.length;
    for (;;) {
      if (!this.header) {
        const data = this.flatten();
        const eol = data.indexOf(0x0a);
        if (eol < 0) return;
        const line = data.subarray(0, eol).toString('utf8');
        this.consume(eol + 1);
        const parts = line.split(' ');
        if (parts.length !== 3) {
          // "<name> missing" / "<name> ambiguous"
          this.pending.shift()?.resolve(null);
          continue;
        }
        const [oid = '', type = '', size = '0'] = parts;
        this.header = { oid, type, size: Number(size) };
      }
      const needed = this.header.size + 1;
      if (this.buffered < needed) return;
      const data = this.flatten();
      const content = Buffer.from(data.subarray(0, this.header.size));
      this.consume(needed);
      const { oid, type, size } = this.header;
      this.header = null;
      this.pending.shift()?.resolve({ oid, type, size, content });
    }
  }

  private flatten(): Buffer {
    if (this.chunks.length > 1) this.chunks = [Buffer.concat(this.chunks, this.buffered)];
    return this.chunks[0] ?? Buffer.alloc(0);
  }

  private consume(bytes: number): void {
    const rest = this.flatten().subarray(bytes);
    this.chunks = rest.length > 0 ? [rest] : [];
    this.buffered = rest.length;
  }
}
