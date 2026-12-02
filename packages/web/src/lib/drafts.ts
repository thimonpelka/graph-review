import type { CodeReference } from '@graph-review/core/protocol';
import type { LineAnchor } from '@graph-review/core/comments';

/** What a comment being typed will become once it is sent. */
export type DraftTarget =
  /** A new thread in the pending review: a line, a range, or the whole file (null anchor). */
  | { kind: 'thread'; path: string; anchor: LineAnchor | null }
  | { kind: 'reply'; path: string; threadId: string }
  | { kind: 'edit'; path: string; commentId: string }
  /** A top-level PR comment linking code outside the diff; posted at once. */
  | { kind: 'permalink'; reference: CodeReference }
  /** The summary of the review in the finish panel. */
  | { kind: 'summary' };

export interface Draft {
  key: string;
  target: DraftTarget;
  body: string;
  updatedAt: number;
}

export function draftKey(target: DraftTarget): string {
  switch (target.kind) {
    case 'thread': {
      const a = target.anchor;
      const where = a
        ? `${a.startSide ?? a.side}${a.startLine ?? a.line}-${a.side}${a.line}`
        : 'file';
      return `thread:${target.path}:${where}`;
    }
    case 'reply':
      return `reply:${target.threadId}`;
    case 'edit':
      return `edit:${target.commentId}`;
    case 'permalink': {
      const { changeSet, path, side, lines } = target.reference;
      return `permalink:${changeSet}:${side}:${path}:${lines ? `${lines.start}-${lines.end}` : 'file'}`;
    }
    case 'summary':
      return 'summary';
  }
}

/** The path a draft belongs to; null for the review summary. */
export function draftPath(target: DraftTarget): string | null {
  if (target.kind === 'summary') return null;
  return target.kind === 'permalink' ? target.reference.path : target.path;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * Comments being typed, persisted per review so a reload or crash keeps the text. Drafts are
 * local until sent; empty ones are not restored. Works as an external store for React.
 */
export class DraftStore {
  private drafts: ReadonlyMap<string, Draft>;
  private readonly listeners = new Set<() => void>();
  /** The draft whose editor should take focus when it mounts. */
  private focusRequest: string | null = null;

  constructor(
    private readonly storage: StorageLike | null,
    private readonly storageKey: string,
  ) {
    this.drafts = new Map(this.load().map((d) => [d.key, d]));
  }

  snapshot(): ReadonlyMap<string, Draft> {
    return this.drafts;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Opens (or re-opens) the editor for `target`, keeping text typed earlier. */
  open(target: DraftTarget, initialBody = ''): string {
    const key = draftKey(target);
    this.focusRequest = key;
    if (!this.drafts.has(key)) this.put({ key, target, body: initialBody, updatedAt: Date.now() });
    else this.notify();
    return key;
  }

  /** True once for the editor of the draft opened last, which should take focus. */
  takeFocus(key: string): boolean {
    if (this.focusRequest !== key) return false;
    this.focusRequest = null;
    return true;
  }

  setBody(key: string, body: string): void {
    const draft = this.drafts.get(key);
    if (draft && draft.body !== body) this.put({ ...draft, body, updatedAt: Date.now() });
  }

  discard(key: string): void {
    if (!this.drafts.has(key)) return;
    const next = new Map(this.drafts);
    next.delete(key);
    this.commit(next);
  }

  private put(draft: Draft): void {
    this.commit(new Map(this.drafts).set(draft.key, draft));
  }

  private commit(next: ReadonlyMap<string, Draft>): void {
    this.drafts = next;
    this.save();
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  private load(): Draft[] {
    try {
      const raw = this.storage?.getItem(this.storageKey);
      const drafts = raw ? (JSON.parse(raw) as Draft[]) : [];
      return drafts.filter((d) => d.body.trim() !== '' && d.key === draftKey(d.target));
    } catch {
      return [];
    }
  }

  private save(): void {
    const kept = [...this.drafts.values()].filter((d) => d.body.trim() !== '');
    try {
      if (kept.length === 0) this.storage?.removeItem(this.storageKey);
      else this.storage?.setItem(this.storageKey, JSON.stringify(kept));
    } catch {
      // Storage full or disabled: drafts live in memory only.
    }
  }
}
