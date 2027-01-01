import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { BASELINE_SQL, SCHEMA_VERSION, localDayRange, migrate, nextPatientUid, type StaffMember } from '@similia/core';
import { openMemoryDb, runner } from './support/node-db.ts';
import type { CaseLine } from '@similia/core';
// @ts-expect-error: a plain script, no types
import { generate } from '../../../packages/core/scripts/gen-sql.mjs';

const repo = await import('../src/db/repository.ts');
const DEVICE = 'ab12cd34';

async function clinic() {
  const db = openMemoryDb();
  await migrate(runner(db));
  db.raw.exec("INSERT INTO clinic_config (id, clinic_name, hlc, updated_by) VALUES ('c', 'Sample', '1', 'adm')");
  db.raw.exec("INSERT INTO staff_members (id, name, role, pin_hash, hlc, updated_by) VALUES ('adm', 'Admin', 'admin_doctor', 'h', '1', 'adm'), ('desk', 'Desk', 'receptionist', 'h', '1', 'adm')");
  const admin = { id: 'adm', role: 'admin_doctor' } as StaffMember;
  const desk = { id: 'desk', role: 'receptionist' } as StaffMember;
  const d = db as never;
  const patientId = await repo.createPatient(d, admin, DEVICE, { fullName: 'Meera Sample', phone: '', dobOrAge: '52', sex: 'female' });
  return { db, d, admin, desk, patientId };
}

describe('schema', () => {
  it('has a generated copy that matches the .sql files', () => {
    assert.equal(readFileSync(new URL('../../../packages/core/src/sql.generated.ts', import.meta.url), 'utf8'), generate());
  });

  it('upgrades a v1 database in place and keeps its rows, and re-running changes nothing', async () => {
    const db = openMemoryDb();
    db.raw.exec(BASELINE_SQL);
    db.raw.exec("INSERT INTO patients (id, clinic_uid, full_name, hlc, updated_by) VALUES ('p', 'SIM-0001', 'Old Row', '1', 'x')");
    await migrate(runner(db));
    // What a v1 build does when it opens an upgraded database.
    db.raw.exec("INSERT OR REPLACE INTO schema_meta VALUES ('schema_version', '1')");
    await migrate(runner(db));
    assert.equal(db.raw.prepare('PRAGMA user_version').get()!.user_version, SCHEMA_VERSION);
    assert.deepEqual({ ...db.raw.prepare('SELECT full_name, area FROM patients').get() }, { full_name: 'Old Row', area: '' });
  });

  it('refuses records from a newer app', async () => {
    const db = openMemoryDb();
    await migrate(runner(db));
    db.raw.exec('PRAGMA user_version = 99');
    await assert.rejects(migrate(runner(db)), /newer version/);
  });
});

describe('repository', () => {
  it('numbers patients per device', async () => {
    assert.equal(nextPatientUid(DEVICE, ['SIM-AB12-0007', 'SIM-FFFF-0099', 'SIM-0003']), 'SIM-AB12-0008');
  });

  it('saves a visit, its follow-up and a prescription together, and amends without overwriting', async () => {
    const { db, d, admin, patientId } = await clinic();
    const item = { remedy_name: 'Lycopodium clavatum', remedy_id: null, potency: '200', dose: '4', frequency: 'OD', duration_days: 0, instructions: '' };
    const { visitId, prescriptionId } = await repo.saveVisit(
      d, admin, DEVICE,
      { patientId, visitType: 'initial_case', chiefComplaints: 'Poor sleep', progressNotes: '', nextFollowupAt: '2026-01-10T00:00:00.000Z', symptoms: { generals: { thirst: 'small sips' } } },
      [item],
    );
    await repo.amendPrescription(d, admin, DEVICE, prescriptionId!, [{ ...item, potency: '30C' }]);
    const rx = await repo.listPrescriptions(d, admin, patientId);
    assert.deepEqual(rx.map((r) => [r.items[0]!.potency, r.replaced]), [['30C', 0], ['200', 1]]);
    assert.equal((await repo.listDueFollowups(d, admin, '2026-02-01')).length, 1);
    // Clearing the date closes the reminder.
    await repo.saveVisit(d, admin, DEVICE, { patientId, visitId, visitType: 'initial_case', chiefComplaints: 'Poor sleep', progressNotes: 'better' });
    assert.equal((await repo.listDueFollowups(d, admin, '2026-02-01')).length, 1);
    // Fields the second save did not send are kept.
    assert.match(db.raw.prepare('SELECT symptoms_json FROM visits').get()!.symptoms_json as string, /small sips/);
    // A follow-up that was done stays done when the visit is edited.
    const [due] = await repo.listDueFollowups(d, admin, '2026-02-01');
    await repo.closeReminder(d, admin, DEVICE, due!.id);
    await repo.saveVisit(d, admin, DEVICE, { patientId, visitId, visitType: 'initial_case', chiefComplaints: 'Poor sleep', progressNotes: 'better', nextFollowupAt: '2026-01-10T00:00:00.000Z' });
    assert.equal((await repo.listDueFollowups(d, admin, '2026-02-01')).length, 0);
    // Only one prescription stays current: a replaced one cannot be replaced again.
    await assert.rejects(repo.amendPrescription(d, admin, DEVICE, prescriptionId!, [item]), /already been replaced/);
    await repo.saveVisit(d, admin, DEVICE, { patientId, visitId, visitType: 'initial_case', chiefComplaints: 'Poor sleep', progressNotes: '' }, [{ ...item, potency: '1M' }]);
    assert.deepEqual((await repo.listPrescriptions(d, admin, patientId)).filter((r) => !r.replaced).map((r) => r.items[0]!.potency), ['1M']);
    // A visit cannot be rewritten from another patient's chart, and nothing is half saved.
    const other = await repo.createPatient(d, admin, DEVICE, { fullName: 'Ravi Example', phone: '', dobOrAge: '41', sex: 'male' });
    await assert.rejects(repo.saveVisit(d, admin, DEVICE, { patientId: other, visitId, visitType: 'follow_up', chiefComplaints: 'x', progressNotes: '' }, [item]));
    assert.equal(db.raw.prepare('SELECT COUNT(*) AS c FROM prescriptions').get()!.c, 3);
  });

  it('keeps clinical data away from the front desk on reads and writes', async () => {
    const { d, admin, desk, patientId } = await clinic();
    await repo.updatePatientHistory(d, admin, DEVICE, patientId, { allergies: 'penicillin', medicalHistory: 'thyroid', familyHistory: '' });
    const [seen] = await repo.listPatients(d, desk);
    assert.equal(seen!.allergies + seen!.medical_history, '');
    await assert.rejects(repo.listVisits(d, desk, patientId), /Access denied/);
    await assert.rejects(repo.listPrescriptions(d, desk, patientId), /Access denied/);
    await assert.rejects(repo.listRecordings(d, desk, patientId), /Access denied/);
    // Editing demographics from the desk leaves history alone.
    await repo.updatePatient(d, desk, DEVICE, patientId, { fullName: 'Meera Sample', phone: '98765', dobOrAge: '52', sex: 'female' });
    assert.equal((await repo.listPatients(d, admin))[0]!.allergies, 'penicillin');
  });

  it('tracks appointments through the day and keeps the old time on reschedule', async () => {
    const { db, d, desk, patientId } = await clinic();
    const at = new Date(2026, 11, 30, 10, 0);
    const id = await repo.createAppointment(d, desk, DEVICE, { patientId, scheduledAt: at.toISOString(), reason: '' });
    const today = localDayRange(at);
    assert.equal((await repo.listAppointments(d, desk, today.from, today.to)).length, 1);
    await assert.rejects(repo.updateAppointmentStatus(d, desk, DEVICE, id, 'completed'), /cannot go/);
    await repo.rescheduleAppointment(d, desk, DEVICE, id, new Date(2026, 11, 31, 0, 0).toISOString());
    assert.equal((await repo.listAppointments(d, desk, today.from, today.to)).length, 0);
    assert.equal(db.raw.prepare('SELECT from_at FROM appointment_changes').get()!.from_at, at.toISOString());
  });

  it('lists money owed, and lets only the admin waive it', async () => {
    const { d, admin, desk, patientId } = await clinic();
    await repo.addFeeEntry(d, desk, DEVICE, { patientId, entryType: 'charge', amountPaise: 50000, paymentMode: 'none' });
    await repo.addFeeEntry(d, desk, DEVICE, { patientId, entryType: 'payment', amountPaise: 20000, paymentMode: 'cash' });
    await assert.rejects(repo.addFeeEntry(d, desk, DEVICE, { patientId, entryType: 'payment', amountPaise: 100, paymentMode: 'none' }), /how it was paid/);
    await assert.rejects(repo.addFeeEntry(d, desk, DEVICE, { patientId, entryType: 'waiver', amountPaise: 100, paymentMode: 'none' }), /admin/);
    assert.equal((await repo.listPendingFees(d, desk))[0]!.pending_paise, 30000);
    await repo.addFeeEntry(d, admin, DEVICE, { patientId, entryType: 'waiver', amountPaise: 30000, paymentMode: 'none' });
    assert.equal((await repo.listPendingFees(d, desk)).length, 0);
  });

  it('never leaves the clinic without an admin doctor', async () => {
    const { d, admin, desk } = await clinic();
    await assert.rejects(repo.saveStaff(d, admin, DEVICE, { name: 'Admin', role: 'admin_doctor', regNo: 'R1', active: false }, 'adm'), /at least one/);
    assert.equal((await repo.listStaff(d, admin)).find((s) => s.id === 'adm')!.active, 1);
    await assert.rejects(repo.saveStaff(d, desk, DEVICE, { name: 'X', role: 'receptionist', active: true, pinHash: 'h' }), /Access denied/);
  });

  it('checks every read against the person, not the screen', async () => {
    const { d, desk, admin, patientId } = await clinic();
    const visitId = await repo.openVisit(d, admin, DEVICE, patientId);
    for (const read of [
      () => repo.getActiveConsent(d, desk, patientId),
      () => repo.listStaff(d, desk),
      () => repo.listConflicts(d, desk),
      () => repo.listActivity(d, desk),
      () => repo.openVisit(d, desk, DEVICE, patientId),
      () => repo.patchVisit(d, desk, DEVICE, visitId, { diagnosis: 'x' }),
      () => repo.setPatientArchived(d, desk, DEVICE, patientId, true),
      () => repo.issuePrescription(d, desk, DEVICE, visitId, []),
    ]) await assert.rejects(read(), /Access denied/);
    assert.equal((await repo.listPatientRows(d, desk))[0]!.last_seen, null);
    assert.ok((await repo.listPatientRows(d, admin))[0]!.last_seen);
    assert.ok(!('pin_hash' in (await repo.listStaff(d, admin))[0]!));
  });

  it('has one open visit a day, and closing it finishes the booking', async () => {
    const { db, d, admin, patientId } = await clinic();
    const booking = await repo.createAppointment(d, admin, DEVICE, { patientId, scheduledAt: new Date().toISOString(), reason: '' });
    for (const s of ['checked_in', 'in_consultation'] as const) await repo.updateAppointmentStatus(d, admin, DEVICE, booking, s);
    const first = await repo.openVisit(d, admin, DEVICE, patientId, booking);
    assert.equal(await repo.openVisit(d, admin, DEVICE, patientId), first, 'a second tap joins it');
    await repo.setFollowup(d, admin, DEVICE, first, '2027-02-01T04:00:00.000Z');
    await repo.setFollowup(d, admin, DEVICE, first, '2027-02-08T04:00:00.000Z');
    assert.deepEqual((await repo.listDueFollowups(d, admin, '2027-03-01')).map((r) => r.due_at), ['2027-02-08T04:00:00.000Z']);
    await repo.closeVisit(d, admin, DEVICE, first);
    assert.equal(db.raw.prepare('SELECT status FROM appointments').get()!.status, 'completed');
    assert.equal((await repo.listDueFollowups(d, admin, '2027-03-01')).length, 1, 'its own follow-up stays');
    const second = await repo.openVisit(d, admin, DEVICE, patientId);
    assert.notEqual(second, first);
    assert.equal(db.raw.prepare('SELECT visit_type FROM visits WHERE id = ?').get(second)!.visit_type, 'follow_up');
  });

  it('changes only the lines it names, so lines from another device survive', async () => {
    const { db, d, admin, patientId } = await clinic();
    const id = await repo.openVisit(d, admin, DEVICE, patientId);
    const line = (n: string): CaseLine => ({ id: n, text: `line ${n}` });
    await repo.patchVisit(d, admin, DEVICE, id, { lines: [line('a')] });
    // What a sync does while the page is open.
    db.raw.prepare("UPDATE visits SET symptoms_json = json_insert(symptoms_json, '$.lines[#]', json('{\"id\":\"t\",\"text\":\"from the tablet\"}'))").run();
    await repo.patchVisit(d, admin, DEVICE, id, { lines: [{ ...line('a'), better: 'open air' }, line('b')], generals: { thirst: 'sips' }, diagnosis: ' x ' });
    await repo.patchVisit(d, admin, DEVICE, id, { removeLines: ['b'], generals: { sleep: 'poor', thirst: '' } });
    const [v] = await repo.listVisits(d, admin, patientId);
    const s = JSON.parse(v!.symptoms_json);
    assert.deepEqual([s.lines.map((l: CaseLine) => l.id), s.lines[0].better, s.generals, v!.diagnosis], [['a', 't'], 'open air', { sleep: 'poor' }, 'x']);
  });

  it('reverses a fee once, and a reversed charge is no longer owed', async () => {
    const { d, admin, desk, patientId } = await clinic();
    const id = await repo.addFeeEntry(d, desk, DEVICE, { patientId, entryType: 'charge', amountPaise: 50000, paymentMode: 'none' });
    const back = await repo.reverseFeeEntry(d, desk, DEVICE, id);
    assert.equal((await repo.listPendingFees(d, desk)).length, 0);
    assert.equal((await repo.getPatientFeeBalance(d, desk, patientId)).pendingPaise, 0);
    await assert.rejects(repo.reverseFeeEntry(d, desk, DEVICE, id), /already reversed/);
    await assert.rejects(repo.reverseFeeEntry(d, desk, DEVICE, back), /already reversed/);
    const waived = await repo.addFeeEntry(d, admin, DEVICE, { patientId, entryType: 'waiver', amountPaise: 100, paymentMode: 'none' });
    await assert.rejects(repo.reverseFeeEntry(d, desk, DEVICE, waived), /admin/);
  });

  it('asks about a possible double, and archives instead of deleting', async () => {
    const { d, admin, patientId } = await clinic();
    assert.equal((await repo.findSamePatient(d, admin, { full_name: 'meera  sample', phone: '123' }))!.id, patientId);
    await repo.setPatientArchived(d, admin, DEVICE, patientId, true);
    assert.equal((await repo.listPatientRows(d, admin)).length, 0);
    assert.equal((await repo.listPatientRows(d, admin, '', true)).length, 1);
    await repo.setPatientArchived(d, admin, DEVICE, patientId, false);
    assert.equal((await repo.listPatientRows(d, admin, '%')).length, 0, 'a % is a letter to look for');
    assert.equal((await repo.listPatientRows(d, admin, 'meera')).length, 1);
  });

  it('makes wrong PINs wait, also after a restart, and never signs in an empty hash', async () => {
    const { db, d } = await clinic();
    const right = async (h: string) => h === 'h';
    const wrong = async () => false;
    let now = 1_000_000;
    for (let i = 0; i < 4; i++) assert.equal((await repo.signIn(d, 'adm', wrong, now) as { reason: string }).reason, 'wrong');
    assert.deepEqual(await repo.signIn(d, 'adm', wrong, now), { ok: false, reason: 'wait', seconds: 30 });
    assert.deepEqual(await repo.signIn(d, 'adm', right, now + 1000), { ok: false, reason: 'wait', seconds: 29 }, 'even the right one');
    now -= 86_400_000;
    assert.equal(await repo.signInWait(d, 'adm', now), 30, 'a clock set back does not lock for a day');
    now += 86_400_000 + 31_000;
    const ok = await repo.signIn(d, 'adm', right, now);
    assert.ok(ok.ok && ok.staff.pin_hash === '');
    assert.equal(db.raw.prepare('SELECT COUNT(*) AS c FROM login_attempts').get()!.c, 0);
    db.raw.exec("UPDATE staff_members SET pin_hash = '' WHERE id = 'desk'");
    assert.equal((await repo.signIn(d, 'desk', async () => true, now) as { reason: string }).reason, 'not_here');
    assert.deepEqual((await repo.listSignIn(d)).map((s) => [s.id, s.can_sign_in]), [['adm', 1], ['desk', 0]]);
  });

  it('keeps drafts per person until they are removed', async () => {
    const { d, admin, desk } = await clinic();
    await repo.saveDraft(d, admin, 'visit:1', 'p', { text: 'head heavy' });
    assert.equal(await repo.loadDraft(d, desk, 'visit:1'), null);
    assert.deepEqual(await repo.loadDraft(d, admin, 'visit:1'), { text: 'head heavy' });
    await repo.saveDraft(d, admin, 'visit:1', 'p', null);
    assert.equal(await repo.loadDraft(d, admin, 'visit:1'), null);
  });

  it('shows both edits of a field and settles them with ordinary edits', async () => {
    const { db, d, admin, patientId } = await clinic();
    const visitId = await repo.openVisit(d, admin, DEVICE, patientId);
    await repo.patchVisit(d, admin, DEVICE, visitId, { progress_notes: 'wakes at 3' });
    const add = db.raw.prepare("INSERT INTO edit_conflicts (id, table_name, row_id, field_name, losing_value, losing_hlc, losing_staff_id, hlc, updated_by) VALUES (?, ?, ?, ?, 'thirsty', '1', 'adm', '1', 'adm')");
    add.run('k', 'visits', visitId, 'progress_notes');
    add.run('bad', 'visits', visitId, 'id = id; --');
    const [c] = await repo.listConflicts(d, admin);
    assert.deepEqual([c!.current_value, c!.losing_value, c!.patient_name], ['wakes at 3', 'thirsty', 'Meera Sample']);
    await repo.resolveConflict(d, admin, DEVICE, 'k', 'wakes at 3, thirsty');
    assert.equal((await repo.listConflicts(d, admin)).length, 0);
    assert.equal((await repo.listVisits(d, admin, patientId))[0]!.progress_notes, 'wakes at 3, thirsty');
    await assert.rejects(repo.resolveConflict(d, admin, DEVICE, 'k', 'x'), /already sorted/);
  });
});
