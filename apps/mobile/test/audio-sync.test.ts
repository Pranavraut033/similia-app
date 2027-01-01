import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beforeEach, it } from 'node:test';
import { migrate, type SyncResponse } from '@similia/core';
import { openMemoryDb, phone, runner } from './support/node-db.ts';

const { runSync, pairWithDesktopQr, getPairedHub, lastSync, tryAddress } = await import('../src/sync/client.ts');
const { audioFile } = await import('../src/voice/recordings.ts');
const repo = await import('../src/db/repository.ts');

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const mine = 'recorded here';
const theirs = 'recorded on the tablet';
const cert = 'ab'.repeat(32);

/** The computer, as docs/sync-contract.md describes it. */
let hub: { host: string; has: Map<string, string>; dropAfter: number; calls: number; rows: SyncResponse['rows'] };
const answer = (status: number, body: unknown) => ({ status, body: JSON.stringify(body) });
function reach(url: string) {
  const u = new URL(url);
  if (u.hostname !== hub.host || hub.calls++ >= hub.dropAfter) throw new Error('timeout');
  return { path: u.pathname, offset: Number(u.searchParams.get('offset')), sha: u.pathname.split('/').at(-1)! };
}
Object.assign(phone.native, {
  activeRecordingId: () => null,
  sha256File: async (p: string) => sha(phone.files.get(p)!),
  findHub: async (name: string) => (name === `Similia-${cert.slice(0, 16)}` ? { host: hub.host, port: 47821 } : null),
  pinnedRequest: async (url: string) => {
    const { path } = reach(url);
    if (path === '/health') return answer(200, {});
    if (path === '/pair') return answer(200, { peerToken: 'token', role: 'admin_doctor', clinicId: 'c', clinicName: 'Sample', audioKey: null, epoch: 'e' });
    return answer(200, { epoch: 'e', cursor: 1, serverTime: Date.now(), rejected: [], rows: hub.rows, audioWanted: [sha(mine)].filter((s) => hub.has.get(s) !== mine) });
  },
  putPiece: async (url: string, _c: string, _h: unknown, path: string, offset: number, length: number) => {
    const r = reach(url);
    const have = hub.has.get(r.sha) ?? '';
    // Pieces of four letters stand for the 2 MiB ones.
    if (offset === have.length) hub.has.set(r.sha, have + phone.files.get(path)!.slice(offset, offset + Math.min(length, 4)));
    const now = hub.has.get(r.sha)!;
    if (now.length === mine.length && sha(now) !== r.sha) {
      hub.has.set(r.sha, '');
      return answer(422, { code: 'failed', message: 'hash' });
    }
    return answer(200, { received: now.length, complete: now.length === mine.length });
  },
  getPiece: async (url: string, _c: string, _h: unknown, path: string, offset: number) => {
    const r = reach(url);
    const full = hub.has.get(r.sha);
    if (full === undefined) return { ...answer(404, { code: 'failed' }), received: 0, total: 0 };
    const piece = full.slice(offset, offset + 4);
    phone.files.set(path, (phone.files.get(path) ?? '').slice(0, offset) + piece);
    return { status: 200, body: '', received: piece.length, total: full.length };
  },
});

beforeEach(() => {
  phone.files.clear();
  hub = { host: '10.0.0.2', has: new Map([[sha(theirs), theirs]]), dropAfter: Infinity, calls: 0, rows: {} };
});

async function pairedPhone() {
  const db = openMemoryDb();
  await migrate(runner(db));
  db.raw.exec(`INSERT INTO staff_members (id, name, role, pin_hash, hlc, updated_by) VALUES ('s', 'S', 'admin_doctor', 'h', '1', 's');
    INSERT INTO patients (id, clinic_uid, full_name, hlc, updated_by) VALUES ('p', 'u', 'Meera Sample', '1', 's');
    INSERT INTO visits (id, patient_id, doctor_id, visit_date, hlc, updated_by) VALUES ('v', 'p', 's', '2027', '1', 's');
    INSERT INTO recording_consents (id, patient_id, granted_by_name, consent_method, granted_at, staff_id, hlc, updated_by) VALUES ('c', 'p', 'M', 'verbal_logged', '2027', 's', '1', 's')`);
  for (const [id, text] of [['r1', mine], ['r2', theirs]] as const) {
    db.raw.prepare("INSERT INTO voice_recordings (id, visit_id, patient_id, consent_id, audio_sha256, audio_size_bytes, hlc, updated_by) VALUES (?, 'v', 'p', 'c', ?, ?, '1', 's')").run(id, sha(text), text.length);
  }
  phone.files.set(audioFile(sha(mine)), mine);
  const d = db as never;
  const qr = JSON.stringify({ v: 2, host: hub.host, port: 47821, certSha256: cert, pairToken: 'x'.repeat(32), clinicId: 'c', clinicName: 'Sample', expiresAt: Date.now() + 60_000 });
  await pairWithDesktopQr(d, qr, 'ab12cd34', 'Test phone');
  return { db, d };
}

it('copies recordings both ways and says when it last synced', async () => {
  const { d } = await pairedPhone();
  assert.equal(await lastSync(d), null);
  assert.equal((await runSync(d)).audioLeft, 0);
  assert.equal(hub.has.get(sha(mine)), mine);
  assert.equal(phone.files.get(audioFile(sha(theirs))), theirs);
  assert.ok(await lastSync(d));
});

it('carries on from where a lost connection stopped it, both ways', async () => {
  const { d } = await pairedPhone();
  // Every sync gets a few requests further.
  for (let tries = 0; tries < 20 && phone.files.get(audioFile(sha(theirs))) !== theirs; tries++) {
    hub.calls = 0;
    hub.dropAfter = 4;
    const out = await runSync(d);
    if (phone.files.get(audioFile(sha(theirs))) !== theirs) assert.equal(out.audioLeft, -1, 'the records still count as synced');
  }
  assert.deepEqual([hub.has.get(sha(mine)), phone.files.get(audioFile(sha(theirs)))], [mine, theirs]);
});

it('starts a recording again when the computer’s part of it is wrong, and never keeps a damaged one', async () => {
  const { d } = await pairedPhone();
  hub.has.set(sha(mine), 'rubb');
  hub.has.set(sha(theirs), 'rubbish of any length');
  const out = await runSync(d);
  assert.equal(hub.has.get(sha(mine)), mine);
  assert.equal(out.audioLeft, 1);
  assert.deepEqual([...phone.files.keys()], [audioFile(sha(mine))]);
});

it('finds the computer again after the router gave it a new address', async () => {
  const { d } = await pairedPhone();
  hub.host = '10.0.0.77';
  await runSync(d);
  assert.equal((await getPairedHub())!.host, '10.0.0.77');
  hub.host = '10.0.0.5';
  assert.equal(await tryAddress('10.0.0.6'), false);
  assert.equal(await tryAddress(' 10.0.0.5 '), true);
  assert.equal((await getPairedHub())!.host, '10.0.0.5');
  phone.native.findHub = async () => null;
  hub.dropAfter = 0;
  await assert.rejects(runSync(d), (e: { code: string }) => e.code === 'unreachable');
});

it('deletes the sound of a consent withdrawn on another device', async () => {
  const { db, d } = await pairedPhone();
  hub.rows = { recording_consents: [{ id: 'c', patient_id: 'p', granted_by_name: 'M', consent_method: 'verbal_logged', signature_svg: '', granted_at: '2027', revoked_at: '2027-01-02', staff_id: 's', guardian_relation: '', deleted_at: null, hlc: '2', updated_by: 's' }] };
  db.raw.exec('UPDATE sync_rows SET sent_seq = seq'); // nothing of ours is waiting
  await runSync(d);
  assert.equal(phone.files.has(audioFile(sha(mine))), false);
  assert.equal((await repo.listAudio(d)).length, 0);
});
