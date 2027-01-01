export type Locale = 'en' | 'hi';
export type StaffRole = 'admin_doctor' | 'doctor' | 'receptionist';
export type SpeechLanguageHint = 'auto' | 'hi' | 'en' | 'gu' | 'mr' | 'mixed';
export type Sex = 'female' | 'male' | 'other';
export type ConsentMethod = 'verbal_logged' | 'signed';
export type AppointmentStatus =
  | 'scheduled'
  | 'checked_in'
  | 'in_consultation'
  | 'completed'
  | 'cancelled'
  | 'no_show';
export type VisitType = 'initial_case' | 'follow_up';
export type RecordingStatus = 'recorded' | 'transcribing' | 'ready' | 'failed' | 'purged';
export type FeeEntryType = 'charge' | 'payment' | 'waiver' | 'refund';
export type PaymentMode = 'cash' | 'upi' | 'card' | 'other' | 'none';
export type ReminderStatus = 'pending' | 'sent' | 'done' | 'dismissed';

export type SyncTableName =
  | 'clinic_config'
  | 'staff_members'
  | 'patients'
  | 'recording_consents'
  | 'appointments'
  | 'visits'
  | 'voice_recordings'
  | 'prescriptions'
  | 'prescription_items'
  | 'fee_ledger'
  | 'reminders'
  | 'edit_conflicts'
  | 'audit_log'
  | 'appointment_changes';

export interface SyncRowBase {
  id: string;
  hlc: string;
  updated_by: string;
  deleted_at: string | null;
}

export interface ClinicConfig extends SyncRowBase {
  clinic_name: string;
  address: string;
  phone: string;
  doctor_reg_no: string;
  currency: 'INR';
  default_locale: Locale;
  auto_lock_minutes: number;
}

export interface StaffMember extends SyncRowBase {
  name: string;
  role: StaffRole;
  reg_no: string;
  pin_hash: string;
  active: 0 | 1;
}

export interface Patient extends SyncRowBase {
  clinic_uid: string;
  full_name: string;
  phone: string;
  dob_or_age: string;
  sex: Sex;
  address: string;
  blood_group: string;
  allergies: string;
  medical_history: string;
  family_history: string;
  area: string;
  pincode: string;
  occupation: string;
  emergency_name: string;
  emergency_phone: string;
  emergency_relation: string;
  past_treatment: string;
}

export interface RecordingConsent extends SyncRowBase {
  patient_id: string;
  granted_by_name: string;
  consent_method: ConsentMethod;
  signature_svg: string;
  granted_at: string;
  revoked_at: string | null;
  staff_id: string;
  guardian_relation: string;
}

export interface Appointment extends SyncRowBase {
  patient_id: string;
  staff_id: string;
  scheduled_at: string;
  duration_min: number;
  status: AppointmentStatus;
  reason: string;
  notes: string;
}

export const GENERAL_FIELDS = ['hunger', 'appetite', 'craving', 'aversion', 'thirst', 'stool', 'urine', 'habit', 'sleep', 'dream', 'thermal'] as const;
export const EXAM_FIELDS = ['bp', 'pulse', 'height', 'weight', 'pallor', 'sclera', 'eyes', 'nose', 'mouth', 'tongue', 'skin', 'lymph_nodes', 'joints', 'chest', 'cvs', 'cns', 'per_abdomen'] as const;
export const SYMPTOM_NOTE_FIELDS = ['mind', 'particulars', 'modalities', 'desires_aversions'] as const;

/** One line on the case page, in the patient's words. Everything but the text is optional. */
export interface CaseLine {
  id: string;
  /** Empty for a marked moment nobody has written up yet. */
  text: string;
  recording_id?: string;
  /** Position in that recording. */
  at_ms?: number;
  marked?: boolean;
  since?: string;
  where?: string;
  feels_like?: string;
  better?: string;
  worse?: string;
  /** What the doctor filed it under: a key of the notes, generals or examination lists. */
  filed_under?: (typeof SYMPTOM_NOTE_FIELDS)[number] | (typeof GENERAL_FIELDS)[number] | (typeof EXAM_FIELDS)[number];
  /** On a follow-up: the line of an earlier visit this answers. Without `change` it was not asked. */
  follows_id?: string;
  change?: 'better' | 'same' | 'worse' | 'gone';
}

/** A repertory rubric the doctor put in the case. Text and book come from books.db, never typed by us. */
export interface CaseRubric {
  rubric_id: string;
  text: string;
  book: string;
}

export interface CustomField {
  group: 'complaints' | 'generals' | 'examination';
  title: string;
  value: string;
}

/** Stored as visits.symptoms_json. */
export interface VisitSymptoms {
  lines?: CaseLine[];
  rubrics?: CaseRubric[];
  notes?: Partial<Record<(typeof SYMPTOM_NOTE_FIELDS)[number], string>>;
  generals?: Partial<Record<(typeof GENERAL_FIELDS)[number], string>>;
  examination?: Partial<Record<(typeof EXAM_FIELDS)[number], string>>;
  custom?: CustomField[];
}

export interface Visit extends SyncRowBase {
  patient_id: string;
  appointment_id: string | null;
  doctor_id: string;
  visit_date: string;
  visit_type: VisitType;
  chief_complaints: string;
  symptoms_json: string;
  progress_notes: string;
  next_followup_at: string | null;
  female_complaint: string;
  during_acute: string;
  diagnosis: string;
  other_treatment: string;
  /** Null while the visit is open. A recording joins the patient's open visit. */
  closed_at: string | null;
}

export interface TranscriptSegment {
  start_ms: number;
  end_ms: number;
  text: string;
}

export interface VoiceRecording extends SyncRowBase {
  visit_id: string;
  patient_id: string;
  consent_id: string;
  language_hint: SpeechLanguageHint;
  detected_language: string;
  duration_ms: number;
  audio_sha256: string;
  audio_size_bytes: number;
  encryption_nonce: string;
  raw_transcript: string;
  edited_transcript: string;
  segments_json: string;
  status: RecordingStatus;
  /** Where the file is on this device. Never synced. */
  audio_path: string;
}

export interface Prescription extends SyncRowBase {
  visit_id: string;
  patient_id: string;
  doctor_id: string;
  issued_at: string;
  notes: string;
  amended_by_id: string | null;
  amends_id: string | null;
}

export interface PrescriptionItem extends SyncRowBase {
  prescription_id: string;
  remedy_name: string;
  remedy_id: string | null;
  potency: string;
  dose: string;
  frequency: string;
  duration_days: number;
  instructions: string;
  sort_order: number;
}

export interface FeeLedgerEntry extends SyncRowBase {
  patient_id: string;
  visit_id: string | null;
  entry_type: FeeEntryType;
  amount_paise: number;
  payment_mode: PaymentMode;
  reference_note: string;
  recorded_by: string;
  recorded_at: string;
  /** Set on an entry that cancels another: same type, same amount. */
  reverses_id: string | null;
}

export interface Reminder extends SyncRowBase {
  patient_id: string;
  visit_id: string | null;
  due_at: string;
  title: string;
  status: ReminderStatus;
}

export interface EditConflict extends SyncRowBase {
  table_name: string;
  row_id: string;
  field_name: string;
  losing_value: string;
  losing_hlc: string;
  losing_staff_id: string;
  resolved_at: string | null;
}

export interface PairingQrPayload {
  v: 2;
  host: string;
  port: number;
  certSha256: string;
  pairToken: string;
  /** Empty when the computer is new and will take over the phone's clinic. */
  clinicId: string;
  clinicName: string;
  expiresAt: number; // unix ms
}
