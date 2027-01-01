import { SyncError, type UiStrings } from '@similia/core';

/** What went wrong, in words the person can act on. */
export function explain(e: unknown, s: UiStrings): string {
  if (e instanceof SyncError) return s.syncErrors[e.code] ?? s.syncErrors.failed;
  const code = (e as { code?: string } | null)?.code;
  if (code === 'mic_unavailable') return s.recording.micBusy;
  if (code === 'storage') return s.recording.storageFull;
  return e instanceof Error && e.message ? e.message : s.common.error;
}
