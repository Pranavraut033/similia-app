import { SCHEMA_VERSION } from './migrations.ts';
import { SYNCED_TABLES_JSON } from './sql.generated.ts';
import type { StaffRole, SyncTableName } from './types.ts';

// The phone's half of the sync. The computer (sync_server.rs) does all merging. See docs/sync-contract.md.

export const PROTOCOL = 2;

export interface SyncedTable {
  name: SyncTableName;
  /** Which devices receive it, and which may change it: any, those of doctors, those of the admin doctor. */
  readers: 'all' | 'clinical' | 'admin';
  writers: 'all' | 'clinical' | 'admin';
  appendOnly: boolean;
  /** Synced columns besides id, hlc and updated_by. */
  columns: string[];
  /** Columns a front-desk device never receives. */
  clinical: string[];
  /** Columns where two different edits are both kept. */
  keepBoth: string[];
  /** Columns that stay on the device. */
  local: string[];
}

/** In sync order: a table comes after every table it points at. */
export const SYNCED_TABLES: readonly SyncedTable[] = JSON.parse(SYNCED_TABLES_JSON);

type Value = string | number | null;
type Row = Record<string, Value>;

/** The part of expo-sqlite this needs. */
export interface SyncDb {
  execAsync(sql: string): Promise<unknown>;
  runAsync(sql: string, params: Value[]): Promise<unknown>;
  getAllAsync<T>(sql: string, params: Value[]): Promise<T[]>;
  getFirstAsync<T>(sql: string, params: Value[]): Promise<T | null>;
}

/** One changed row. `was` holds the old value of each column in `set`, or null if the hub has not seen the row. */
export interface PushRow {
  id: string;
  hlc: string;
  updated_by: string;
  set: Row;
  was: Row | null;
}

export interface SyncRequest {
  v: number;
  schemaVersion: number;
  epoch: string;
  cursor: number;
  changes: Partial<Record<SyncTableName, PushRow[]>>;
}

export type RejectReason = 'forbidden' | 'invalid' | 'send_whole_row';

export interface SyncResponse {
  epoch: string;
  cursor: number;
  serverTime: number;
  rejected: { table: SyncTableName; id: string; reason: RejectReason; detail: string }[];
  /** Whole rows, without the columns this device may not see. */
  rows: Partial<Record<SyncTableName, Row[]>>;
  /** Recordings the hub has no audio for yet. */
  audioWanted: string[];
}

export const SYNC_ERROR_CODES = [
  'bad_code', 'different_clinic', 'not_set_up', 'update_needed', 'new_epoch', 'revoked', 'wipe_first', 'unreachable', 'failed',
] as const;
export type SyncErrorCode = (typeof SYNC_ERROR_CODES)[number];

/** `code` picks the sentence to show: UI_STRINGS[locale].syncErrors[code]. */
export class SyncError extends Error {
  code: SyncErrorCode;
  constructor(code: SyncErrorCode, message: string = code) {
    super(message);
    this.code = code;
  }
}

export interface HubReply {
  status: number;
  body: string;
}

/** Turns any reply that is not 200 into a SyncError. */
export function readReply<T>(res: HubReply): T {
  let data: unknown;
  try {
    data = JSON.parse(res.body);
  } catch {
    throw new SyncError('failed', `HTTP ${res.status}`);
  }
  if (res.status === 200) return data as T;
  const { code, message } = (data ?? {}) as { code?: SyncErrorCode; message?: string };
  throw new SyncError(code && SYNC_ERROR_CODES.includes(code) ? code : 'failed', message ?? `HTTP ${res.status}`);
}

async function meta(db: SyncDb, key: string): Promise<string> {
  return (await db.getFirstAsync<{ value: string }>('SELECT value FROM schema_meta WHERE key = ?', [key]))?.value ?? '';
}

async function setMeta(db: SyncDb, key: string, value: string): Promise<void> {
  await db.runAsync('INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, value]);
}

/** A column the other side left out, an empty text and a null all mean "nothing written". */
const same = (a: Value | undefined, b: Value | undefined) => (a ?? '') === (b ?? '');

const allColumns = (t: SyncedTable) => ['id', 'hlc', 'updated_by', ...t.columns];

interface SentRow {
  table: SyncTableName;
  id: string;
  seq: number;
  row: Row;
}

/** Everything written here since the last sync. Run it inside a transaction. */
export async function buildPush(db: SyncDb): Promise<{ request: SyncRequest; sent: SentRow[] }> {
  const changes: SyncRequest['changes'] = {};
  const sent: SentRow[] = [];
  for (const t of SYNCED_TABLES) {
    const rows = await db.getAllAsync<Row & { sync_seq: number; sync_base: string | null }>(
      `SELECT ${allColumns(t).map((c) => `t.${c}`).join(', ')}, s.seq AS sync_seq, s.base_json AS sync_base
       FROM sync_rows s JOIN ${t.name} t ON t.id = s.row_id
       WHERE s.table_name = ? AND s.seq > s.sent_seq ORDER BY s.seq`,
      [t.name],
    );
    if (!rows.length) continue;
    changes[t.name] = rows.map(({ sync_seq, sync_base, ...rest }) => {
      const row = rest as Row;
      sent.push({ table: t.name, id: String(row.id), seq: sync_seq, row });
      const base = sync_base ? (JSON.parse(sync_base) as Row) : null;
      const changed = t.columns.filter((c) => !base || !same(row[c], base[c]));
      const pick = (from: Row) => Object.fromEntries(changed.map((c) => [c, from[c] ?? null]));
      return { id: String(row.id), hlc: String(row.hlc), updated_by: String(row.updated_by), set: pick(row), was: base && pick(base) };
    });
  }
  const request: SyncRequest = {
    v: PROTOCOL,
    schemaVersion: SCHEMA_VERSION,
    epoch: await meta(db, 'epoch'),
    cursor: Number(await meta(db, 'cursor')) || 0,
    changes,
  };
  return { request, sent };
}

/**
 * Stores what the hub sent and moves the cursor. Run it inside one transaction, so the cursor
 * never moves without the rows.
 */
export async function applyPull(db: SyncDb, res: SyncResponse, sent: readonly SentRow[]): Promise<{ received: number }> {
  // Rows can point at others in the same table (an amended prescription), so check links at the end.
  await db.execAsync('PRAGMA defer_foreign_keys = ON');
  const rejected = new Map(res.rejected.map((r) => [`${r.table}/${r.id}`, r.reason]));
  for (const s of sent) {
    const reason = rejected.get(`${s.table}/${s.id}`);
    // A forbidden change is undone: the hub's row comes back and must not be skipped below.
    const undone = reason === 'forbidden' && res.rows[s.table]?.some((r) => r.id === s.id);
    if (!reason || undone) {
      // Only up to the version that was sent: an edit made meanwhile stays unsent.
      await db.runAsync('UPDATE sync_rows SET sent_seq = ?, base_json = ? WHERE table_name = ? AND row_id = ?', [s.seq, JSON.stringify(s.row), s.table, s.id]);
    } else if (reason === 'send_whole_row') {
      await db.runAsync('UPDATE sync_rows SET base_json = NULL WHERE table_name = ? AND row_id = ?', [s.table, s.id]);
    }
  }
  const unsent = new Set(
    (await db.getAllAsync<{ k: string }>("SELECT table_name || '/' || row_id AS k FROM sync_rows WHERE seq > sent_seq", [])).map((r) => r.k),
  );
  let received = 0;
  for (const t of SYNCED_TABLES) {
    for (const row of res.rows[t.name] ?? []) {
      // Edited here since: the next sync sends it, the hub merges, and the result comes back.
      if (unsent.has(`${t.name}/${row.id}`)) continue;
      if (t.name === 'patients') {
        // Whoever has this number here gives it up. If that row is in this answer too, it gets its own back.
        await db.runAsync("UPDATE patients SET clinic_uid = clinic_uid || '-' || substr(id, 1, 4) WHERE clinic_uid = ? AND id <> ?", [row.clinic_uid!, row.id!]);
      }
      const cols = allColumns(t).filter((c) => row[c] !== undefined);
      await db.runAsync(
        `INSERT INTO ${t.name} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
         ON CONFLICT (id) DO UPDATE SET ${cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}`,
        cols.map((c) => row[c]!),
      );
      received++;
    }
  }
  // After all rows, because a withdrawn consent also changes recordings that came before it.
  for (const t of SYNCED_TABLES) {
    for (const row of res.rows[t.name] ?? []) {
      if (unsent.has(`${t.name}/${row.id}`)) continue;
      await db.runAsync('UPDATE sync_rows SET sent_seq = seq, base_json = ? WHERE table_name = ? AND row_id = ?', [JSON.stringify(row), t.name, String(row.id)]);
    }
  }
  await setMeta(db, 'cursor', String(res.cursor));
  return { received };
}

/** Start over with a hub: everything is offered again, and everything is fetched again. */
async function startOver(db: SyncDb, epoch: string): Promise<void> {
  await db.runAsync('UPDATE sync_rows SET sent_seq = 0, base_json = NULL', []);
  await setMeta(db, 'epoch', epoch);
  await setMeta(db, 'cursor', '0');
}

/** Runs `work` as one transaction. On the phone: inside withWriteLock. */
export type InTransaction = <T>(work: () => Promise<T>) => Promise<T>;

export interface SyncResult {
  sent: number;
  received: number;
  rejected: SyncResponse['rejected'];
  audioWanted: string[];
  /** How far this device's clock is from the hub's. Warn past five minutes; never refuse to sync. */
  clockOffsetMs: number;
}

/** One full sync. Safe to repeat after any failure. */
export async function syncOnce(db: SyncDb, inTransaction: InTransaction, send: (request: SyncRequest) => Promise<HubReply>): Promise<SyncResult> {
  for (let attempt = 0; ; attempt++) {
    const { request, sent } = await inTransaction(() => buildPush(db));
    try {
      const res = readReply<SyncResponse>(await send(request));
      const { received } = await inTransaction(() => applyPull(db, res, sent));
      return { sent: sent.length, received, rejected: res.rejected, audioWanted: res.audioWanted, clockOffsetMs: Date.now() - res.serverTime };
    } catch (e) {
      // The computer was restored from a backup, so its numbers mean nothing here any more.
      if (attempt > 0 || !(e instanceof SyncError) || e.code !== 'new_epoch') throw e;
      await inTransaction(() => startOver(db, e.message));
    }
  }
}

// ---- pairing ----

export interface PairRequest {
  v: number;
  schemaVersion: number;
  pairToken: string;
  deviceId: string;
  deviceName: string;
  /**
   * This device's own clinic, or null if it is new. A new computer takes it over.
   * audioKey is null when there are no recordings here: then the clinic's key can simply replace it.
   */
  clinic: { id: string; name: string; audioKey: string | null } | null;
}

export interface PairResponse {
  peerToken: string;
  /** Decided by the computer. */
  role: StaffRole;
  clinicId: string;
  clinicName: string;
  /** Hex. Null for a front-desk device: it never holds audio. */
  audioKey: string | null;
  epoch: string;
}

export async function buildPairRequest(
  db: SyncDb,
  input: { pairToken: string; deviceId: string; deviceName: string; audioKey: string },
): Promise<PairRequest> {
  const own = await db.getFirstAsync<{ id: string; clinic_name: string }>('SELECT id, clinic_name FROM clinic_config WHERE deleted_at IS NULL LIMIT 1', []);
  const hasAudio = await db.getFirstAsync("SELECT 1 FROM voice_recordings WHERE audio_sha256 <> '' LIMIT 1", []);
  return {
    v: PROTOCOL,
    schemaVersion: SCHEMA_VERSION,
    pairToken: input.pairToken,
    deviceId: input.deviceId,
    deviceName: input.deviceName,
    clinic: own && { id: own.id, name: own.clinic_name, audioKey: hasAudio ? input.audioKey : null },
  };
}

/**
 * Prepares the database for the hub it was just paired with. Run it inside a transaction, before the
 * tokens and the audio key are stored. The first sync then brings the clinic and its staff.
 */
export async function acceptPairing(db: SyncDb, res: PairResponse): Promise<void> {
  if (res.role === 'receptionist' && (await db.getFirstAsync('SELECT 1 FROM visits LIMIT 1', []))) throw new SyncError('wipe_first');
  await startOver(db, res.epoch);
}
