import { useSyncExternalStore } from 'react';
import { PermissionsAndroid } from 'react-native';
import type * as SQLite from 'expo-sqlite';
import type { StaffMember, VoiceRecording } from '@similia/core';
import SimiliaNative, { type PlayerEvent, type RecorderEvent } from '../../modules/similia-native';
import { getAudioMasterKeyHex } from '../db/client';
import { updateVoiceTranscript } from '../db/repository';
import { withSystemUi } from '../security/system-ui';
import { findAudio } from './recordings';
import { getInstalledModelId, transcribe } from './transcriber';

function store<T>(first: T) {
  let value = first;
  const watchers = new Set<() => void>();
  return {
    get: () => value,
    set(v: T) {
      value = v;
      for (const w of [...watchers]) w();
    },
    watch(w: () => void) {
      watchers.add(w);
      return () => void watchers.delete(w);
    },
  };
}

const recorder = store<RecorderEvent | null>(null);
const player = store<PlayerEvent | null>(null);
/** The recording whose transcript is being written, and how far it is. */
const writing = store<{ id: string; part: number } | null>(null);
const stopped = new Set<(e: RecorderEvent) => void>();

// The recorder outlives this screen: after a restart of the app's window it may already be running.
recorder.set(SimiliaNative.recorderStatus());
SimiliaNative.addListener('onRecorder', (e) => {
  recorder.set(e.state === 'recording' ? e : null);
  if (e.state === 'stopped') for (const f of [...stopped]) f(e);
});
SimiliaNative.addListener('onPlayer', (e) => player.set(e));

/** Which recording is running. Changes only when one starts or stops. */
export const useRecordingId = (): string | null => useSyncExternalStore(recorder.watch, () => recorder.get()?.id ?? null);
/** Follows every tick: use it in something small. */
export const useRecorder = (): RecorderEvent | null => useSyncExternalStore(recorder.watch, recorder.get);
export const usePlayer = (): PlayerEvent | null => useSyncExternalStore(player.watch, player.get);
export const useWriting = () => useSyncExternalStore(writing.watch, writing.get);
export const recordedMs = (): number => recorder.get()?.ms ?? 0;
export const recordingId = (): string | null => recorder.get()?.id ?? null;
export function onRecordingStopped(f: (e: RecorderEvent) => void): () => void {
  stopped.add(f);
  return () => void stopped.delete(f);
}

export async function askForMicrophone(): Promise<boolean> {
  return withSystemUi(async () => {
    const mic = await PermissionsAndroid.request('android.permission.RECORD_AUDIO');
    // Without it recording still works; only the notification with its Stop button stays hidden.
    if (mic === 'granted') await PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS').catch(() => {});
    return mic === 'granted';
  });
}

let playedBy = '';
/** True for the one player on the screen that started what is heard or paused now. */
export const startedBy = (owner: string): boolean => playedBy === owner;

export async function play(rec: Pick<VoiceRecording, 'id' | 'audio_sha256' | 'audio_path'>, fromMs: number, owner: string): Promise<boolean> {
  const path = await findAudio(rec);
  if (!path) return false;
  playedBy = owner;
  await SimiliaNative.play(rec.id, path, await getAudioMasterKeyHex(), Math.max(0, Math.round(fromMs)));
  return true;
}

/** One at a time. False if there is no speech model, or the sound is on another device. */
export async function writeTranscript(db: SQLite.SQLiteDatabase, actor: StaffMember, deviceId: string, rec: VoiceRecording): Promise<boolean> {
  const model = await getInstalledModelId();
  const path = model && (await findAudio(rec));
  if (!model || !path || writing.get()) return false;
  writing.set({ id: rec.id, part: 0 });
  try {
    const t = await transcribe(path, rec.language_hint, model, rec.duration_ms, (part) => writing.set({ id: rec.id, part }));
    await updateVoiceTranscript(db, actor, deviceId, rec.id, {
      rawTranscript: t.text,
      // What a person corrected stays.
      editedTranscript: rec.edited_transcript || t.text,
      detectedLanguage: t.language,
      segmentsJson: JSON.stringify(t.segments),
    });
    return true;
  } finally {
    writing.set(null);
  }
}
