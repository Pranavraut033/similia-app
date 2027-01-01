import * as FileSystem from 'expo-file-system/legacy';
import type * as SQLite from 'expo-sqlite';
import { SyncError, readReply } from '@similia/core';
import SimiliaNative from '../../modules/similia-native';
import { AUDIO_DIR } from '../db/client';
import { listAudio } from '../db/repository';
import { audioFile, findAudio } from '../voice/recordings';
import type { PairedHubConfig } from './client';

const PIECE = 2 << 20;
const INCOMING = `${AUDIO_DIR.replace(/audio$/, '')}incoming`;

const url = (hub: PairedHubConfig, sha: string, offset: number) => `https://${hub.host}:${hub.port}/sync/audio/${sha}?offset=${offset}`;
const auth = (hub: PairedHubConfig) => ({ Authorization: `Bearer ${hub.peerToken}` });

async function online<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (e) {
    throw new SyncError('unreachable', e instanceof Error ? e.message : undefined);
  }
}

/** Sends one recording from wherever the computer already is. */
async function upload(hub: PairedHubConfig, sha: string, path: string): Promise<void> {
  // An empty piece asks how much has arrived.
  let length = 0;
  let offset = 0;
  let restarted = false;
  for (;;) {
    const reply = await online(SimiliaNative.putPiece(url(hub, sha, offset), hub.certSha256, auth(hub), path, offset, length));
    if (reply.status === 422 && !restarted) {
      // What arrived does not add up to this file; the computer has thrown it away.
      restarted = true;
      offset = 0;
      continue;
    }
    const { received, complete } = readReply<{ received: number; complete: boolean }>(reply);
    if (complete) return;
    if (length && received <= offset) throw new SyncError('failed', 'the upload does not move on');
    offset = received;
    length = PIECE;
  }
}

/** False if the computer does not have it yet either. */
async function download(hub: PairedHubConfig, sha: string): Promise<boolean> {
  const part = `${INCOMING}/${sha}.part`;
  const info = await FileSystem.getInfoAsync(part);
  let offset = info.exists ? info.size : 0;
  for (;;) {
    const reply = await online(SimiliaNative.getPiece(url(hub, sha, offset), hub.certSha256, auth(hub), part, offset));
    if (reply.status === 404) return false;
    if (reply.status !== 200) readReply(reply);
    offset += reply.received;
    if (offset < reply.total && reply.received > 0) continue;
    if (offset !== reply.total || (await SimiliaNative.sha256File(part)) !== sha) {
      await FileSystem.deleteAsync(part, { idempotent: true });
      throw new SyncError('failed', 'a recording arrived damaged');
    }
    await FileSystem.makeDirectoryAsync(AUDIO_DIR, { intermediates: true });
    await FileSystem.moveAsync({ from: part, to: audioFile(sha) });
    return true;
  }
}

/** Moves recordings both ways. Returns how many are still to come or go. One that fails does not hold up the rest. */
export async function moveAudio(
  db: SQLite.SQLiteDatabase,
  hub: PairedHubConfig,
  wanted: readonly string[],
  onLeft: (left: number) => void = () => {},
): Promise<number> {
  // A front-desk device never holds sound.
  if (hub.role === 'receptionist') return 0;
  const jobs: (() => Promise<boolean>)[] = [];
  for (const rec of await listAudio(db)) {
    const path = await findAudio(rec);
    if (path && wanted.includes(rec.audio_sha256)) jobs.push(() => upload(hub, rec.audio_sha256, path).then(() => true));
    if (!path) jobs.push(() => download(hub, rec.audio_sha256));
  }
  let left = jobs.length;
  onLeft(left);
  for (const job of jobs) {
    try {
      if (await job()) onLeft(--left);
    } catch (e) {
      if (e instanceof SyncError && (e.code === 'unreachable' || e.code === 'revoked')) throw e;
    }
  }
  return left;
}
