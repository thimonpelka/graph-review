/** localStorage key prefix before the tool was renamed to graph-review. */
const LEGACY_PREFIX = 'review-tool:';
const PREFIX = 'graph-review:';

/**
 * Renames pre-rename localStorage keys (UI preferences, unsent comment drafts) to the current
 * prefix; a key that already exists under the new prefix wins. Storage errors are ignored.
 */
export function migrateLegacyStorage(storage: Storage | null): number {
  if (!storage) return 0;
  let moved = 0;
  try {
    const legacy: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(LEGACY_PREFIX)) legacy.push(key);
    }
    for (const key of legacy) {
      const value = storage.getItem(key);
      const target = PREFIX + key.slice(LEGACY_PREFIX.length);
      if (value !== null && storage.getItem(target) === null) {
        storage.setItem(target, value);
        moved++;
      }
      storage.removeItem(key);
    }
  } catch {
    // Storage disabled or full: the old keys simply stay unused.
  }
  return moved;
}
