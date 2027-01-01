import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { acceptPairing, buildPush, migrate, syncOnce, type InTransaction, type StaffMember, type SyncDb } from '@similia/core';
import { openMemoryDb, runner } from './support/node-db.ts';

const repo = await import('../src/db/repository.ts');
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../../packages/core/fixtures/${name}`, import.meta.url), 'utf8'));

it('sends what the app itself wrote, each row once, with parents', async () => {
  const mem = openMemoryDb();
  await migrate(runner(mem));
  const db = mem as unknown as SyncDb;
  const inTransaction: InTransaction = async (work) => {
    let out!: Awaited<ReturnType<typeof work>>;
    await mem.withTransactionAsync(async () => {
      out = (await work()) as typeof out;
    });
    return out;
  };
  const first = fixture('sync.json').first.response;
  await inTransaction(() => acceptPairing(db, fixture('pairing.json').newPhone.response));
  await syncOnce(db, inTransaction, async () => ({ status: 200, body: JSON.stringify(first) }));

  const doctor = { id: 'doc1', role: 'admin_doctor' } as StaffMember;
  const patientId = await repo.createPatient(mem as never, doctor, 'ab12cd34', { fullName: 'Ravi Example', phone: '', dobOrAge: '41', sex: 'male' });
  await repo.createAppointment(mem as never, doctor, 'ab12cd34', { patientId, scheduledAt: '2027-01-01T05:00:00.000Z', reason: '' });
  const { changes } = (await buildPush(db)).request;
  assert.deepEqual([changes.patients!.map((r) => r.id), changes.appointments![0]!.set.patient_id], [[patientId], patientId]);
  assert.equal(changes.staff_members, undefined, 'what came from the computer is not sent back');
});
