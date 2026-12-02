import { useCallback, useEffect, useState } from 'react';

const PREFIX = 'graph-review:';

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

/**
 * UI preference persisted in localStorage (falls back to memory when storage is unavailable).
 * Changes made in another window (a pop-out) apply here too.
 */
export function usePersistentState<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState(() => read(key, initial));
  const [fallback] = useState(initial);
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === PREFIX + key) setValue(read(key, fallback));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [key, fallback]);
  const update = useCallback(
    (next: T) => {
      setValue(next);
      try {
        localStorage.setItem(PREFIX + key, JSON.stringify(next));
      } catch {
        // Storage disabled: keep the in-memory value.
      }
    },
    [key],
  );
  return [value, update];
}
