import * as Crypto from 'expo-crypto';
import type * as SQLite from 'expo-sqlite';
import {
  SYNCED_TABLES,
  canAccess,
  canMoveAppointment,
  cleanCustomFields,
  computeFeeBalance,
  looksLikeSamePatient,
  nextPatientUid,
  pinDelaySeconds,
  tickHlc,
  type Appointment,
  type EditConflict,
  type Locale,
  type AppointmentStatus,
  type FeeEntryType,
  type FeeLedgerEntry,
  type Patient,
  type PaymentMode,
  type PrescriptionItem,
  type RecordingConsent,
  type StaffMember,
  type StaffRole,
  type ClinicConfig,
  type Prescription,
  type Reminder,
  type Sex,
  type SpeechLanguageHint,
  type Visit,
  type VisitSymptoms,
  type VisitType,
  type VoiceRecording,
} from '@similia/core';
import { withWriteLock } from './client';
import { applySymptomPatch, readSymptoms, type SymptomPatch } from '../case/lines';

let lastHlc: string | null = null;
function nextHlc(deviceId: string): string {
  lastHlc = tickHlc(lastHlc, deviceId);
  return lastHlc;
}

export function uuid(): string {
  return Crypto.randomUUID();
}

export function requireRole(role: StaffRole, resource: Parameters<typeof canAccess>[1]): void {
  if (!canAccess(role, resource)) {
    throw new Error(`Access denied for role "${role}" on resource "${resource}"`);
  }
}

export type AppointmentRow = Appointment & { patient_name: string };

/** Appointments from `from` up to, not including, `to` (ISO times). */
export async function listAppointments(db: SQLite.SQLiteDatabase, actor: StaffMember, from: string, to: string): Promise<AppointmentRow[]> {
  requireRole(actor.role, 'appointments');
  return db.getAllAsync(
    `SELECT a.*, p.full_name AS patient_name
     FROM appointments a
     JOIN patients p ON p.id = a.patient_id
     WHERE a.deleted_at IS NULL AND p.deleted_at IS NULL AND a.scheduled_at >= ? AND a.scheduled_at < ?
     ORDER BY a.scheduled_at ASC`,
    [from, to],
  );
}

/** Coming bookings of one patient, and where a moved one came from. */
export async function listPatientAppointments(db: SQLite.SQLiteDatabase, actor: StaffMember, patientId: string, from: string) {
  requireRole(actor.role, 'appointments');
  return db.getAllAsync<Appointment & { moved_from: string | null }>(
    `SELECT a.*, (SELECT c.from_at FROM appointment_changes c WHERE c.appointment_id = a.id ORDER BY c.hlc DESC LIMIT 1) AS moved_from
     FROM appointments a WHERE a.patient_id = ? AND a.deleted_at IS NULL AND a.scheduled_at >= ? AND a.status IN ('scheduled', 'checked_in', 'in_consultation')
     ORDER BY a.scheduled_at`,
    [patientId, from],
  );
}

async function createAppointmentNow(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  input: { patientId: string; scheduledAt: string; reason: string; durationMin?: number },
): Promise<string> {
  requireRole(actor.role, 'appointments');
  const id = uuid();
  await db.runAsync(
    `INSERT INTO appointments (id, patient_id, staff_id, scheduled_at, duration_min, status, reason, hlc, updated_by)
     VALUES (?, ?, ?, ?, ?, 'scheduled', ?, ?, ?)`,
    [id, input.patientId, actor.id, input.scheduledAt, input.durationMin ?? 20, input.reason.trim(), nextHlc(deviceId), actor.id],
  );
  return id;
}

async function updateAppointmentStatusNow(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  appointmentId: string,
  status: AppointmentStatus,
): Promise<void> {
  requireRole(actor.role, 'appointments');
  const row = await db.getFirstAsync<{ status: AppointmentStatus }>('SELECT status FROM appointments WHERE id = ?', [appointmentId]);
  if (!row) throw new Error('That appointment no longer exists.');
  if (!canMoveAppointment(row.status, status)) throw new Error(`An appointment cannot go from ${row.status} to ${status}.`);
  await db.runAsync(
    'UPDATE appointments SET status = ?, hlc = ?, updated_by = ? WHERE id = ?',
    [status, nextHlc(deviceId), actor.id, appointmentId],
  );
}

/** Moves a booking and keeps the old time on record. */
async function rescheduleAppointmentNow(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  appointmentId: string,
  scheduledAt: string,
): Promise<void> {
  requireRole(actor.role, 'appointments');
  await db.withTransactionAsync(async () => {
    const row = await db.getFirstAsync<{ scheduled_at: string; status: AppointmentStatus }>(
      'SELECT scheduled_at, status FROM appointments WHERE id = ?',
      [appointmentId],
    );
    if (!row) throw new Error('That appointment no longer exists.');
    if (row.status === 'completed' || row.status === 'in_consultation') throw new Error('This visit has already started.');
    await db.runAsync(
      'INSERT INTO appointment_changes (id, appointment_id, from_at, to_at, hlc, updated_by) VALUES (?, ?, ?, ?, ?, ?)',
      [uuid(), appointmentId, row.scheduled_at, scheduledAt, nextHlc(deviceId), actor.id],
    );
    await db.runAsync(
      "UPDATE appointments SET scheduled_at = ?, status = 'scheduled', hlc = ?, updated_by = ? WHERE id = ?",
      [scheduledAt, nextHlc(deviceId), actor.id, appointmentId],
    );
  });
}

// The front desk gets these as empty strings: they are never loaded, not merely hidden.
const HIDDEN_FROM_FRONT_DESK = ['allergies', 'medical_history', 'family_history', 'past_treatment'] as const;

export async function listPatients(db: SQLite.SQLiteDatabase, actor: StaffMember, query = ''): Promise<Patient[]> {
  requireRole(actor.role, 'patients_demographics');
  const q = `%${query.trim()}%`;
  const rows = await db.getAllAsync<Patient>(
    `SELECT * FROM patients
     WHERE deleted_at IS NULL AND (full_name LIKE ? OR phone LIKE ? OR clinic_uid LIKE ?)
     ORDER BY full_name ASC
     LIMIT 200`,
    [q, q, q],
  );
  return canAccess(actor.role, 'patients_clinical_history') ? rows : rows.map(withoutClinical);
}

const withoutClinical = (r: Patient): Patient => ({ ...r, ...Object.fromEntries(HIDDEN_FROM_FRONT_DESK.map((k) => [k, ''])) });

export async function getPatient(db: SQLite.SQLiteDatabase, actor: StaffMember, patientId: string): Promise<Patient | null> {
  requireRole(actor.role, 'patients_demographics');
  const row = await db.getFirstAsync<Patient>('SELECT * FROM patients WHERE id = ?', [patientId]);
  return row && !canAccess(actor.role, 'patients_clinical_history') ? withoutClinical(row) : row;
}

export interface PatientListRow {
  id: string;
  full_name: string;
  clinic_uid: string;
  phone: string;
  dob_or_age: string;
  sex: Sex;
  pending_paise: number;
  /** Null for the front desk: when somebody was treated is part of the case. */
  last_seen: string | null;
}

export async function listPatientRows(db: SQLite.SQLiteDatabase, actor: StaffMember, query = '', archived = false): Promise<PatientListRow[]> {
  requireRole(actor.role, 'patients_demographics');
  // The person's own % and _ are searched for as written.
  const q = `%${query.trim().replace(/[\\%_]/g, '\\$&')}%`;
  const lastSeen = canAccess(actor.role, 'visits_clinical') ? '(SELECT MAX(visit_date) FROM visits v WHERE v.patient_id = p.id AND v.deleted_at IS NULL)' : 'NULL';
  return db.getAllAsync(
    `SELECT p.id, p.full_name, p.clinic_uid, p.phone, p.dob_or_age, p.sex, COALESCE(b.pending_paise, 0) AS pending_paise, ${lastSeen} AS last_seen
     FROM patients p LEFT JOIN fee_balances b ON b.patient_id = p.id
     WHERE p.deleted_at IS ${archived ? 'NOT NULL' : 'NULL'}
       AND (p.full_name LIKE ? ESCAPE '\\' OR p.phone LIKE ? ESCAPE '\\' OR p.clinic_uid LIKE ? ESCAPE '\\')
     ORDER BY p.full_name COLLATE NOCASE LIMIT 300`,
    [q, q, q],
  );
}

export async function countPatients(db: SQLite.SQLiteDatabase, actor: StaffMember): Promise<number> {
  requireRole(actor.role, 'patients_demographics');
  return (await db.getFirstAsync<{ c: number }>('SELECT COUNT(*) AS c FROM patients WHERE deleted_at IS NULL'))?.c ?? 0;
}

/** Someone already here who may be the same person. Archived charts count too. */
export async function findSamePatient(db: SQLite.SQLiteDatabase, actor: StaffMember, input: { full_name: string; phone: string }): Promise<Patient | null> {
  requireRole(actor.role, 'patients_demographics');
  const rows = await db.getAllAsync<Patient>('SELECT * FROM patients ORDER BY deleted_at IS NOT NULL, full_name');
  const hit = rows.find((r) => looksLikeSamePatient(r, input));
  return hit ? withoutClinical(hit) : null;
}

/** Hides a chart, or brings it back. Nothing is deleted. */
async function setPatientArchivedNow(db: SQLite.SQLiteDatabase, actor: StaffMember, deviceId: string, patientId: string, archived: boolean): Promise<void> {
  requireRole(actor.role, 'visits_clinical');
  await db.withTransactionAsync(async () => {
    await db.runAsync('UPDATE patients SET deleted_at = ?, hlc = ?, updated_by = ? WHERE id = ?', [archived ? new Date().toISOString() : null, nextHlc(deviceId), actor.id, patientId]);
    await audit(db, actor, deviceId, archived ? 'patient_archived' : 'patient_brought_back', 'patients', patientId);
  });
}

export interface PatientInput {
  fullName: string;
  phone: string;
  dobOrAge: string;
  sex: Sex;
  address?: string;
  area?: string;
  pincode?: string;
  bloodGroup?: string;
  occupation?: string;
  emergencyName?: string;
  emergencyPhone?: string;
  emergencyRelation?: string;
}

function patientColumns(input: PatientInput): [string, string][] {
  if (!input.fullName.trim()) throw new Error('Enter the patient\'s name.');
  if (!input.dobOrAge.trim()) throw new Error('Enter a date of birth or an age.');
  const columns: [string, string | undefined][] = [
    ['full_name', input.fullName],
    ['phone', input.phone],
    ['dob_or_age', input.dobOrAge],
    ['sex', input.sex],
    ['address', input.address],
    ['area', input.area],
    ['pincode', input.pincode],
    ['blood_group', input.bloodGroup],
    ['occupation', input.occupation],
    ['emergency_name', input.emergencyName],
    ['emergency_phone', input.emergencyPhone],
    ['emergency_relation', input.emergencyRelation],
  ];
  // A field the form did not send is left as it is.
  return columns.flatMap(([c, v]) => (v === undefined ? [] : [[c, v.trim()] as [string, string]]));
}

async function createPatientNow(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  input: PatientInput,
): Promise<string> {
  requireRole(actor.role, 'patients_demographics');
  const columns = patientColumns(input);
  const id = uuid();
  const uids = await db.getAllAsync<{ clinic_uid: string }>('SELECT clinic_uid FROM patients');
  const all: [string, string][] = [
    ['id', id],
    ['clinic_uid', nextPatientUid(deviceId, uids.map((r) => r.clinic_uid))],
    ...columns,
    ['hlc', nextHlc(deviceId)],
    ['updated_by', actor.id],
  ];
  await db.runAsync(
    `INSERT INTO patients (${all.map(([c]) => c).join(', ')}) VALUES (${all.map(() => '?').join(', ')})`,
    all.map(([, v]) => v),
  );
  return id;
}

async function updatePatientNow(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  patientId: string,
  input: PatientInput,
): Promise<void> {
  requireRole(actor.role, 'patients_demographics');
  const all: [string, string][] = [...patientColumns(input), ['hlc', nextHlc(deviceId)], ['updated_by', actor.id]];
  await db.runAsync(
    `UPDATE patients SET ${all.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ?`,
    [...all.map(([, v]) => v), patientId],
  );
}

export async function getActiveConsent(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  patientId: string,
): Promise<RecordingConsent | null> {
  requireRole(actor.role, 'voice_recordings');
  return db.getFirstAsync<RecordingConsent>(
    `SELECT * FROM recording_consents
     WHERE patient_id = ? AND revoked_at IS NULL AND deleted_at IS NULL
     ORDER BY granted_at DESC LIMIT 1`,
    [patientId],
  );
}

async function grantRecordingConsentNow(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  patientId: string,
  grantedByName: string,
  method: 'verbal_logged' | 'signed' = 'verbal_logged',
  guardianRelation = '',
): Promise<string> {
  requireRole(actor.role, 'voice_recordings');
  if (!grantedByName.trim()) throw new Error('Say who agreed.');
  const id = uuid();
  await db.withTransactionAsync(async () => {
  await db.runAsync(
    `INSERT INTO recording_consents (id, patient_id, granted_by_name, consent_method, guardian_relation, granted_at, staff_id, hlc, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, patientId, grantedByName.trim(), method, guardianRelation.trim(), new Date().toISOString(), actor.id, nextHlc(deviceId), actor.id],
  );
  await audit(db, actor, deviceId, 'consent_granted', 'recording_consents', id);
  });
  return id;
}

async function addFeeEntryNow(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  input: {
    patientId: string;
    visitId?: string | null;
    entryType: FeeEntryType;
    amountPaise: number;
    paymentMode: PaymentMode;
    referenceNote?: string;
  },
): Promise<string> {
  requireRole(actor.role, 'fees');
  if (input.entryType === 'waiver' && actor.role !== 'admin_doctor') throw new Error('Only the admin doctor can waive a fee.');
  if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
    throw new Error('amountPaise must be a positive integer');
  }
  const movesMoney = input.entryType === 'payment' || input.entryType === 'refund';
  if (movesMoney === (input.paymentMode === 'none')) {
    throw new Error(movesMoney ? 'Say how it was paid.' : 'A charge or waiver has no payment mode.');
  }
  const id = uuid();
  await db.runAsync(
    `INSERT INTO fee_ledger (id, patient_id, visit_id, entry_type, amount_paise, payment_mode, reference_note, recorded_by, recorded_at, hlc, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.patientId,
      input.visitId ?? null,
      input.entryType,
      input.amountPaise,
      input.paymentMode,
      (input.referenceNote ?? '').trim(),
      actor.id,
      new Date().toISOString(),
      nextHlc(deviceId),
      actor.id,
    ],
  );
  if (input.entryType === 'waiver') await audit(db, actor, deviceId, 'fee_waived', 'fee_ledger', id);
  return id;
}

/** Cancels an entry with a second one of the same type and amount. Both stay on record. */
async function reverseFeeEntryNow(db: SQLite.SQLiteDatabase, actor: StaffMember, deviceId: string, entryId: string): Promise<string> {
  requireRole(actor.role, 'fees');
  const id = uuid();
  await db.withTransactionAsync(async () => {
    const old = await db.getFirstAsync<FeeLedgerEntry>('SELECT * FROM fee_ledger WHERE id = ? AND deleted_at IS NULL', [entryId]);
    if (!old) throw new Error('That entry no longer exists.');
    if (old.entry_type === 'waiver' && actor.role !== 'admin_doctor') throw new Error('Only the admin doctor can waive a fee.');
    if (old.reverses_id || (await db.getFirstAsync('SELECT 1 FROM fee_ledger WHERE reverses_id = ?', [entryId]))) throw new Error('That entry is already reversed.');
    await db.runAsync(
      `INSERT INTO fee_ledger (id, patient_id, visit_id, entry_type, amount_paise, payment_mode, reference_note, recorded_by, recorded_at, reverses_id, hlc, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)`,
      [id, old.patient_id, old.visit_id, old.entry_type, old.amount_paise, old.payment_mode, actor.id, new Date().toISOString(), entryId, nextHlc(deviceId), actor.id],
    );
    await audit(db, actor, deviceId, 'fee_reversed', 'fee_ledger', id);
  });
  return id;
}

/** Newest first. `reversed` marks an entry that a later one cancels. */
export async function listFeeEntries(db: SQLite.SQLiteDatabase, actor: StaffMember, patientId: string) {
  requireRole(actor.role, 'fees');
  return db.getAllAsync<FeeLedgerEntry & { reversed: number }>(
    `SELECT f.*, EXISTS (SELECT 1 FROM fee_ledger r WHERE r.reverses_id = f.id) AS reversed
     FROM fee_ledger f WHERE f.patient_id = ? AND f.deleted_at IS NULL ORDER BY f.recorded_at DESC, f.hlc DESC`,
    [patientId],
  );
}

/** The charges this clinic writes most, to offer them with one tap. */
export async function usualCharges(db: SQLite.SQLiteDatabase, actor: StaffMember): Promise<number[]> {
  requireRole(actor.role, 'fees');
  const rows = await db.getAllAsync<{ amount_paise: number }>(
    "SELECT amount_paise FROM fee_ledger WHERE entry_type = 'charge' AND reverses_id IS NULL AND deleted_at IS NULL GROUP BY amount_paise ORDER BY COUNT(*) DESC, amount_paise LIMIT 3",
  );
  return rows.map((r) => r.amount_paise).sort((a, b) => a - b);
}
/** Patients who still owe money, largest first. */
export async function listPendingFees(db: SQLite.SQLiteDatabase, actor: StaffMember) {
  requireRole(actor.role, 'fees');
  return db.getAllAsync<{ patient_id: string; patient_name: string; pending_paise: number }>(
    `SELECT p.id AS patient_id, p.full_name AS patient_name, b.pending_paise
     FROM fee_balances b JOIN patients p ON p.id = b.patient_id
     WHERE p.deleted_at IS NULL AND b.pending_paise > 0 ORDER BY b.pending_paise DESC`,
  );
}

export async function getPatientFeeBalance(db: SQLite.SQLiteDatabase, actor: StaffMember, patientId: string) {
  return computeFeeBalance(await listFeeEntries(db, actor, patientId));
}

export type RxItemRow = Pick<PrescriptionItem, 'remedy_name' | 'remedy_id' | 'potency' | 'dose' | 'frequency' | 'duration_days' | 'instructions'>;

export interface VisitInput {
  patientId: string;
  /** Set to edit a saved visit; leave out for a new one. */
  visitId?: string;
  appointmentId?: string | null;
  visitType: VisitType;
  chiefComplaints: string;
  progressNotes: string;
  symptoms?: VisitSymptoms;
  femaleComplaint?: string;
  duringAcute?: string;
  diagnosis?: string;
  otherTreatment?: string;
  nextFollowupAt?: string | null;
}

async function insertPrescription(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  input: { visitId: string; patientId: string; items: readonly RxItemRow[]; amendsId?: string | null },
): Promise<string> {
  requireRole(actor.role, 'prescriptions');
  const id = uuid();
  await db.runAsync(
    `INSERT INTO prescriptions (id, visit_id, patient_id, doctor_id, issued_at, amends_id, hlc, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, input.visitId, input.patientId, actor.id, new Date().toISOString(), input.amendsId ?? null, nextHlc(deviceId), actor.id],
  );
  for (const [i, item] of input.items.entries()) {
    await db.runAsync(
      `INSERT INTO prescription_items (id, prescription_id, remedy_name, remedy_id, potency, dose, frequency, duration_days, instructions, sort_order, hlc, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [uuid(), id, item.remedy_name, item.remedy_id ?? null, item.potency, item.dose, item.frequency, item.duration_days, item.instructions, i, nextHlc(deviceId), actor.id],
    );
  }
  return id;
}

/** Writes the visit, its follow-up reminder and its prescription together, or none of them. */
async function saveVisitNow(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  input: VisitInput,
  rxItems: readonly RxItemRow[] = [],
): Promise<{ visitId: string; prescriptionId: string | null }> {
  requireRole(actor.role, 'visits_clinical');
  const visitId = input.visitId ?? uuid();
  let prescriptionId: string | null = null;
  const symptoms: VisitSymptoms = { ...input.symptoms };
  if (symptoms.custom) symptoms.custom = cleanCustomFields(symptoms.custom);
  // A field the caller left out is not written, so an edit never blanks what it did not show.
  const text = (v: string | undefined) => v?.trim();
  const fields = (
    [
      ['visit_type', input.visitType],
      ['chief_complaints', input.chiefComplaints.trim()],
      ['symptoms_json', input.symptoms === undefined ? undefined : JSON.stringify(symptoms)],
      ['progress_notes', input.progressNotes.trim()],
      ['female_complaint', text(input.femaleComplaint)],
      ['during_acute', text(input.duringAcute)],
      ['diagnosis', text(input.diagnosis)],
      ['other_treatment', text(input.otherTreatment)],
      ['next_followup_at', input.nextFollowupAt],
    ] as [string, string | null | undefined][]
  ).filter((f): f is [string, string | null] => f[1] !== undefined);
  await db.withTransactionAsync(async () => {
    let followupChanged = input.nextFollowupAt !== undefined;
    let amendsId: string | null = null;
    if (input.visitId) {
      const old = await db.getFirstAsync<{ next_followup_at: string | null }>(
        'SELECT next_followup_at FROM visits WHERE id = ? AND patient_id = ?',
        [visitId, input.patientId],
      );
      if (!old) throw new Error('That visit does not belong to this patient.');
      followupChanged &&= old.next_followup_at !== input.nextFollowupAt;
      const all: [string, string | null][] = [...fields, ['hlc', nextHlc(deviceId)], ['updated_by', actor.id]];
      await db.runAsync(`UPDATE visits SET ${all.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ?`, [...all.map(([, v]) => v), visitId]);
      // A new prescription on an old visit replaces the one that is current.
      amendsId = await currentPrescription(db, visitId);
    } else {
      const all: [string, string | null][] = [
        ...fields,
        ['id', visitId],
        ['patient_id', input.patientId],
        ['appointment_id', input.appointmentId ?? null],
        ['doctor_id', actor.id],
        ['visit_date', new Date().toISOString()],
        ['hlc', nextHlc(deviceId)],
        ['updated_by', actor.id],
      ];
      await db.runAsync(
        `INSERT INTO visits (${all.map(([c]) => c).join(', ')}) VALUES (${all.map(() => '?').join(', ')})`,
        all.map(([, v]) => v),
      );
    }
    // One open reminder per visit: changing or clearing the date replaces it.
    if (followupChanged) {
      await db.runAsync(
        "UPDATE reminders SET status = 'dismissed', hlc = ?, updated_by = ? WHERE visit_id = ? AND status = 'pending'",
        [nextHlc(deviceId), actor.id, visitId],
      );
    }
    if (followupChanged && input.nextFollowupAt) {
      await db.runAsync(
        "INSERT INTO reminders (id, patient_id, visit_id, due_at, title, status, hlc, updated_by) VALUES (?, ?, ?, ?, 'Follow-up', 'pending', ?, ?)",
        [uuid(), input.patientId, visitId, input.nextFollowupAt, nextHlc(deviceId), actor.id],
      );
    }
    if (rxItems.length) {
      prescriptionId = await insertPrescription(db, actor, deviceId, { visitId, patientId: input.patientId, items: rxItems, amendsId });
    }
  });
  return { visitId, prescriptionId };
}

/** Starts a visit, or returns today's open one, so two taps never make two. */
async function openVisitNow(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  patientId: string,
  appointmentId: string | null = null,
): Promise<string> {
  requireRole(actor.role, 'visits_clinical');
  let id = '';
  await db.withTransactionAsync(async () => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const open = await db.getFirstAsync<{ id: string }>(
      'SELECT id FROM visits WHERE patient_id = ? AND closed_at IS NULL AND deleted_at IS NULL AND visit_date >= ? ORDER BY visit_date DESC LIMIT 1',
      [patientId, today.toISOString()],
    );
    if (open) {
      id = open.id;
      if (appointmentId) await db.runAsync('UPDATE visits SET appointment_id = COALESCE(appointment_id, ?), hlc = ?, updated_by = ? WHERE id = ?', [appointmentId, nextHlc(deviceId), actor.id, id]);
      return;
    }
    // One that was forgotten open on an earlier day ends here; it can still be read and edited.
    await db.runAsync('UPDATE visits SET closed_at = ?, hlc = ?, updated_by = ? WHERE patient_id = ? AND closed_at IS NULL AND deleted_at IS NULL', [new Date().toISOString(), nextHlc(deviceId), actor.id, patientId]);
    const earlier = await db.getFirstAsync('SELECT 1 FROM visits WHERE patient_id = ? AND deleted_at IS NULL', [patientId]);
    id = uuid();
    await db.runAsync(
      'INSERT INTO visits (id, patient_id, appointment_id, doctor_id, visit_date, visit_type, hlc, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [id, patientId, appointmentId, actor.id, new Date().toISOString(), earlier ? 'follow_up' : 'initial_case', nextHlc(deviceId), actor.id],
    );
  });
  return id;
}

export interface VisitPatch extends SymptomPatch {
  chief_complaints?: string;
  progress_notes?: string;
  female_complaint?: string;
  during_acute?: string;
  diagnosis?: string;
  other_treatment?: string;
}
const VISIT_TEXTS = ['chief_complaints', 'progress_notes', 'female_complaint', 'during_acute', 'diagnosis', 'other_treatment'] as const;

/**
 * Changes only what is named, against the row as it is now. The page never writes back the whole case it
 * loaded: a sync may have brought in lines from the other device since.
 */
async function patchVisitNow(db: SQLite.SQLiteDatabase, actor: StaffMember, deviceId: string, visitId: string, patch: VisitPatch): Promise<void> {
  requireRole(actor.role, 'visits_clinical');
  await db.withTransactionAsync(async () => {
    const row = await db.getFirstAsync<{ symptoms_json: string }>('SELECT symptoms_json FROM visits WHERE id = ? AND deleted_at IS NULL', [visitId]);
    if (!row) throw new Error('That visit no longer exists.');
    const set: [string, string][] = VISIT_TEXTS.flatMap((k) => (patch[k] === undefined ? [] : [[k, patch[k]!.trim()] as [string, string]]));
    const before = readSymptoms(row.symptoms_json);
    const after = JSON.stringify(applySymptomPatch(before, patch));
    if (after !== JSON.stringify(before)) set.push(['symptoms_json', after]);
    if (!set.length) return;
    set.push(['hlc', nextHlc(deviceId)], ['updated_by', actor.id]);
    await db.runAsync(`UPDATE visits SET ${set.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ?`, [...set.map(([, v]) => v), visitId]);
  });
}

/** Sets or clears the follow-up date. One open reminder per visit: a new date replaces it. */
async function setFollowupNow(db: SQLite.SQLiteDatabase, actor: StaffMember, deviceId: string, visitId: string, dueAt: string | null): Promise<void> {
  requireRole(actor.role, 'visits_clinical');
  await db.withTransactionAsync(async () => {
    const visit = await db.getFirstAsync<{ patient_id: string; next_followup_at: string | null }>('SELECT patient_id, next_followup_at FROM visits WHERE id = ?', [visitId]);
    if (!visit) throw new Error('That visit no longer exists.');
    if (visit.next_followup_at === dueAt) return;
    await db.runAsync('UPDATE visits SET next_followup_at = ?, hlc = ?, updated_by = ? WHERE id = ?', [dueAt, nextHlc(deviceId), actor.id, visitId]);
    await db.runAsync("UPDATE reminders SET status = 'dismissed', hlc = ?, updated_by = ? WHERE visit_id = ? AND status = 'pending'", [nextHlc(deviceId), actor.id, visitId]);
    if (dueAt) {
      await db.runAsync(
        "INSERT INTO reminders (id, patient_id, visit_id, due_at, title, status, hlc, updated_by) VALUES (?, ?, ?, ?, 'Follow-up', 'pending', ?, ?)",
        [uuid(), visit.patient_id, visitId, dueAt, nextHlc(deviceId), actor.id],
      );
    }
  });
}

/** Closing also finishes the booking it came from, and ticks off the follow-ups that were due. */
async function closeVisitNow(db: SQLite.SQLiteDatabase, actor: StaffMember, deviceId: string, visitId: string): Promise<void> {
  requireRole(actor.role, 'visits_clinical');
  await db.withTransactionAsync(async () => {
    const visit = await db.getFirstAsync<{ patient_id: string; appointment_id: string | null; visit_date: string }>('SELECT patient_id, appointment_id, visit_date FROM visits WHERE id = ?', [visitId]);
    if (!visit) throw new Error('That visit no longer exists.');
    const now = new Date().toISOString();
    await db.runAsync('UPDATE visits SET closed_at = ?, hlc = ?, updated_by = ? WHERE id = ?', [now, nextHlc(deviceId), actor.id, visitId]);
    if (visit.appointment_id) {
      await db.runAsync("UPDATE appointments SET status = 'completed', hlc = ?, updated_by = ? WHERE id = ? AND status = 'in_consultation'", [nextHlc(deviceId), actor.id, visit.appointment_id]);
    }
    const end = new Date(visit.visit_date);
    end.setHours(24, 0, 0, 0);
    await db.runAsync("UPDATE reminders SET status = 'done', hlc = ?, updated_by = ? WHERE patient_id = ? AND status = 'pending' AND due_at < ? AND COALESCE(visit_id, '') <> ?", [
      nextHlc(deviceId), actor.id, visit.patient_id, end.toISOString(), visitId,
    ]);
  });
}

async function reopenVisitNow(db: SQLite.SQLiteDatabase, actor: StaffMember, deviceId: string, visitId: string): Promise<void> {
  requireRole(actor.role, 'visits_clinical');
  await db.runAsync('UPDATE visits SET closed_at = NULL, hlc = ?, updated_by = ? WHERE id = ?', [nextHlc(deviceId), actor.id, visitId]);
}

/** Hides a visit made by mistake, or brings it back. */
async function setVisitArchivedNow(db: SQLite.SQLiteDatabase, actor: StaffMember, deviceId: string, visitId: string, archived: boolean): Promise<void> {
  requireRole(actor.role, 'visits_clinical');
  await db.withTransactionAsync(async () => {
    await db.runAsync('UPDATE visits SET deleted_at = ?, hlc = ?, updated_by = ? WHERE id = ?', [archived ? new Date().toISOString() : null, nextHlc(deviceId), actor.id, visitId]);
    await audit(db, actor, deviceId, archived ? 'visit_archived' : 'visit_brought_back', 'visits', visitId);
  });
}

/** Prescribes in a visit. If it already has a current prescription, the new one replaces it. */
async function issuePrescriptionNow(db: SQLite.SQLiteDatabase, actor: StaffMember, deviceId: string, visitId: string, items: readonly RxItemRow[]): Promise<string> {
  requireRole(actor.role, 'prescriptions');
  if (!items.length) throw new Error('A prescription needs at least one remedy.');
  let id = '';
  await db.withTransactionAsync(async () => {
    const visit = await db.getFirstAsync<{ patient_id: string }>('SELECT patient_id FROM visits WHERE id = ? AND deleted_at IS NULL', [visitId]);
    if (!visit) throw new Error('That visit no longer exists.');
    id = await insertPrescription(db, actor, deviceId, { visitId, patientId: visit.patient_id, items, amendsId: await currentPrescription(db, visitId) });
  });
  return id;
}

async function currentPrescription(db: SQLite.SQLiteDatabase, visitId: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ id: string }>(
    `SELECT p.id FROM prescriptions p WHERE p.visit_id = ? AND p.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM prescriptions n WHERE n.amends_id = p.id AND n.deleted_at IS NULL)
     ORDER BY p.issued_at DESC, p.hlc DESC LIMIT 1`,
    [visitId],
  );
  return row?.id ?? null;
}

/** A changed prescription is a new one that points at the old; the old one stays as written. */
async function amendPrescriptionNow(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  prescriptionId: string,
  items: readonly RxItemRow[],
): Promise<string> {
  requireRole(actor.role, 'prescriptions');
  if (!items.length) throw new Error('A prescription needs at least one remedy.');
  let id = '';
  await db.withTransactionAsync(async () => {
    const old = await db.getFirstAsync<{ visit_id: string; patient_id: string }>(
      'SELECT visit_id, patient_id FROM prescriptions WHERE id = ?',
      [prescriptionId],
    );
    if (!old) throw new Error('That prescription no longer exists.');
    const newer = await db.getFirstAsync('SELECT 1 FROM prescriptions WHERE amends_id = ? AND deleted_at IS NULL', [prescriptionId]);
    if (newer) throw new Error('That prescription has already been replaced. Change the newest one.');
    id = await insertPrescription(db, actor, deviceId, { visitId: old.visit_id, patientId: old.patient_id, items, amendsId: prescriptionId });
  });
  return id;
}

export async function listPrescriptions(db: SQLite.SQLiteDatabase, actor: StaffMember, patientId: string) {
  requireRole(actor.role, 'prescriptions');
  const rx = await db.getAllAsync<Prescription & { replaced: number }>(
    `SELECT p.*, EXISTS (SELECT 1 FROM prescriptions n WHERE n.amends_id = p.id AND n.deleted_at IS NULL) AS replaced
     FROM prescriptions p WHERE p.patient_id = ? AND p.deleted_at IS NULL ORDER BY p.issued_at DESC, p.hlc DESC`,
    [patientId],
  );
  const items = await db.getAllAsync<PrescriptionItem>(
    `SELECT i.* FROM prescription_items i JOIN prescriptions p ON p.id = i.prescription_id
     WHERE p.patient_id = ? AND i.deleted_at IS NULL ORDER BY i.sort_order`,
    [patientId],
  );
  return rx.map((p) => ({ ...p, items: items.filter((i) => i.prescription_id === p.id) }));
}

export async function listVisits(db: SQLite.SQLiteDatabase, actor: StaffMember, patientId: string): Promise<Visit[]> {
  requireRole(actor.role, 'visits_clinical');
  return db.getAllAsync<Visit>(
    'SELECT * FROM visits WHERE patient_id = ? AND deleted_at IS NULL ORDER BY visit_date DESC',
    [patientId],
  );
}

/** Follow-ups due by `until` and still open, so they are listed even with notifications off. */
export async function listDueFollowups(db: SQLite.SQLiteDatabase, actor: StaffMember, until: string) {
  requireRole(actor.role, 'appointments');
  return db.getAllAsync<Reminder & { patient_name: string }>(
    `SELECT r.*, p.full_name AS patient_name FROM reminders r JOIN patients p ON p.id = r.patient_id
     WHERE r.status = 'pending' AND r.deleted_at IS NULL AND p.deleted_at IS NULL AND r.due_at < ?
     ORDER BY r.due_at`,
    [until],
  );
}

/** Pending follow-up days from now on, for the daily notification. No names. */
export async function listFollowupDays(db: SQLite.SQLiteDatabase, from: string): Promise<{ due_at: string }[]> {
  return db.getAllAsync(
    "SELECT r.due_at FROM reminders r JOIN patients p ON p.id = r.patient_id WHERE r.status = 'pending' AND r.deleted_at IS NULL AND p.deleted_at IS NULL AND r.due_at >= ? ORDER BY r.due_at LIMIT 500",
    [from],
  );
}

async function closeReminderNow(db: SQLite.SQLiteDatabase, actor: StaffMember, deviceId: string, reminderId: string): Promise<void> {
  requireRole(actor.role, 'appointments');
  await db.runAsync("UPDATE reminders SET status = 'done', hlc = ?, updated_by = ? WHERE id = ?", [nextHlc(deviceId), actor.id, reminderId]);
}

/** Includes purged ones: their audio is gone, their transcript stays part of the record. */
export async function listRecordings(db: SQLite.SQLiteDatabase, actor: StaffMember, patientId: string): Promise<(VoiceRecording & { visit_date: string })[]> {
  requireRole(actor.role, 'voice_recordings');
  return db.getAllAsync<VoiceRecording & { visit_date: string }>(
    `SELECT r.*, v.visit_date FROM voice_recordings r JOIN visits v ON v.id = r.visit_id
     WHERE r.patient_id = ? AND r.deleted_at IS NULL ORDER BY v.visit_date DESC, r.rowid`,
    [patientId],
  );
}

// ---- staff and clinic ----

async function audit(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  action: string,
  entityType: string,
  entityId: string,
): Promise<void> {
  await db.runAsync(
    'INSERT INTO audit_log (id, staff_id, device_id, action, entity_type, entity_id, at, hlc, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [uuid(), actor.id, deviceId, action, entityType, entityId, new Date().toISOString(), nextHlc(deviceId), actor.id],
  );
}

export type StaffRow = Omit<StaffMember, 'pin_hash'>;
const STAFF_COLUMNS = 'id, name, role, reg_no, active, hlc, updated_by, deleted_at';

/** For managing accounts. PIN hashes stay in the database. */
export async function listStaff(db: SQLite.SQLiteDatabase, actor: StaffMember): Promise<StaffRow[]> {
  requireRole(actor.role, 'staff_management');
  return db.getAllAsync<StaffRow>(`SELECT ${STAFF_COLUMNS} FROM staff_members WHERE deleted_at IS NULL ORDER BY active DESC, name`);
}

/** Who the lock screen offers. An empty hash means this device does not hold that person's PIN. */
export async function listSignIn(db: SQLite.SQLiteDatabase): Promise<(StaffRow & { can_sign_in: number })[]> {
  return db.getAllAsync(`SELECT ${STAFF_COLUMNS}, pin_hash <> '' AS can_sign_in FROM staff_members WHERE deleted_at IS NULL AND active = 1 ORDER BY can_sign_in DESC, name`);
}

/** Names only, to say who wrote something. */
export async function staffNames(db: SQLite.SQLiteDatabase): Promise<Record<string, string>> {
  const rows = await db.getAllAsync<{ id: string; name: string }>('SELECT id, name FROM staff_members');
  return Object.fromEntries(rows.map((r) => [r.id, r.name]));
}

/** The doctor printed on a prescription. */
export async function getDoctor(db: SQLite.SQLiteDatabase, id: string): Promise<{ name: string; reg_no: string } | null> {
  return db.getFirstAsync('SELECT name, reg_no FROM staff_members WHERE id = ?', [id]);
}

/** Seconds this person still has to wait after wrong PINs. */
export async function signInWait(db: SQLite.SQLiteDatabase, staffId: string, now = Date.now()): Promise<number> {
  const row = await db.getFirstAsync<{ failed: number; locked_until: string | null }>('SELECT failed, locked_until FROM login_attempts WHERE staff_id = ?', [staffId]);
  if (!row?.locked_until) return 0;
  // Setting the clock back must not turn seconds into days.
  return Math.min(Math.max(0, Math.ceil((Date.parse(row.locked_until) - now) / 1000)), pinDelaySeconds(row.failed));
}

export type SignIn = { ok: true; staff: StaffMember; oldHash: string } | { ok: false; reason: 'wrong' | 'wait' | 'not_here'; seconds: number };

/** Checks a PIN. The try is counted before the answer is known, so killing the app does not win one back. */
async function signInNow(
  db: SQLite.SQLiteDatabase,
  staffId: string,
  matches: (hash: string) => Promise<boolean>,
  now = Date.now(),
): Promise<SignIn> {
  const staff = await db.getFirstAsync<StaffMember>('SELECT * FROM staff_members WHERE id = ? AND active = 1 AND deleted_at IS NULL', [staffId]);
  if (!staff?.pin_hash) return { ok: false, reason: 'not_here', seconds: 0 };
  const waiting = await signInWait(db, staffId, now);
  if (waiting) return { ok: false, reason: 'wait', seconds: waiting };
  const failed = ((await db.getFirstAsync<{ failed: number }>('SELECT failed FROM login_attempts WHERE staff_id = ?', [staffId]))?.failed ?? 0) + 1;
  const seconds = pinDelaySeconds(failed);
  await db.runAsync(
    'INSERT INTO login_attempts (staff_id, failed, locked_until) VALUES (?, ?, ?) ON CONFLICT (staff_id) DO UPDATE SET failed = excluded.failed, locked_until = excluded.locked_until',
    [staffId, failed, seconds ? new Date(now + seconds * 1000).toISOString() : null],
  );
  if (!(await matches(staff.pin_hash))) return { ok: false, reason: seconds ? 'wait' : 'wrong', seconds };
  await db.runAsync('DELETE FROM login_attempts WHERE staff_id = ?', [staffId]);
  return { ok: true, staff: { ...staff, pin_hash: '' }, oldHash: staff.pin_hash };
}

/** Signing in with a finger or face: the caller has already checked it belongs to this person. */
export async function getSignedIn(db: SQLite.SQLiteDatabase, staffId: string): Promise<StaffMember | null> {
  const staff = await db.getFirstAsync<StaffMember>("SELECT * FROM staff_members WHERE id = ? AND active = 1 AND deleted_at IS NULL AND pin_hash <> ''", [staffId]);
  return staff && { ...staff, pin_hash: '' };
}

/** A PIN kept in an old format, stored again in today's. Only for a device that may change staff. */
async function storePinHashNow(db: SQLite.SQLiteDatabase, deviceId: string, staffId: string, oldHash: string, newHash: string): Promise<void> {
  await db.runAsync('UPDATE staff_members SET pin_hash = ?, hlc = ?, updated_by = ? WHERE id = ? AND pin_hash = ?', [newHash, nextHlc(deviceId), staffId, staffId, oldHash]);
}

/** The first device of a clinic: its details and its admin doctor, together or not at all. */
async function setupClinicNow(
  db: SQLite.SQLiteDatabase,
  deviceId: string,
  input: { clinicName: string; doctorName: string; regNo: string; pinHash: string; locale: Locale },
): Promise<StaffMember> {
  const staffId = uuid();
  await db.withTransactionAsync(async () => {
    if (await db.getFirstAsync('SELECT 1 FROM staff_members')) throw new Error('This clinic is already set up.');
    await db.runAsync('INSERT INTO clinic_config (id, clinic_name, doctor_reg_no, default_locale, hlc, updated_by) VALUES (?, ?, ?, ?, ?, ?)', [
      uuid(), input.clinicName.trim(), input.regNo.trim(), input.locale, nextHlc(deviceId), staffId,
    ]);
    await db.runAsync("INSERT INTO staff_members (id, name, role, reg_no, pin_hash, active, hlc, updated_by) VALUES (?, ?, 'admin_doctor', ?, ?, 1, ?, ?)", [
      staffId, input.doctorName.trim(), input.regNo.trim(), input.pinHash, nextHlc(deviceId), staffId,
    ]);
  });
  return (await getSignedIn(db, staffId))!;
}

export async function getClinic(db: SQLite.SQLiteDatabase): Promise<ClinicConfig | null> {
  return db.getFirstAsync<ClinicConfig>('SELECT * FROM clinic_config WHERE deleted_at IS NULL LIMIT 1');
}

export async function listActivity(db: SQLite.SQLiteDatabase, actor: StaffMember) {
  requireRole(actor.role, 'audit_log');
  return db.getAllAsync<{ id: string; at: string; action: string; staff_name: string | null }>(
    'SELECT a.id, a.at, a.action, s.name AS staff_name FROM audit_log a LEFT JOIN staff_members s ON s.id = a.staff_id ORDER BY a.at DESC LIMIT 200',
  );
}

// ---- kept on this device only ----

export async function getLocal(db: SQLite.SQLiteDatabase, key: string): Promise<string | null> {
  return (await db.getFirstAsync<{ value: string }>('SELECT value FROM schema_meta WHERE key = ?', [`app.${key}`]))?.value ?? null;
}

async function setLocalNow(db: SQLite.SQLiteDatabase, key: string, value: string | null): Promise<void> {
  if (value === null) await db.runAsync('DELETE FROM schema_meta WHERE key = ?', [`app.${key}`]);
  else await db.runAsync('INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [`app.${key}`, value]);
}

export async function loadDraft<T>(db: SQLite.SQLiteDatabase, actor: StaffMember, key: string): Promise<T | null> {
  const row = await db.getFirstAsync<{ body_json: string }>('SELECT body_json FROM drafts WHERE staff_id = ? AND draft_key = ?', [actor.id, key]);
  return row ? (JSON.parse(row.body_json) as T) : null;
}

/** Null removes it. */
async function saveDraftNow(db: SQLite.SQLiteDatabase, actor: StaffMember, key: string, patientId: string, body: unknown): Promise<void> {
  if (body === null) await db.runAsync('DELETE FROM drafts WHERE staff_id = ? AND draft_key = ?', [actor.id, key]);
  else {
    await db.runAsync(
      `INSERT INTO drafts (staff_id, draft_key, patient_id, body_json, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (staff_id, draft_key) DO UPDATE SET patient_id = excluded.patient_id, body_json = excluded.body_json, updated_at = excluded.updated_at`,
      [actor.id, key, patientId, JSON.stringify(body), new Date().toISOString()],
    );
  }
}

// ---- two edits of one field ----

export type ConflictRow = EditConflict & { current_value: string; patient_name: string; patient_id: string; shown_by: string };

const KEPT = new Map(SYNCED_TABLES.map((t) => [t.name as string, t]));

export async function listConflicts(db: SQLite.SQLiteDatabase, actor: StaffMember): Promise<ConflictRow[]> {
  requireRole(actor.role, 'visits_clinical');
  const open = await db.getAllAsync<EditConflict>('SELECT * FROM edit_conflicts WHERE resolved_at IS NULL AND deleted_at IS NULL ORDER BY hlc DESC');
  const out: ConflictRow[] = [];
  for (const c of open) {
    // Both names go into SQL, so only ones from the shared list are used.
    const table = KEPT.get(c.table_name);
    if (!table?.keepBoth.includes(c.field_name)) continue;
    const owner = c.table_name === 'patients' ? 't.id' : table.columns.includes('patient_id') ? 't.patient_id' : 'NULL';
    const row = await db.getFirstAsync<{ v: string | null; by: string; name: string | null; pid: string | null }>(
      `SELECT t.${c.field_name} AS v, t.updated_by AS by, p.full_name AS name, p.id AS pid FROM ${c.table_name} t LEFT JOIN patients p ON p.id = ${owner} WHERE t.id = ?`,
      [c.row_id],
    );
    if (row) out.push({ ...c, current_value: row.v ?? '', shown_by: row.by, patient_name: row.name ?? '', patient_id: row.pid ?? '' });
  }
  return out;
}

/** Shows `value` from now on, or keeps what is shown when it is the same. Both edits are ordinary ones and sync. */
async function resolveConflictNow(db: SQLite.SQLiteDatabase, actor: StaffMember, deviceId: string, conflictId: string, value: string): Promise<void> {
  requireRole(actor.role, 'visits_clinical');
  await db.withTransactionAsync(async () => {
    const c = await db.getFirstAsync<EditConflict>('SELECT * FROM edit_conflicts WHERE id = ? AND resolved_at IS NULL', [conflictId]);
    if (!c || !KEPT.get(c.table_name)?.keepBoth.includes(c.field_name)) throw new Error('That was already sorted out.');
    await db.runAsync(`UPDATE ${c.table_name} SET ${c.field_name} = ?, hlc = ?, updated_by = ? WHERE id = ? AND COALESCE(${c.field_name}, '') <> ?`, [value, nextHlc(deviceId), actor.id, c.row_id, value]);
    await db.runAsync('UPDATE edit_conflicts SET resolved_at = ?, hlc = ?, updated_by = ? WHERE id = ?', [new Date().toISOString(), nextHlc(deviceId), actor.id, conflictId]);
  });
}

export interface StaffInput {
  name: string;
  role: StaffRole;
  regNo?: string;
  active: boolean;
  /** Required for a new account; leave out to keep the current PIN. */
  pinHash?: string;
}

/** Adds or changes an account. The clinic always keeps at least one active admin doctor. */
async function saveStaffNow(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  input: StaffInput,
  staffId?: string,
): Promise<string> {
  requireRole(actor.role, 'staff_management');
  const name = input.name.trim();
  if (!name) throw new Error('Enter a name.');
  if (input.role !== 'receptionist' && !input.regNo?.trim()) throw new Error('A doctor needs a registration number.');
  if (!staffId && !input.pinHash) throw new Error('Set a PIN.');
  const id = staffId ?? uuid();
  await db.withTransactionAsync(async () => {
    if (staffId) {
      await db.runAsync(
        `UPDATE staff_members SET name = ?, role = ?, reg_no = ?, active = ?, pin_hash = COALESCE(?, pin_hash), hlc = ?, updated_by = ?
         WHERE id = ?`,
        [name, input.role, input.regNo?.trim() ?? '', input.active ? 1 : 0, input.pinHash ?? null, nextHlc(deviceId), actor.id, id],
      );
    } else {
      await db.runAsync(
        'INSERT INTO staff_members (id, name, role, reg_no, pin_hash, active, hlc, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [id, name, input.role, input.regNo?.trim() ?? '', input.pinHash!, input.active ? 1 : 0, nextHlc(deviceId), actor.id],
      );
    }
    const admins = await db.getFirstAsync<{ c: number }>(
      "SELECT COUNT(*) AS c FROM staff_members WHERE role = 'admin_doctor' AND active = 1 AND deleted_at IS NULL",
    );
    if (!admins?.c) throw new Error('The clinic needs at least one active admin doctor.');
    await audit(db, actor, deviceId, staffId ? 'staff_changed' : 'staff_added', 'staff_members', id);
  });
  return id;
}

export type ClinicDetails = Pick<ClinicConfig, 'clinic_name' | 'address' | 'phone' | 'doctor_reg_no' | 'default_locale' | 'auto_lock_minutes'>;

async function saveClinicDetailsNow(db: SQLite.SQLiteDatabase, actor: StaffMember, deviceId: string, d: ClinicDetails): Promise<void> {
  requireRole(actor.role, 'staff_management');
  if (!d.clinic_name.trim()) throw new Error('Enter the clinic name.');
  await db.runAsync(
    'UPDATE clinic_config SET clinic_name = ?, address = ?, phone = ?, doctor_reg_no = ?, default_locale = ?, auto_lock_minutes = ?, hlc = ?, updated_by = ?',
    [d.clinic_name.trim(), d.address.trim(), d.phone.trim(), d.doctor_reg_no.trim(), d.default_locale, d.auto_lock_minutes, nextHlc(deviceId), actor.id],
  );
}

async function updatePatientHistoryNow(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  patientId: string,
  input: { allergies: string; medicalHistory: string; familyHistory: string; pastTreatment?: string },
): Promise<void> {
  requireRole(actor.role, 'patients_clinical_history');
  await db.runAsync(
    `UPDATE patients SET allergies = ?, medical_history = ?, family_history = ?, past_treatment = COALESCE(?, past_treatment), hlc = ?, updated_by = ?
     WHERE id = ?`,
    [
      input.allergies.trim(),
      input.medicalHistory.trim(),
      input.familyHistory.trim(),
      input.pastTreatment?.trim() ?? null,
      nextHlc(deviceId),
      actor.id,
      patientId,
    ],
  );
}

// ---- recordings ----

/**
 * What a running recording belongs to. Written before the microphone starts and removed with the row that
 * replaces it, so every ending (button, notification, call, crash) is filed by the same function.
 */
export interface RecordingJournal {
  id: string;
  patientId: string;
  visitId: string;
  consentId: string;
  staffId: string;
  language: SpeechLanguageHint;
  /** Set once the file is measured, before it is moved into place. */
  done?: { sha256: string; sizeBytes: number; durationMs: number };
}
const JOURNAL = 'recording:';

async function startJournalNow(db: SQLite.SQLiteDatabase, actor: StaffMember, j: RecordingJournal): Promise<void> {
  requireRole(actor.role, 'voice_recordings');
  const ok = await db.getFirstAsync(
    `SELECT 1 FROM visits v JOIN recording_consents c ON c.patient_id = v.patient_id
     WHERE v.id = ? AND v.patient_id = ? AND c.id = ? AND c.revoked_at IS NULL AND c.deleted_at IS NULL`,
    [j.visitId, j.patientId, j.consentId],
  );
  if (!ok) throw new Error('The patient has not agreed to a recording.');
  await saveDraftNow(db, actor, JOURNAL + j.id, j.patientId, j);
}

export async function listJournals(db: SQLite.SQLiteDatabase): Promise<RecordingJournal[]> {
  const rows = await db.getAllAsync<{ body_json: string }>(`SELECT body_json FROM drafts WHERE draft_key LIKE '${JOURNAL}%' ORDER BY updated_at`);
  return rows.map((r) => JSON.parse(r.body_json) as RecordingJournal);
}

async function updateJournalNow(db: SQLite.SQLiteDatabase, j: RecordingJournal): Promise<void> {
  await db.runAsync('UPDATE drafts SET body_json = ? WHERE draft_key = ?', [JSON.stringify(j), JOURNAL + j.id]);
}

async function dropJournalNow(db: SQLite.SQLiteDatabase, id: string): Promise<void> {
  await db.runAsync('DELETE FROM drafts WHERE draft_key = ?', [JOURNAL + id]);
}

/** Turns a measured recording into a row. No role check: it was checked when the recording started. */
async function fileRecordingNow(db: SQLite.SQLiteDatabase, deviceId: string, j: RecordingJournal & { done: NonNullable<RecordingJournal['done']> }): Promise<void> {
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `INSERT INTO voice_recordings (id, visit_id, patient_id, consent_id, language_hint, duration_ms, audio_sha256, audio_size_bytes, status, hlc, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'recorded', ?, ?) ON CONFLICT (id) DO NOTHING`,
      [j.id, j.visitId, j.patientId, j.consentId, j.language, Math.round(j.done.durationMs), j.done.sha256, Math.round(j.done.sizeBytes), nextHlc(deviceId), j.staffId],
    );
    await dropJournalNow(db, j.id);
  });
}

/** Deletes the sound of one recording. Its transcript stays part of the record. */
async function purgeRecordingNow(db: SQLite.SQLiteDatabase, actor: StaffMember, deviceId: string, recordingId: string): Promise<void> {
  requireRole(actor.role, 'voice_recordings');
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `UPDATE voice_recordings SET status = 'purged', audio_sha256 = '', audio_size_bytes = 0, encryption_nonce = '', audio_path = '', hlc = ?, updated_by = ?
       WHERE id = ? AND status <> 'purged'`,
      [nextHlc(deviceId), actor.id, recordingId],
    );
    await audit(db, actor, deviceId, 'recording_deleted', 'voice_recordings', recordingId);
  });
}

export async function listAudioTrash(db: SQLite.SQLiteDatabase): Promise<{ audio_sha256: string; audio_path: string }[]> {
  return db.getAllAsync('SELECT audio_sha256, audio_path FROM audio_trash');
}

async function dropAudioTrashNow(db: SQLite.SQLiteDatabase, sha256: string): Promise<void> {
  await db.runAsync('DELETE FROM audio_trash WHERE audio_sha256 = ?', [sha256]);
}

/** Every recording whose sound should be on this device. */
export async function listAudio(db: SQLite.SQLiteDatabase): Promise<{ audio_sha256: string; audio_path: string; audio_size_bytes: number }[]> {
  return db.getAllAsync("SELECT audio_sha256, audio_path, audio_size_bytes FROM voice_recordings WHERE audio_sha256 <> '' AND status <> 'purged' AND deleted_at IS NULL");
}

async function updateVoiceTranscriptNow(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  recordingId: string,
  input: { rawTranscript?: string; editedTranscript: string; detectedLanguage?: string; segmentsJson?: string },
): Promise<void> {
  requireRole(actor.role, 'voice_recordings');
  if (input.rawTranscript !== undefined) {
    await db.runAsync(
      `UPDATE voice_recordings
       SET raw_transcript = ?, edited_transcript = ?, detected_language = ?, segments_json = ?, status = CASE status WHEN 'purged' THEN status ELSE 'ready' END, hlc = ?, updated_by = ?
       WHERE id = ?`,
      [
        input.rawTranscript,
        input.editedTranscript,
        input.detectedLanguage ?? '',
        input.segmentsJson ?? '[]',
        nextHlc(deviceId),
        actor.id,
        recordingId,
      ],
    );
  } else {
    await db.runAsync(
      `UPDATE voice_recordings SET edited_transcript = ?, hlc = ?, updated_by = ? WHERE id = ?`,
      [input.editedTranscript, nextHlc(deviceId), actor.id, recordingId],
    );
  }
}

async function revokeConsentAndPurgeRecordingsNow(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  patientId: string,
): Promise<void> {
  requireRole(actor.role, 'voice_recordings');
  await db.withTransactionAsync(async () => {
    // Read first: withdrawing purges them by trigger, and each still needs its own clock value to sync.
    const purged = await db.getAllAsync<{ id: string }>("SELECT id FROM voice_recordings WHERE patient_id = ? AND status <> 'purged'", [patientId]);
    await db.runAsync('UPDATE recording_consents SET revoked_at = ?, hlc = ?, updated_by = ? WHERE patient_id = ? AND revoked_at IS NULL', [
      new Date().toISOString(), nextHlc(deviceId), actor.id, patientId,
    ]);
    for (const r of purged) {
      await db.runAsync(
        `UPDATE voice_recordings SET status = 'purged', audio_sha256 = '', audio_size_bytes = 0, encryption_nonce = '', audio_path = '', hlc = ?, updated_by = ? WHERE id = ?`,
        [nextHlc(deviceId), actor.id, r.id],
      );
    }
    await audit(db, actor, deviceId, 'consent_withdrawn', 'patients', patientId);
  });
}

async function createReminderNow(
  db: SQLite.SQLiteDatabase,
  actor: StaffMember,
  deviceId: string,
  patientId: string,
  dueAtIso: string,
  title: string,
): Promise<string> {
  requireRole(actor.role, 'appointments');
  const id = uuid();
  await db.runAsync(
    `INSERT INTO reminders (id, patient_id, due_at, title, status, hlc, updated_by)
     VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
    [id, patientId, dueAtIso, title.trim(), nextHlc(deviceId), actor.id],
  );
  return id;
}

const listeners = new Set<() => void>();

/** Called after every change, so an open screen never shows old data. */
export function onDataChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function dataChanged(): void {
  for (const l of listeners) l();
}

// Every write waits its turn (see withWriteLock).
function queued<A extends unknown[], R>(write: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args) => {
    const out = await withWriteLock(() => write(...args));
    dataChanged();
    return out;
  };
}

/** For what no screen lists: drafts, settings of this device, bookkeeping. */
function quiet<A extends unknown[], R>(write: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return (...args) => withWriteLock(() => write(...args));
}

export const createAppointment = queued(createAppointmentNow);
export const updateAppointmentStatus = queued(updateAppointmentStatusNow);
export const createPatient = queued(createPatientNow);
export const grantRecordingConsent = queued(grantRecordingConsentNow);
export const addFeeEntry = queued(addFeeEntryNow);
export const rescheduleAppointment = queued(rescheduleAppointmentNow);
export const updatePatient = queued(updatePatientNow);
export const saveVisit = queued(saveVisitNow);
export const amendPrescription = queued(amendPrescriptionNow);
export const closeReminder = queued(closeReminderNow);
export const saveStaff = queued(saveStaffNow);
export const saveClinicDetails = queued(saveClinicDetailsNow);
export const updatePatientHistory = queued(updatePatientHistoryNow);
export const updateVoiceTranscript = queued(updateVoiceTranscriptNow);
export const revokeConsentAndPurgeRecordings = queued(revokeConsentAndPurgeRecordingsNow);
export const createReminder = queued(createReminderNow);
export const setPatientArchived = queued(setPatientArchivedNow);
export const reverseFeeEntry = queued(reverseFeeEntryNow);
export const openVisit = queued(openVisitNow);
export const patchVisit = queued(patchVisitNow);
export const setFollowup = queued(setFollowupNow);
export const closeVisit = queued(closeVisitNow);
export const reopenVisit = queued(reopenVisitNow);
export const setVisitArchived = queued(setVisitArchivedNow);
export const issuePrescription = queued(issuePrescriptionNow);
export const setupClinic = queued(setupClinicNow);
export const resolveConflict = queued(resolveConflictNow);
export const fileRecording = queued(fileRecordingNow);
export const purgeRecording = queued(purgeRecordingNow);
export const setLocal = queued(setLocalNow);
export const signIn = quiet(signInNow);
export const storePinHash = quiet(storePinHashNow);
export const saveDraft = quiet(saveDraftNow);
export const startJournal = quiet(startJournalNow);
export const updateJournal = quiet(updateJournalNow);
export const dropJournal = quiet(dropJournalNow);
export const dropAudioTrash = quiet(dropAudioTrashNow);
