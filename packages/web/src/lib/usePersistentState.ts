import { useCallback, useEffect, useState } from 'react';
import { sharedPreferences } from '../api/persistence.js';
import { STORAGE_PREFIX } from './preferences.js';

/**
 * UI preference kept by the server (global per user, so it survives restarts on another port)
 * and cached in localStorage: the first render uses the cached value, the server's value follows.
 * Changes made in another window (a pop-out) apply here too.
 */
export function usePersistentState<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState(() => sharedPreferences().cached(key, initial));
  const [fallback] = useState(initial);
  useEffect(() => {
    const preferences = sharedPreferences();
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_PREFIX + key) setValue(preferences.cached(key, fallback));
    };
    window.addEventListener('storage', onStorage);
    const unwatch = preferences.watch(key, (next) => setValue(next as T));
    return () => {
      window.removeEventListener('storage', onStorage);
      unwatch();
    };
  }, [key, fallback]);
  const update = useCallback(
    (next: T) => {
      setValue(next);
      sharedPreferences().set(key, next);
    },
    [key],
  );
  return [value, update];
}
