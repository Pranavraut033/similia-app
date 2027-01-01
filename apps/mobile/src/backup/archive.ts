import * as FileSystem from 'expo-file-system/legacy';
import type * as SQLite from 'expo-sqlite';
import SimiliaNative from '../../modules/similia-native';
import {
  AUDIO_DIR,
  DB_PATH,
  beginRestore,
  closeClinicDb,
  finishRestore,
  forgetDeviceId,
  openClinicDb,
  readClinicKeys,
  undoRestore,
  withWriteLock,
  writeClinicKeys,
} from '../db/client';
import { localDateTime } from '@similia/core';
import { setLocal } from '../db/repository';
import { forgetHub } from '../sync/client';
import { fileRecordings } from '../voice/recordings';

const DOCS = FileSystem.documentDirectory!;
const BACKUP_DIR = `${DOCS}backups`;

export const MIN_PASSPHRASE = 10;

/**
 * Writes one passphrase-encrypted file (database, its keys, audio) and asks where to save it: Google Drive
 * is one of the places. The passphrase is never stored. Null if the person cancelled.
 */
export async function createBackup(db: SQLite.SQLiteDatabase, deviceId: string, passphrase: string): Promise<{ sizeBytes: number } | null> {
  if (passphrase.length < MIN_PASSPHRASE) throw new Error(`Use at least ${MIN_PASSPHRASE} characters.`);
  // A recording that only just ended belongs in it.
  await fileRecordings(db, deviceId);
  await FileSystem.deleteAsync(BACKUP_DIR, { idempotent: true });
  const now = localDateTime(new Date().toISOString());
  const name = `similia-${now.date}-${now.time.replace(':', '-')}.similia-bak`;
  const uri = `${BACKUP_DIR}/${name}`;
  try {
    const keys = JSON.stringify(await readClinicKeys());
    // Holding the write lock keeps the database file still while it is copied.
    const sizeBytes = await withWriteLock(async () => {
      await db.execAsync('PRAGMA wal_checkpoint(TRUNCATE);');
      return SimiliaNative.createBackup(uri, passphrase, keys, DB_PATH, AUDIO_DIR);
    });
    if (!(await SimiliaNative.saveFileAs(uri, name))) return null;
    // Only now: a backup that never left this device does not count.
    await setLocal(db, 'last_backup', new Date().toISOString());
    return { sizeBytes };
  } finally {
    await FileSystem.deleteAsync(BACKUP_DIR, { idempotent: true });
  }
}

/**
 * Replaces this phone's records with the backup. Nothing is touched until the whole file has
 * decrypted; the previous data is moved aside (never deleted) and put back if anything fails.
 */
export async function restoreBackup(sourceUri: string, passphrase: string): Promise<void> {
  // Its key and its row belong to the records that are about to be replaced.
  if (SimiliaNative.activeRecordingId()) throw Object.assign(new Error('A recording is running.'), { code: 'already_recording' });
  const staging = `${FileSystem.cacheDirectory}restore`;
  try {
    await SimiliaNative.readBackup(sourceUri, passphrase, staging);
    const keys = JSON.parse(await FileSystem.readAsStringAsync(`${staging}/keys.json`)) as {
      dbKey: string;
      audioKey: string;
    };
    if (![keys.dbKey, keys.audioKey].every((k) => /^[0-9a-f]{64}$/.test(k))) {
      throw new Error('The backup holds no usable keys.');
    }

    await closeClinicDb();
    try {
      await beginRestore();
      await writeClinicKeys(keys);
      await FileSystem.makeDirectoryAsync(`${DOCS}SQLite`, { intermediates: true });
      await FileSystem.moveAsync({ from: `${staging}/similia.db`, to: DB_PATH });
      if ((await FileSystem.getInfoAsync(`${staging}/audio`)).exists) {
        await FileSystem.moveAsync({ from: `${staging}/audio`, to: AUDIO_DIR });
      }
      const opened = await openClinicDb({ afterRestore: true });
      const staff = opened.healthy
        ? await opened.db.getFirstAsync<{ c: number }>('SELECT COUNT(*) AS c FROM staff_members')
        : null;
      if (!staff?.c) throw new Error('The restored database could not be opened. Nothing was changed.');
      // The computer must see a new device: the old one may still be in use, or lost.
      await forgetHub();
      await forgetDeviceId();
      await finishRestore();
    } catch (e) {
      await closeClinicDb();
      await undoRestore();
      throw e;
    }
  } finally {
    // Holds the keys in plain text.
    await FileSystem.deleteAsync(staging, { idempotent: true });
  }
}
