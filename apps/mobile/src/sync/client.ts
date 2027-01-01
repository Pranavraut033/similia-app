import type * as SQLite from 'expo-sqlite';
import * as SecureStore from 'expo-secure-store';
import {
  SyncError,
  acceptPairing,
  buildPairRequest,
  parsePairingQr,
  readReply,
  syncOnce,
  type HubReply,
  type InTransaction,
  type PairResponse,
  type StaffRole,
  type SyncDb,
  type SyncResult,
} from '@similia/core';
import SimiliaNative from '../../modules/similia-native';
import { getAudioMasterKeyHex, withWriteLock, writeAudioKey } from '../db/client';
import { dataChanged, getLocal, setLocal } from '../db/repository';
import { emptyAudioTrash, fileRecordings } from '../voice/recordings';
import { moveAudio } from './audio';

const HUB_CONFIG_SLOT = 'similia.hub.config.v2';

export interface PairedHubConfig {
  host: string;
  port: number;
  certSha256: string;
  peerToken: string;
  /** Decided by the computer: what this phone may receive. */
  role: StaffRole;
  clinicId: string;
  clinicName: string;
}

export async function getPairedHub(): Promise<PairedHubConfig | null> {
  const raw = await SecureStore.getItemAsync(HUB_CONFIG_SLOT);
  return raw ? (JSON.parse(raw) as PairedHubConfig) : null;
}

const storeHub = (hub: PairedHubConfig) =>
  SecureStore.setItemAsync(HUB_CONFIG_SLOT, JSON.stringify(hub), { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });

/** After a restore, or to pair with another computer. */
export const forgetHub = (): Promise<void> => SecureStore.deleteItemAsync(HUB_CONFIG_SLOT);

type Address = Pick<PairedHubConfig, 'host' | 'port' | 'certSha256'>;

async function post(hub: Address, path: string, body: unknown, token?: string): Promise<HubReply> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    return await SimiliaNative.pinnedRequest(`https://${hub.host}:${hub.port}${path}`, 'POST', hub.certSha256, headers, JSON.stringify(body));
  } catch (e) {
    throw new SyncError('unreachable', e instanceof Error ? e.message : undefined);
  }
}

const inTransaction = (db: SQLite.SQLiteDatabase): InTransaction => <T>(work: () => Promise<T>) =>
  withWriteLock(async () => {
    let out!: T;
    await db.withTransactionAsync(async () => {
      out = await work();
    });
    return out;
  });

export async function pairWithDesktopQr(db: SQLite.SQLiteDatabase, qrRaw: string, deviceId: string, deviceName: string): Promise<PairedHubConfig> {
  const { host, port, certSha256, pairToken } = parsePairingQr(qrRaw);
  // Joining can replace the audio key, so nothing may still be locked with the old one.
  if (SimiliaNative.activeRecordingId()) throw new Error('already_recording');
  if ((await fileRecordings(db, deviceId)).failed) throw new Error('A recording on this device could not be saved yet.');
  const address = { host, port, certSha256 };
  const request = await buildPairRequest(db as SyncDb, { pairToken, deviceId, deviceName, audioKey: await getAudioMasterKeyHex() });
  const res = readReply<PairResponse>(await post(address, '/pair', request));
  await inTransaction(db)(() => acceptPairing(db as SyncDb, res));
  if (res.audioKey) await writeAudioKey(res.audioKey);
  const hub: PairedHubConfig = { ...address, peerToken: res.peerToken, role: res.role, clinicId: res.clinicId, clinicName: res.clinicName };
  // Last: until this is stored the phone counts as not paired, and pairing again is safe.
  await storeHub(hub);
  dataChanged();
  return hub;
}

/** Tries another address for the same computer. Kept only if its certificate matches. */
export async function tryAddress(host: string): Promise<boolean> {
  const hub = await getPairedHub();
  if (!hub) return false;
  const m = /^(?:https:\/\/)?(\[[^\]]+\]|[^:/\s]+)(?::(\d{1,5}))?\/?$/.exec(host.trim());
  if (!m) return false;
  return moveTo(hub, { host: m[1]!, port: m[2] ? Number(m[2]) : hub.port });
}

async function moveTo(hub: PairedHubConfig, at: { host: string; port: number }): Promise<boolean> {
  try {
    const res = await SimiliaNative.pinnedRequest(`https://${at.host}:${at.port}/health`, 'GET', hub.certSha256, {});
    if (res.status !== 200) return false;
  } catch {
    return false;
  }
  await storeHub({ ...hub, ...at });
  return true;
}

/** The router gave the computer a new address: ask the Wi-Fi for it by name. */
async function findAgain(hub: PairedHubConfig): Promise<PairedHubConfig | null> {
  const at = await SimiliaNative.findHub(`Similia-${hub.certSha256.slice(0, 16)}`, 5000).catch(() => null);
  return at && (at.host !== hub.host || at.port !== hub.port) && (await moveTo(hub, at)) ? getPairedHub() : null;
}

export interface SyncOutcome extends SyncResult {
  at: string;
  audioLeft: number;
}

export type SyncProgress = { state: 'idle' } | { state: 'running'; audioLeft: number };
let progress: SyncProgress = { state: 'idle' };
const watchers = new Set<() => void>();
export const syncProgress = (): SyncProgress => progress;
export function onSyncProgress(watch: () => void): () => void {
  watchers.add(watch);
  return () => watchers.delete(watch);
}
function setProgress(p: SyncProgress) {
  progress = p;
  for (const w of watchers) w();
}

/** What the last finished sync said. Null if this device never synced. */
export async function lastSync(db: SQLite.SQLiteDatabase): Promise<SyncOutcome | null> {
  const raw = await getLocal(db, 'last_sync');
  return raw ? (JSON.parse(raw) as SyncOutcome) : null;
}

/** Rows written here that the computer has not confirmed. */
export async function countUnsent(db: SQLite.SQLiteDatabase): Promise<number> {
  return (await db.getFirstAsync<{ c: number }>('SELECT COUNT(*) AS c FROM sync_rows WHERE seq > sent_seq'))?.c ?? 0;
}

let running: Promise<SyncOutcome> | null = null;

/** One sync at a time: a second call joins the one that is running. Rows first, then recordings. */
export function runSync(db: SQLite.SQLiteDatabase): Promise<SyncOutcome> {
  running ??= (async () => {
    setProgress({ state: 'running', audioLeft: 0 });
    let hub = await getPairedHub();
    if (!hub) throw new SyncError('not_set_up');
    const rows = (to: PairedHubConfig) => syncOnce(db as SyncDb, inTransaction(db), (request) => post(to, '/sync/delta', request, to.peerToken));
    let result: SyncResult;
    try {
      result = await rows(hub);
    } catch (e) {
      const moved = e instanceof SyncError && e.code === 'unreachable' ? await findAgain(hub) : null;
      if (!moved) throw e;
      hub = moved;
      result = await rows(hub);
    }
    dataChanged();
    // Withdrawn consents that just arrived: their sound goes before anything else moves.
    await emptyAudioTrash(db);
    const outcome: SyncOutcome = { ...result, at: new Date().toISOString(), audioLeft: 0 };
    await setLocal(db, 'last_sync', JSON.stringify(outcome));
    try {
      outcome.audioLeft = await moveAudio(db, hub, result.audioWanted, (audioLeft) => setProgress({ state: 'running', audioLeft }));
    } catch (e) {
      // The records did arrive. The recordings carry on at the next sync, from where they stopped.
      if (e instanceof SyncError && e.code === 'revoked') throw e;
      outcome.audioLeft = -1;
    }
    await setLocal(db, 'last_sync', JSON.stringify(outcome));
    return outcome;
  })().finally(() => {
    running = null;
    setProgress({ state: 'idle' });
  });
  return running;
}
