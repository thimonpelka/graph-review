import type { FileCategory, FileEntry, FileListResponse } from '@graph-review/core/protocol';

export interface FileRef {
  changeSetId: string;
  path: string;
}

export interface FileGroup {
  category: FileCategory;
  title: string;
  files: FileEntry[];
}

export interface ChangeSetGroups {
  id: string;
  label: string;
  baseRev: string;
  headRev: string;
  groups: FileGroup[];
}

const GROUPS: readonly { category: FileCategory; title: string }[] = [
  { category: 'source', title: 'Changed' },
  { category: 'test', title: 'Tests' },
  { category: 'generated', title: 'Generated' },
];

/** Groups files per change set into changed / tests / generated, each sorted by path. */
export function groupFiles(list: FileListResponse): ChangeSetGroups[] {
  return list.changeSets.map((cs) => ({
    id: cs.id,
    label: cs.label,
    baseRev: cs.baseRev,
    headRev: cs.headRev,
    groups: GROUPS.map(({ category, title }) => ({
      category,
      title,
      files: cs.files
        .filter((f) => f.category === category)
        .sort((a, b) => a.path.localeCompare(b.path)),
    })).filter((g) => g.files.length > 0),
  }));
}

/** Files in display order; drives next/previous file navigation. */
export function flattenGroups(groups: readonly ChangeSetGroups[]): FileRef[] {
  return groups.flatMap((cs) =>
    cs.groups.flatMap((g) => g.files.map((f) => ({ changeSetId: cs.id, path: f.path }))),
  );
}

export function sameFile(a: FileRef | null, b: FileRef | null): boolean {
  return !!a && !!b && a.changeSetId === b.changeSetId && a.path === b.path;
}

/** Neighbouring file in `order`, clamped at the ends; the first file when nothing is selected. */
export function stepFile(
  order: readonly FileRef[],
  current: FileRef | null,
  delta: number,
): FileRef | null {
  if (order.length === 0) return null;
  const index = order.findIndex((f) => sameFile(f, current));
  if (index < 0) return order[0] ?? null;
  return order[Math.max(0, Math.min(order.length - 1, index + delta))] ?? null;
}
