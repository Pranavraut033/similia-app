import * as FileSystem from 'expo-file-system/legacy';
import type * as SQLite from 'expo-sqlite';
import type { SpeechLanguageHint, StaffMember } from '@similia/core';
import SimiliaNative from '../../modules/similia-native';
import { AUDIO_DIR, RECORDING_DIR, getAudioMasterKeyHex } from '../db/client';
import { dropAudioTrash, dropJournal, fileRecording, listAudioTrash, listJournals, startJournal, updateJournal, uuid } from '../db/repository';

const tempFile = (id: string) => `${RECORDING_DIR}/${id}.sima`;
/** Named by its hash on every device (sync contract). */
export const audioFile = (sha256: string) => `${AUDIO_DIR}/${sha256}.sima`;
const exists = async (path: string) => (await FileSystem.getInfoAsync(path)).exists;

/** Where the sound is on this device, or null if it is only on another one. */
export async function findAudio(rec: { audio_sha256: string; audio_path: string }): Promise<string | null> {
  if (!rec.audio_sha256) return null;
  if (await exists(audioFile(rec.audio_sha256))) return audioFile(rec.audio_sha256);
  return rec.audio_path && (await exists(rec.audio_path)) ? rec.audio_path : null;
}

/** The caller has asked for the microphone. Rejects with a code: mic_unavailable, storage or already_recording. */
export async function startRecording(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  owner: { patientId: string; visitId: string; consentId: string; language: SpeechLanguageHint },
  texts: { title: string; stop: string },
): Promise<string> {
  const id = uuid();
  await startJournal(db, actor, { id, staffId: actor.id, ...owner });
  try {
    await SimiliaNative.startRecording(id, tempFile(id), await getAudioMasterKeyHex(), texts.title, texts.stop);
  } catch (e) {
    // Nothing was recorded. If something was, the line stays and the next filing finds it.
    if (!(await exists(tempFile(id)))) await dropJournal(db, id);
    throw e;
  }
  return id;
}

export interface Filed {
  /** Recordings that now have a row. */
  saved: string[];
  /** Files that could not be opened. They are left where they are. */
  failed: number;
}

let filing: Promise<unknown> = Promise.resolve();

/**
 * Turns every finished recording into a row: after the stop button, the notification, a call, a full disk,
 * or a crash found at the next start. Each step can be repeated, so being cut off here loses nothing either.
 */
export function fileRecordings(db: SQLite.SQLiteDatabase, deviceId: string): Promise<Filed> {
  const run = filing.then(() => fileNow(db, deviceId), () => fileNow(db, deviceId));
  filing = run.catch(() => {});
  return run;
}

async function fileNow(db: SQLite.SQLiteDatabase, deviceId: string): Promise<Filed> {
  const out: Filed = { saved: [], failed: 0 };
  for (const j of await listJournals(db)) {
    if (SimiliaNative.activeRecordingId() === j.id) continue;
    try {
      const temp = tempFile(j.id);
      let done = j.done;
      if (!done) {
        const measured = (await exists(temp)) ? await SimiliaNative.finishRecording(temp, await getAudioMasterKeyHex()) : null;
        if (!measured) {
          await FileSystem.deleteAsync(temp, { idempotent: true });
          await dropJournal(db, j.id);
          continue;
        }
        done = measured;
        // Noted before the move: after it, the temporary name is gone.
        await updateJournal(db, { ...j, done });
      }
      if (await exists(temp)) {
        await FileSystem.makeDirectoryAsync(AUDIO_DIR, { intermediates: true });
        await FileSystem.moveAsync({ from: temp, to: audioFile(done.sha256) });
      }
      await fileRecording(db, deviceId, { ...j, done });
      out.saved.push(j.id);
    } catch {
      out.failed++;
    }
  }
  if (out.saved.length) await emptyAudioTrash(db);
  return out;
}

/** Deletes the sound of purged recordings, wherever they were purged. */
export async function emptyAudioTrash(db: SQLite.SQLiteDatabase): Promise<void> {
  for (const t of await listAudioTrash(db)) {
    await FileSystem.deleteAsync(audioFile(t.audio_sha256), { idempotent: true });
    if (t.audio_path) await FileSystem.deleteAsync(t.audio_path, { idempotent: true });
    await dropAudioTrash(db, t.audio_sha256);
  }
}
