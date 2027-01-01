import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  SYNC_ERROR_CODES,
  acceptPairing,
  applyPull,
  buildPairRequest,
  buildPush,
  parsePairingQr,
  readReply,
  syncOnce,
  type HubReply,
  type PairResponse,
  type SyncRequest,
  type SyncResponse,
} from '../src/index.ts';
import { openDb } from './node-db.ts';

// The computer's tests use the same files.
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const example = fixture('sync.json') as {
  first: { request: SyncRequest; response: SyncResponse };
  second: { request: SyncRequest; response: SyncResponse };
  phoneEdit: string[];
};
const pairing = fixture('pairing.json') as Record<'newPhone' | 'newComputer', { request: unknown; response: PairResponse }> & { qr: unknown };

const ok = (body: unknown): HubReply => ({ status: 200, body: JSON.stringify(body) });

/** A phone that has just paired and done the first example sync. */
async function phone() {
  const p = openDb();
  await p.migrate();
  await p.inTransaction(() => acceptPairing(p.db, pairing.newPhone.response));
  await syncOnce(p.db, p.inTransaction, async (request) => {
    assert.deepEqual(request, example.first.request);
    return ok(example.first.response);
  });
  const value = (sql: string) => Object.values(p.raw.prepare(sql).get()!)[0];
  return { ...p, value };
}

describe('the example messages', () => {
  it('are what this code sends and understands', async () => {
    const p = await phone();
    assert.equal(p.value('SELECT progress_notes FROM visits'), 'slept badly');
    p.raw.exec(example.phoneEdit.join('\n'));
    const result = await syncOnce(p.db, p.inTransaction, async (request) => {
      assert.deepEqual(request, example.second.request);
      return ok(example.second.response);
    });
    assert.deepEqual([result.sent, result.rejected], [3, []]);
    // Its own later edit shows, the computer's is kept beside it, and the computer's other field arrived.
    assert.equal(p.value('SELECT progress_notes FROM visits'), 'slept badly, woke at 3');
    assert.equal(p.value('SELECT diagnosis FROM visits'), 'to be decided');
    assert.equal(p.value('SELECT losing_value FROM edit_conflicts'), 'slept badly, was thirsty');
    assert.deepEqual((await buildPush(p.db)).sent, []);
  });

  it('cover both kinds of pairing', async () => {
    parsePairingQr(JSON.stringify(pairing.qr), 0);
    const input = { pairToken: '0123456789abcdef0123456789abcdef', deviceId: 'phone001', deviceName: "Doctor's phone", audioKey: 'ab'.repeat(32) };
    const p = openDb();
    await p.migrate();
    assert.deepEqual(await buildPairRequest(p.db, input), pairing.newPhone.request);
    p.raw.exec("INSERT INTO clinic_config (id, clinic_name, hlc, updated_by) VALUES ('clinic1', 'Sample Clinic', '1', 'doc1')");
    // Without recordings its key opens nothing, so it takes the clinic's.
    assert.equal((await buildPairRequest(p.db, input)).clinic!.audioKey, null);
    p.raw.exec("PRAGMA foreign_keys = OFF; INSERT INTO voice_recordings (id, visit_id, patient_id, consent_id, audio_sha256, hlc, updated_by) VALUES ('r', 'v', 'p', 'c', 'aa', '1', 'd')");
    assert.deepEqual(await buildPairRequest(p.db, input), pairing.newComputer.request);
  });

  it('turn every error into a code', () => {
    for (const [code, status] of Object.entries(fixture('errors.json').status as Record<string, number>)) {
      assert.ok((SYNC_ERROR_CODES as readonly string[]).includes(code), code);
      assert.throws(() => readReply({ status, body: JSON.stringify({ code, message: 'm' }) }), { code, message: 'm' });
    }
    assert.throws(() => readReply({ status: 502, body: '<html>' }), { code: 'failed' });
    assert.throws(() => readReply({ status: 400, body: '{"code":"unheard of"}' }), { code: 'failed' });
  });
});

describe('a sync that goes wrong', () => {
  it('keeps an edit made while it was running, and sends it next time', async () => {
    const p = await phone();
    p.raw.exec(example.phoneEdit.join('\n'));
    await syncOnce(p.db, p.inTransaction, async () => {
      p.raw.exec("UPDATE visits SET progress_notes = 'typed meanwhile' WHERE id = 'v1'");
      return ok(example.second.response);
    });
    assert.equal(p.value('SELECT progress_notes FROM visits'), 'typed meanwhile');
    const { request } = await buildPush(p.db);
    // `was` is what the hub was told, so it can see that only this phone moved on.
    assert.deepEqual(request.changes.visits![0]!.set, { progress_notes: 'typed meanwhile' });
    assert.deepEqual(request.changes.visits![0]!.was, { progress_notes: 'slept badly, woke at 3' });
  });

  it('changes nothing here when the answer is lost or cannot be stored', async () => {
    const p = await phone();
    p.raw.exec(example.phoneEdit.join('\n'));
    const before = await buildPush(p.db);
    await assert.rejects(syncOnce(p.db, p.inTransaction, async () => { throw new Error('no network'); }), /no network/);
    const broken = structuredClone(example.second.response);
    broken.rows.appointments![0]!.patient_id = 'nobody';
    await assert.rejects(syncOnce(p.db, p.inTransaction, async () => ok(broken)), /FOREIGN KEY/);
    assert.deepEqual(await buildPush(p.db), before);
  });

  it('keeps refused rows unsent, and sends one whole when asked to', async () => {
    const p = await phone();
    p.raw.exec(example.phoneEdit.join('\n'));
    const { sent } = await buildPush(p.db);
    await p.inTransaction(() =>
      applyPull(p.db, { ...example.first.response, rows: {}, rejected: [
        { table: 'patients', id: 'p1', reason: 'send_whole_row', detail: '' },
        { table: 'visits', id: 'v1', reason: 'invalid', detail: '' },
      ] }, sent));
    const { changes } = (await buildPush(p.db)).request;
    assert.deepEqual(Object.keys(changes), ['patients', 'visits']);
    assert.equal(changes.patients![0]!.was, null);
    assert.equal(changes.patients![0]!.set.full_name, 'Meera Sample');
    assert.deepEqual(changes.visits![0]!.was, { progress_notes: 'slept badly' });
  });

  it('undoes a forbidden change, so later ones from the computer still arrive', async () => {
    const p = await phone();
    p.raw.exec("UPDATE staff_members SET name = 'Not allowed' WHERE id = 'doc1'");
    const staff = { ...example.first.response.rows.staff_members![0]!, active: 0 };
    const answer = { ...example.first.response, rows: { staff_members: [staff] }, rejected: [{ table: 'staff_members', id: 'doc1', reason: 'forbidden', detail: '' }] };
    await syncOnce(p.db, p.inTransaction, async () => ok(answer));
    assert.deepEqual({ ...p.raw.prepare('SELECT name, active FROM staff_members').get() }, { name: 'Dr Sample', active: 0 });
    assert.deepEqual((await buildPush(p.db)).sent, []);
    // A forbidden new row has nothing to go back to, so it is kept and reported again.
    p.raw.exec("INSERT INTO staff_members (id, name, role, pin_hash, hlc, updated_by) VALUES ('new', 'New', 'doctor', '', '1', 'doc1')");
    await syncOnce(p.db, p.inTransaction, async () => ok({ ...answer, rows: {}, rejected: [{ ...answer.rejected[0], id: 'new' }] }));
    assert.deepEqual((await buildPush(p.db)).sent.map((s) => s.id), ['new']);
  });

  it('takes patient numbers that were swapped or are in use here', async () => {
    const p = await phone();
    const one = example.first.response.rows.patients![0]!;
    const number = one.clinic_uid;
    const two = { ...one, id: 'p2', clinic_uid: number };
    // In this order p2 needs the number p1 still has.
    await syncOnce(p.db, p.inTransaction, async () => ok({ ...example.first.response, rows: { patients: [two, { ...one, clinic_uid: `${number}-2` }] } }));
    const numbers = () => p.raw.prepare('SELECT clinic_uid AS n FROM patients ORDER BY id').all().map((r) => r.n);
    assert.deepEqual(numbers(), [`${number}-2`, number]);
    assert.deepEqual((await buildPush(p.db)).sent, []);
    // An unsent patient here gives way to the computer's.
    p.raw.exec("INSERT INTO patients (id, clinic_uid, full_name, hlc, updated_by) VALUES ('p3', 'SIM-X-1', 'Local', '1', 'doc1')");
    await p.inTransaction(() => applyPull(p.db, { ...example.first.response, rows: { patients: [{ ...one, id: 'p4', clinic_uid: 'SIM-X-1' }] } }, []));
    assert.deepEqual(numbers().slice(2), ['SIM-X-1-p3', 'SIM-X-1']);
  });

  it('starts over once when the computer was restored, and not for ever', async () => {
    const p = await phone();
    const seen: SyncRequest[] = [];
    const restored = { status: 409, body: JSON.stringify({ code: 'new_epoch', message: 'ffff' }) };
    await syncOnce(p.db, p.inTransaction, async (r) => {
      seen.push(r);
      return seen.length === 1 ? restored : ok({ ...example.first.response, epoch: 'ffff' });
    });
    assert.deepEqual([seen[1]!.epoch, seen[1]!.cursor, Object.keys(seen[1]!.changes)], ['ffff', 0, ['clinic_config', 'staff_members', 'patients', 'visits']]);
    assert.ok(seen[1]!.changes.patients!.every((r) => r.was === null));
    await assert.rejects(syncOnce(p.db, p.inTransaction, async () => restored), { code: 'new_epoch' });
  });

  it('will not turn a phone with case notes into a front-desk phone', async () => {
    const p = await phone();
    await assert.rejects(p.inTransaction(() => acceptPairing(p.db, { ...pairing.newPhone.response, role: 'receptionist', audioKey: null })), { code: 'wipe_first' });
  });
});
