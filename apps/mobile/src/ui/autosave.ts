import { useEffect, useRef, useState } from 'react';
import { used } from '../shell/idle';

/** A value that is written to the record a moment after the last change, and at once when the screen goes. */
export function useAutosave<T>(first: T, save: (v: T) => Promise<unknown>): [T, (v: T) => void, () => Promise<unknown>] {
  const [value, setValue] = useState(first);
  const pending = useRef<{ v: T; timer: ReturnType<typeof setTimeout> } | null>(null);
  const latest = useRef(save);
  latest.current = save;
  const flush = async () => {
    const p = pending.current;
    if (!p) return;
    clearTimeout(p.timer);
    pending.current = null;
    await latest.current(p.v);
  };
  useEffect(() => () => void flush().catch(() => {}), []);
  const set = (v: T) => {
    used();
    setValue(v);
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = { v, timer: setTimeout(() => void flush().catch(() => {}), 500) };
  };
  return [value, set, flush];
}
