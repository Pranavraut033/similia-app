import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';
import { Asset } from 'expo-asset';
import * as FileSystem from 'expo-file-system/legacy';
import { migrate } from '@similia/core';

const DB_KEY_SLOT = 'similia.db.key.v1';
const AUDIO_KEY_SLOT = 'similia.audio.key.v1';
const DEVICE_ID_SLOT = 'similia.device.id.v1';
const DEVICE_SEED_SLOT = 'similia.device.seed';

async function getOrCreateHexKey(slot: string, byteLength: number): Promise<string> {
  const existing = await SecureStore.getItemAsync(slot);
  if (existing && existing.length === byteLength * 2) {
    return existing;
  }
  const bytes = await Crypto.getRandomBytesAsync(byteLength);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  await SecureStore.setItemAsync(slot, hex, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  return hex;
}

export async function getAudioMasterKeyHex(): Promise<string> {
  return getOrCreateHexKey(AUDIO_KEY_SLOT, 32);
}

export async function readClinicKeys(): Promise<{ dbKey: string; audioKey: string }> {
  return { dbKey: await getOrCreateHexKey(DB_KEY_SLOT, 32), audioKey: await getAudioMasterKeyHex() };
}

export async function writeClinicKeys(keys: { dbKey: string; audioKey: string }): Promise<void> {
  const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
  await SecureStore.setItemAsync(DB_KEY_SLOT, keys.dbKey, options);
  await SecureStore.setItemAsync(AUDIO_KEY_SLOT, keys.audioKey, options);
}

/** Pairing gives a new phone the clinic's audio key. */
export async function writeAudioKey(keyHex: string): Promise<void> {
  await SecureStore.setItemAsync(AUDIO_KEY_SLOT, keyHex, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
}

export async function closeClinicDb(): Promise<void> {
  const open = clinic;
  clinic = null;
  await open?.db.closeAsync();
}

export async function getDeviceId(): Promise<string> {
  const existing = await SecureStore.getItemAsync(DEVICE_ID_SLOT);
  if (existing) return existing;
  const id = (await getOrCreateHexKey(DEVICE_SEED_SLOT, 4)).slice(0, 8);
  await SecureStore.setItemAsync(DEVICE_ID_SLOT, id);
  return id;
}

/** After a restore: this device is a new one to the computer. The seed goes too, or the same id would come back. */
export async function forgetDeviceId(): Promise<void> {
  await SecureStore.deleteItemAsync(DEVICE_ID_SLOT);
  await SecureStore.deleteItemAsync(DEVICE_SEED_SLOT);
}

// One handle, healthy or not: a second open would keep the old file alive through a restore.
let clinic: { db: SQLite.SQLiteDatabase; healthy: boolean } | null = null;
let booksDb: SQLite.SQLiteDatabase | null = null;

let writeQueue: Promise<unknown> = Promise.resolve();

/**
 * All writes share one connection, so they run one at a time: otherwise a second write joins an
 * open transaction, and a backup could copy the file while it is changing.
 */
export function withWriteLock<T>(work: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(work, work);
  writeQueue = run.catch(() => {});
  return run;
}

const DOCS = FileSystem.documentDirectory!;
export const DB_PATH = `${DOCS}SQLite/similia.db`;
export const AUDIO_DIR = `${DOCS}audio`;
/** Recordings still being written, encrypted. Outside AUDIO_DIR, so a backup never takes half of one. */
export const RECORDING_DIR = `${DOCS}recording`;
/** Everything that belongs to one database, journals included. */
const DATA_PATHS = [DB_PATH, `${DB_PATH}-journal`, `${DB_PATH}-wal`, `${DB_PATH}-shm`, AUDIO_DIR];
const RESTORE_SLOT = 'similia.restore.v1';
const OLD_KEYS_SLOT = 'similia.keys.before-restore.v1';

async function exists(path: string): Promise<boolean> {
  return (await FileSystem.getInfoAsync(path)).exists;
}

/**
 * Moves the current data aside before a restore. The note is written first, so a restore cut
 * short by a crash is undone at the next start. Old copies are never overwritten or deleted.
 */
export async function beginRestore(): Promise<void> {
  // Which files were there, so undoing can tell "never moved" from "added by the restore".
  const present: string[] = [];
  for (const path of DATA_PATHS) if (await exists(path)) present.push(path);
  const note = JSON.stringify({ tag: `.before-restore-${Date.now()}`, present, keys: await readClinicKeys() });
  await SecureStore.setItemAsync(OLD_KEYS_SLOT, note);
  await SecureStore.setItemAsync(RESTORE_SLOT, note);
  const { tag } = JSON.parse(note) as { tag: string };
  for (const path of present) await FileSystem.moveAsync({ from: path, to: `${path}${tag}` });
}

export async function finishRestore(): Promise<void> {
  await SecureStore.deleteItemAsync(RESTORE_SLOT);
}

export async function undoRestore(): Promise<void> {
  const note = await SecureStore.getItemAsync(RESTORE_SLOT);
  if (!note) return;
  const { tag, present, keys } = JSON.parse(note) as {
    tag: string;
    present: string[];
    keys: { dbKey: string; audioKey: string };
  };
  for (const path of DATA_PATHS) {
    const aside = `${path}${tag}`;
    if (await exists(aside)) {
      await FileSystem.deleteAsync(path, { idempotent: true });
      await FileSystem.moveAsync({ from: aside, to: path });
    } else if (!present.includes(path)) {
      // Added by the unfinished restore. A listed file with no aside copy was never moved.
      await FileSystem.deleteAsync(path, { idempotent: true });
    }
  }
  await writeClinicKeys(keys);
  await SecureStore.deleteItemAsync(RESTORE_SLOT);
}

export async function openClinicDb(options: { afterRestore?: boolean } = {}): Promise<{ db: SQLite.SQLiteDatabase; healthy: boolean }> {
  if (clinic) return clinic;
  if (!options.afterRestore) await undoRestore();
  const keyHex = await getOrCreateHexKey(DB_KEY_SLOT, 32);
  const db = await SQLite.openDatabaseAsync('similia.db', { useNewConnection: true });
  try {
    // Set SQLCipher key immediately before any read/write
    await db.execAsync(`PRAGMA key = "x'${keyHex}'";`);

    // Integrity check first so a corrupted DB is never silently overwritten
    let healthy = true;
    try {
      const check = await db.getFirstAsync<{ integrity_check: string }>('PRAGMA integrity_check;');
      healthy = !check || check.integrity_check === 'ok';
    } catch {
      healthy = false;
    }
    if (healthy) {
      await migrate({
        exec: (sql) => db.execAsync(sql),
        version: async () => {
          const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
          return row?.user_version ?? 0;
        },
      });
    }
    clinic = { db, healthy };
    return clinic;
  } catch (e) {
    await db.closeAsync();
    throw e;
  }
}

export async function openBooksDb(): Promise<SQLite.SQLiteDatabase> {
  if (booksDb) return booksDb;
  const dir = `${FileSystem.documentDirectory}SQLite/`;
  const asset = Asset.fromModule(require('../../assets/books.db'));
  // Named after its contents, so an app update that brings other books replaces these.
  const name = `books-${asset.hash ?? 'bundled'}.db`;
  if (!(await FileSystem.getInfoAsync(dir + name)).exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
    await asset.downloadAsync();
    if (!asset.localUri) throw new Error('Bundled books.db asset unavailable');
    for (const old of await FileSystem.readDirectoryAsync(dir)) if (/^books\b/.test(old)) await FileSystem.deleteAsync(dir + old, { idempotent: true });
    // Moved into place whole: a copy cut short must not pass for the books.
    await FileSystem.copyAsync({ from: asset.localUri, to: `${dir}books.part` });
    await FileSystem.moveAsync({ from: `${dir}books.part`, to: dir + name });
  }
  booksDb = await SQLite.openDatabaseAsync(name, { enableChangeListener: false });
  return booksDb;
}
