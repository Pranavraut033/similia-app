-- Similia Shared SQLCipher Schema (v1)
-- Identical on Mobile (expo-sqlite SQLCipher) and Desktop (rusqlite SQLCipher).
-- Every synced table carries id (UUIDv7), hlc, updated_by, and deleted_at (tombstone).

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clinic_config (
  id TEXT PRIMARY KEY,
  clinic_name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  doctor_reg_no TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'INR',
  default_locale TEXT NOT NULL DEFAULT 'en' CHECK (default_locale IN ('en', 'hi')),
  auto_lock_minutes INTEGER NOT NULL DEFAULT 5 CHECK (auto_lock_minutes >= 1 AND auto_lock_minutes <= 60),
  hlc TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS staff_members (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin_doctor', 'doctor', 'receptionist')),
  reg_no TEXT NOT NULL DEFAULT '',
  pin_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  hlc TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS patients (
  id TEXT PRIMARY KEY,
  clinic_uid TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  dob_or_age TEXT NOT NULL DEFAULT '',
  sex TEXT NOT NULL DEFAULT 'other' CHECK (sex IN ('female', 'male', 'other')),
  address TEXT NOT NULL DEFAULT '',
  blood_group TEXT NOT NULL DEFAULT '',
  allergies TEXT NOT NULL DEFAULT '',
  medical_history TEXT NOT NULL DEFAULT '',
  family_history TEXT NOT NULL DEFAULT '',
  hlc TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_patients_name ON patients(full_name);
CREATE INDEX IF NOT EXISTS idx_patients_phone ON patients(phone);

CREATE TABLE IF NOT EXISTS recording_consents (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  granted_by_name TEXT NOT NULL,
  consent_method TEXT NOT NULL CHECK (consent_method IN ('verbal_logged', 'signed')),
  signature_svg TEXT NOT NULL DEFAULT '',
  granted_at TEXT NOT NULL,
  revoked_at TEXT,
  staff_id TEXT NOT NULL REFERENCES staff_members(id),
  hlc TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_consents_patient ON recording_consents(patient_id);

CREATE TABLE IF NOT EXISTS appointments (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  staff_id TEXT NOT NULL REFERENCES staff_members(id),
  scheduled_at TEXT NOT NULL,
  duration_min INTEGER NOT NULL DEFAULT 20 CHECK (duration_min >= 5 AND duration_min <= 240),
  status TEXT NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled', 'checked_in', 'in_consultation', 'completed', 'cancelled', 'no_show')),
  reason TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  hlc TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_appointments_scheduled ON appointments(scheduled_at);
CREATE INDEX IF NOT EXISTS idx_appointments_patient ON appointments(patient_id);

CREATE TABLE IF NOT EXISTS visits (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  appointment_id TEXT REFERENCES appointments(id),
  doctor_id TEXT NOT NULL REFERENCES staff_members(id),
  visit_date TEXT NOT NULL,
  visit_type TEXT NOT NULL DEFAULT 'follow_up' CHECK (visit_type IN ('initial_case', 'follow_up')),
  chief_complaints TEXT NOT NULL DEFAULT '',
  symptoms_json TEXT NOT NULL DEFAULT '{}',
  progress_notes TEXT NOT NULL DEFAULT '',
  next_followup_at TEXT,
  hlc TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_visits_patient_date ON visits(patient_id, visit_date DESC);

CREATE TABLE IF NOT EXISTS voice_recordings (
  id TEXT PRIMARY KEY,
  visit_id TEXT NOT NULL REFERENCES visits(id),
  patient_id TEXT NOT NULL REFERENCES patients(id),
  consent_id TEXT NOT NULL REFERENCES recording_consents(id),
  language_hint TEXT NOT NULL DEFAULT 'auto' CHECK (language_hint IN ('auto', 'hi', 'en', 'gu', 'mr', 'mixed')),
  detected_language TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  audio_sha256 TEXT NOT NULL DEFAULT '',
  audio_size_bytes INTEGER NOT NULL DEFAULT 0 CHECK (audio_size_bytes >= 0),
  encryption_nonce TEXT NOT NULL DEFAULT '',
  raw_transcript TEXT NOT NULL DEFAULT '',
  edited_transcript TEXT NOT NULL DEFAULT '',
  segments_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'recorded'
    CHECK (status IN ('recorded', 'transcribing', 'ready', 'failed', 'purged')),
  hlc TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_recordings_visit ON voice_recordings(visit_id);
CREATE INDEX IF NOT EXISTS idx_recordings_sha ON voice_recordings(audio_sha256);

-- Append-only: amending creates a new prescription linked via amended_by_id
CREATE TABLE IF NOT EXISTS prescriptions (
  id TEXT PRIMARY KEY,
  visit_id TEXT NOT NULL REFERENCES visits(id),
  patient_id TEXT NOT NULL REFERENCES patients(id),
  doctor_id TEXT NOT NULL REFERENCES staff_members(id),
  issued_at TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  amended_by_id TEXT REFERENCES prescriptions(id),
  hlc TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_prescriptions_patient ON prescriptions(patient_id, issued_at DESC);

CREATE TABLE IF NOT EXISTS prescription_items (
  id TEXT PRIMARY KEY,
  prescription_id TEXT NOT NULL REFERENCES prescriptions(id),
  remedy_name TEXT NOT NULL,
  remedy_id TEXT,
  potency TEXT NOT NULL,
  dose TEXT NOT NULL DEFAULT '',
  frequency TEXT NOT NULL DEFAULT '',
  duration_days INTEGER NOT NULL DEFAULT 0 CHECK (duration_days >= 0 AND duration_days <= 999), -- 0: none written
  instructions TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  hlc TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_rx_items_rx ON prescription_items(prescription_id, sort_order);

-- Append-only money ledger: always store integer paise (₹500.00 = 50000).
CREATE TABLE IF NOT EXISTS fee_ledger (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  visit_id TEXT REFERENCES visits(id),
  entry_type TEXT NOT NULL CHECK (entry_type IN ('charge', 'payment', 'waiver', 'refund')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  payment_mode TEXT NOT NULL DEFAULT 'none' CHECK (payment_mode IN ('cash', 'upi', 'card', 'other', 'none')), -- none: charges and waivers
  reference_note TEXT NOT NULL DEFAULT '',
  recorded_by TEXT NOT NULL REFERENCES staff_members(id),
  recorded_at TEXT NOT NULL,
  hlc TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_fee_ledger_patient ON fee_ledger(patient_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  visit_id TEXT REFERENCES visits(id),
  due_at TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'done', 'dismissed')),
  hlc TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(status, due_at);

-- Preserves losing concurrent edits on clinical notes and voice transcripts
CREATE TABLE IF NOT EXISTS edit_conflicts (
  id TEXT PRIMARY KEY,
  table_name TEXT NOT NULL,
  row_id TEXT NOT NULL,
  field_name TEXT NOT NULL,
  losing_value TEXT NOT NULL,
  losing_hlc TEXT NOT NULL,
  losing_staff_id TEXT NOT NULL,
  resolved_at TEXT,
  hlc TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TEXT
);

-- Hub-managed paired devices (local to sync hub / peer record)
CREATE TABLE IF NOT EXISTS sync_peers (
  device_id TEXT PRIMARY KEY,
  device_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin_doctor', 'doctor', 'receptionist')),
  cert_sha256 TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  last_sync_hlc TEXT NOT NULL DEFAULT '',
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT
);

-- Append-only security & privacy audit trail
CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  staff_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  at TEXT NOT NULL,
  meta_json TEXT NOT NULL DEFAULT '{}',
  hlc TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at DESC);
