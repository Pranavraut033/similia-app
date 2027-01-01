import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

/** What a command refuses with. `code` picks the sentence; `message` is the fallback. */
export class ApiError extends Error {
  constructor(readonly code: string, message: string, readonly seconds?: number) {
    super(message);
  }
}

// Development only: outside the Tauri window the same commands go through src-tauri/src/bridge.rs.
const BRIDGE = import.meta.env.DEV && !isTauri() ? 'http://127.0.0.1:47900' : null;

export const LOCKED = 'similia:locked';

export async function call<T = null>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  try {
    if (!BRIDGE) return await invoke<T>('call', { name, args });
    const res = await fetch(`${BRIDGE}/call/${name}`, { method: 'POST', body: JSON.stringify(args) });
    if (!res.ok) throw await res.json();
    return (await res.json()) as T;
  } catch (e) {
    const f = e as { code?: string; message?: string; seconds?: number };
    const error = new ApiError(f?.code ?? 'failed', f?.message ?? String(e), f?.seconds);
    if (error.code === 'locked') window.dispatchEvent(new Event(LOCKED));
    throw error;
  }
}

export const recordingUrl = (id: string): string => (BRIDGE ? `${BRIDGE}/recording/${id}` : convertFileSrc(id, 'recording'));

// ---- what changed since we last looked: our own writes, and rows a phone sent ----

export interface Pulse {
  seq: number;
  conflicts: number;
  lastBackupAt: string | null;
  hubError: string | null;
}

let pulse: Pulse = { seq: 0, conflicts: 0, lastBackupAt: null, hubError: null };
const listeners = new Set<() => void>();

export async function checkPulse(): Promise<void> {
  const next = await call<Pulse>('pulse');
  if (JSON.stringify(next) === JSON.stringify(pulse)) return;
  pulse = next;
  listeners.forEach((l) => l());
}

export function usePulse(): Pulse {
  return useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => pulse);
}

/** Writes, then lets every open list notice. */
export async function write<T = null>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const out = await call<T>(name, args);
  await checkPulse().catch(() => {});
  return out;
}

export interface Loaded<T> {
  data: T | undefined;
  error: ApiError | null;
  reload: () => void;
}

/** Reads through a command, again whenever its arguments or the records change. Pass null to wait. */
export function useCommand<T>(name: string, args: Record<string, unknown> | null = {}): Loaded<T> {
  const { seq } = usePulse();
  const key = args && JSON.stringify(args);
  const [state, setState] = useState<{ key: string | null; data?: T; error: ApiError | null }>({ key: null, error: null });
  const [again, setAgain] = useState(0);
  const newest = useRef(0);
  useEffect(() => {
    if (key === null) return;
    const mine = ++newest.current;
    call<T>(name, JSON.parse(key)).then(
      (data) => mine === newest.current && setState({ key, data, error: null }),
      (error: ApiError) => mine === newest.current && setState((s) => ({ key, data: s.key === key ? s.data : undefined, error })),
    );
  }, [name, key, seq, again]);
  const reload = useCallback(() => setAgain((n) => n + 1), []);
  // Never one patient's data under another's name.
  return { data: state.key === key ? state.data : undefined, error: state.key === key ? state.error : null, reload };
}

/** Like useCommand, but keeps the old list on screen while a new search runs. */
export function useSearch<T>(name: string, args: Record<string, unknown> | null): Loaded<T> {
  const now = useCommand<T>(name, args);
  const last = useRef<T | undefined>(undefined);
  if (now.data !== undefined) last.current = now.data;
  return { ...now, data: now.data ?? last.current };
}
