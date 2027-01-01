-- v2: fields from the v2 spec. Additive only, so it upgrades a v1 database in place.
ALTER TABLE patients ADD COLUMN area TEXT NOT NULL DEFAULT '';
ALTER TABLE patients ADD COLUMN pincode TEXT NOT NULL DEFAULT '';
ALTER TABLE patients ADD COLUMN occupation TEXT NOT NULL DEFAULT '';
ALTER TABLE patients ADD COLUMN emergency_name TEXT NOT NULL DEFAULT '';
ALTER TABLE patients ADD COLUMN emergency_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE patients ADD COLUMN emergency_relation TEXT NOT NULL DEFAULT '';
ALTER TABLE patients ADD COLUMN past_treatment TEXT NOT NULL DEFAULT '';

ALTER TABLE visits ADD COLUMN female_complaint TEXT NOT NULL DEFAULT '';
ALTER TABLE visits ADD COLUMN during_acute TEXT NOT NULL DEFAULT '';
ALTER TABLE visits ADD COLUMN diagnosis TEXT NOT NULL DEFAULT '';
ALTER TABLE visits ADD COLUMN other_treatment TEXT NOT NULL DEFAULT '';

ALTER TABLE voice_recordings ADD COLUMN audio_path TEXT NOT NULL DEFAULT '';
ALTER TABLE recording_consents ADD COLUMN guardian_relation TEXT NOT NULL DEFAULT '';

-- The link sits on the new prescription: the old one is append-only and never changes.
ALTER TABLE prescriptions ADD COLUMN amends_id TEXT REFERENCES prescriptions(id);

CREATE TABLE IF NOT EXISTS appointment_changes (
  id TEXT PRIMARY KEY,
  appointment_id TEXT NOT NULL REFERENCES appointments(id),
  from_at TEXT NOT NULL,
  to_at TEXT NOT NULL,
  hlc TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TEXT
);
