import { describe, expect, it } from 'vitest';
import { migrateLegacyStorage } from '../src/lib/storage-migration.js';

class MemoryStorage implements Storage {
  private readonly items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.items.set(key, value);
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
  clear() {
    this.items.clear();
  }
}

describe('migrateLegacyStorage', () => {
  it('renames pre-rename keys and keeps existing new ones', () => {
    const storage = new MemoryStorage();
    storage.setItem('review-tool:theme', '"dark"');
    storage.setItem('review-tool:drafts:pr-1', '{"a":1}');
    storage.setItem('graph-review:drafts:pr-1', '{"b":2}');
    storage.setItem('other', 'x');
    expect(migrateLegacyStorage(storage)).toBe(1);
    expect(storage.getItem('graph-review:theme')).toBe('"dark"');
    expect(storage.getItem('graph-review:drafts:pr-1')).toBe('{"b":2}');
    expect(storage.getItem('review-tool:theme')).toBeNull();
    expect(storage.getItem('review-tool:drafts:pr-1')).toBeNull();
    expect(storage.getItem('other')).toBe('x');
    expect(migrateLegacyStorage(storage)).toBe(0);
    expect(migrateLegacyStorage(null)).toBe(0);
  });
});
