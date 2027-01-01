-- v3: what the alpha needs to sync, and to keep what is typed.

ALTER TABLE visits ADD COLUMN closed_at TEXT; -- null while the visit is open; recordings join the open one
-- An entry with reverses_id cancels that entry: same type, same amount.
ALTER TABLE fee_ledger ADD COLUMN reverses_id TEXT REFERENCES fee_ledger(id);

CREATE VIEW fee_balances AS
SELECT patient_id,
  SUM(CASE entry_type WHEN 'charge' THEN amount ELSE 0 END) AS charges_paise,
  SUM(CASE entry_type WHEN 'payment' THEN amount ELSE 0 END) AS payments_paise,
  SUM(CASE entry_type WHEN 'waiver' THEN amount ELSE 0 END) AS waivers_paise,
  SUM(CASE entry_type WHEN 'refund' THEN amount ELSE 0 END) AS refunds_paise,
  SUM(CASE WHEN entry_type IN ('charge', 'refund') THEN amount ELSE -amount END) AS pending_paise
FROM (
  SELECT patient_id, entry_type, CASE WHEN reverses_id IS NULL THEN amount_paise ELSE -amount_paise END AS amount
  FROM fee_ledger WHERE deleted_at IS NULL
) GROUP BY patient_id;

-- ---- on this device only, never synced ----

-- What is being typed, saved on every pause, so a lock or a crash loses nothing.
CREATE TABLE drafts (
  staff_id TEXT NOT NULL,
  draft_key TEXT NOT NULL, -- 'patient:new', 'visit:<visit id>', 'visit:new:<patient id>', 'rx:<patient id>'
  patient_id TEXT NOT NULL DEFAULT '',
  body_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (staff_id, draft_key)
);

-- Wrong PINs in a row. Kept on disk so restarting the app does not reset the delay.
CREATE TABLE login_attempts (
  staff_id TEXT PRIMARY KEY,
  failed INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT
);

-- Audio files whose recording was purged. The app deletes the file, then the row.
CREATE TABLE audio_trash (
  audio_sha256 TEXT PRIMARY KEY,
  audio_path TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL
);

CREATE TRIGGER voice_recordings_purged AFTER UPDATE OF status ON voice_recordings
WHEN NEW.status = 'purged' AND OLD.status <> 'purged' AND OLD.audio_sha256 <> ''
BEGIN
  INSERT INTO audio_trash (audio_sha256, audio_path, at)
  VALUES (OLD.audio_sha256, OLD.audio_path, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) ON CONFLICT DO NOTHING;
END;

-- Withdrawn consent purges every recording made under it, whichever device it arrives on, in either order.
CREATE TRIGGER consent_revoked AFTER UPDATE OF revoked_at ON recording_consents WHEN NEW.revoked_at IS NOT NULL
BEGIN
  UPDATE voice_recordings SET status = 'purged', audio_sha256 = '', audio_size_bytes = 0, encryption_nonce = '', audio_path = ''
  WHERE consent_id = NEW.id AND status <> 'purged';
END;
CREATE TRIGGER recording_without_consent AFTER INSERT ON voice_recordings
WHEN NEW.status <> 'purged' AND EXISTS (SELECT 1 FROM recording_consents WHERE id = NEW.consent_id AND revoked_at IS NOT NULL)
BEGIN
  UPDATE voice_recordings SET status = 'purged', audio_sha256 = '', audio_size_bytes = 0, encryption_nonce = '', audio_path = ''
  WHERE id = NEW.id;
END;

-- One line per synced row. The triggers below give it the next number on every write, by anyone.
-- On the computer that number is the receive number phones download by.
-- On a phone, seq > sent_seq means "not sent yet", and base_json is the row as last agreed.
CREATE TABLE sync_rows (
  table_name TEXT NOT NULL,
  row_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  sent_seq INTEGER NOT NULL DEFAULT 0,
  base_json TEXT,
  PRIMARY KEY (table_name, row_id)
);
CREATE INDEX idx_sync_rows_seq ON sync_rows(seq);

INSERT INTO sync_rows (table_name, row_id, seq)
  SELECT 'clinic_config', id, (SELECT COALESCE(MAX(seq), 0) FROM sync_rows) + ROW_NUMBER() OVER (ORDER BY rowid) FROM clinic_config;
CREATE TRIGGER sync_clinic_config_insert AFTER INSERT ON clinic_config BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('clinic_config', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;
CREATE TRIGGER sync_clinic_config_update AFTER UPDATE OF clinic_name, address, phone, doctor_reg_no, currency, default_locale, auto_lock_minutes, deleted_at, hlc, updated_by ON clinic_config BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('clinic_config', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;

INSERT INTO sync_rows (table_name, row_id, seq)
  SELECT 'staff_members', id, (SELECT COALESCE(MAX(seq), 0) FROM sync_rows) + ROW_NUMBER() OVER (ORDER BY rowid) FROM staff_members;
CREATE TRIGGER sync_staff_members_insert AFTER INSERT ON staff_members BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('staff_members', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;
CREATE TRIGGER sync_staff_members_update AFTER UPDATE OF name, role, reg_no, pin_hash, active, deleted_at, hlc, updated_by ON staff_members BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('staff_members', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;

INSERT INTO sync_rows (table_name, row_id, seq)
  SELECT 'patients', id, (SELECT COALESCE(MAX(seq), 0) FROM sync_rows) + ROW_NUMBER() OVER (ORDER BY rowid) FROM patients;
CREATE TRIGGER sync_patients_insert AFTER INSERT ON patients BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('patients', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;
CREATE TRIGGER sync_patients_update AFTER UPDATE OF clinic_uid, full_name, phone, dob_or_age, sex, address, blood_group, allergies, medical_history, family_history, area, pincode, occupation, emergency_name, emergency_phone, emergency_relation, past_treatment, deleted_at, hlc, updated_by ON patients BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('patients', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;

INSERT INTO sync_rows (table_name, row_id, seq)
  SELECT 'recording_consents', id, (SELECT COALESCE(MAX(seq), 0) FROM sync_rows) + ROW_NUMBER() OVER (ORDER BY rowid) FROM recording_consents;
CREATE TRIGGER sync_recording_consents_insert AFTER INSERT ON recording_consents BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('recording_consents', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;
CREATE TRIGGER sync_recording_consents_update AFTER UPDATE OF patient_id, granted_by_name, consent_method, signature_svg, granted_at, revoked_at, staff_id, guardian_relation, deleted_at, hlc, updated_by ON recording_consents BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('recording_consents', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;

INSERT INTO sync_rows (table_name, row_id, seq)
  SELECT 'appointments', id, (SELECT COALESCE(MAX(seq), 0) FROM sync_rows) + ROW_NUMBER() OVER (ORDER BY rowid) FROM appointments;
CREATE TRIGGER sync_appointments_insert AFTER INSERT ON appointments BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('appointments', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;
CREATE TRIGGER sync_appointments_update AFTER UPDATE OF patient_id, staff_id, scheduled_at, duration_min, status, reason, notes, deleted_at, hlc, updated_by ON appointments BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('appointments', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;

INSERT INTO sync_rows (table_name, row_id, seq)
  SELECT 'appointment_changes', id, (SELECT COALESCE(MAX(seq), 0) FROM sync_rows) + ROW_NUMBER() OVER (ORDER BY rowid) FROM appointment_changes;
CREATE TRIGGER sync_appointment_changes_insert AFTER INSERT ON appointment_changes BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('appointment_changes', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;
CREATE TRIGGER sync_appointment_changes_update AFTER UPDATE OF appointment_id, from_at, to_at, deleted_at, hlc, updated_by ON appointment_changes BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('appointment_changes', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;

INSERT INTO sync_rows (table_name, row_id, seq)
  SELECT 'visits', id, (SELECT COALESCE(MAX(seq), 0) FROM sync_rows) + ROW_NUMBER() OVER (ORDER BY rowid) FROM visits;
CREATE TRIGGER sync_visits_insert AFTER INSERT ON visits BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('visits', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;
CREATE TRIGGER sync_visits_update AFTER UPDATE OF patient_id, appointment_id, doctor_id, visit_date, visit_type, chief_complaints, symptoms_json, progress_notes, next_followup_at, female_complaint, during_acute, diagnosis, other_treatment, closed_at, deleted_at, hlc, updated_by ON visits BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('visits', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;

INSERT INTO sync_rows (table_name, row_id, seq)
  SELECT 'voice_recordings', id, (SELECT COALESCE(MAX(seq), 0) FROM sync_rows) + ROW_NUMBER() OVER (ORDER BY rowid) FROM voice_recordings;
CREATE TRIGGER sync_voice_recordings_insert AFTER INSERT ON voice_recordings BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('voice_recordings', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;
CREATE TRIGGER sync_voice_recordings_update AFTER UPDATE OF visit_id, patient_id, consent_id, language_hint, detected_language, duration_ms, audio_sha256, audio_size_bytes, encryption_nonce, raw_transcript, edited_transcript, segments_json, status, deleted_at, hlc, updated_by ON voice_recordings BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('voice_recordings', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;

INSERT INTO sync_rows (table_name, row_id, seq)
  SELECT 'prescriptions', id, (SELECT COALESCE(MAX(seq), 0) FROM sync_rows) + ROW_NUMBER() OVER (ORDER BY rowid) FROM prescriptions;
CREATE TRIGGER sync_prescriptions_insert AFTER INSERT ON prescriptions BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('prescriptions', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;
CREATE TRIGGER sync_prescriptions_update AFTER UPDATE OF visit_id, patient_id, doctor_id, issued_at, notes, amended_by_id, amends_id, deleted_at, hlc, updated_by ON prescriptions BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('prescriptions', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;

INSERT INTO sync_rows (table_name, row_id, seq)
  SELECT 'prescription_items', id, (SELECT COALESCE(MAX(seq), 0) FROM sync_rows) + ROW_NUMBER() OVER (ORDER BY rowid) FROM prescription_items;
CREATE TRIGGER sync_prescription_items_insert AFTER INSERT ON prescription_items BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('prescription_items', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;
CREATE TRIGGER sync_prescription_items_update AFTER UPDATE OF prescription_id, remedy_name, remedy_id, potency, dose, frequency, duration_days, instructions, sort_order, deleted_at, hlc, updated_by ON prescription_items BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('prescription_items', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;

INSERT INTO sync_rows (table_name, row_id, seq)
  SELECT 'fee_ledger', id, (SELECT COALESCE(MAX(seq), 0) FROM sync_rows) + ROW_NUMBER() OVER (ORDER BY rowid) FROM fee_ledger;
CREATE TRIGGER sync_fee_ledger_insert AFTER INSERT ON fee_ledger BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('fee_ledger', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;
CREATE TRIGGER sync_fee_ledger_update AFTER UPDATE OF patient_id, visit_id, entry_type, amount_paise, payment_mode, reference_note, recorded_by, recorded_at, reverses_id, deleted_at, hlc, updated_by ON fee_ledger BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('fee_ledger', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;

INSERT INTO sync_rows (table_name, row_id, seq)
  SELECT 'reminders', id, (SELECT COALESCE(MAX(seq), 0) FROM sync_rows) + ROW_NUMBER() OVER (ORDER BY rowid) FROM reminders;
CREATE TRIGGER sync_reminders_insert AFTER INSERT ON reminders BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('reminders', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;
CREATE TRIGGER sync_reminders_update AFTER UPDATE OF patient_id, visit_id, due_at, title, status, deleted_at, hlc, updated_by ON reminders BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('reminders', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;

INSERT INTO sync_rows (table_name, row_id, seq)
  SELECT 'edit_conflicts', id, (SELECT COALESCE(MAX(seq), 0) FROM sync_rows) + ROW_NUMBER() OVER (ORDER BY rowid) FROM edit_conflicts;
CREATE TRIGGER sync_edit_conflicts_insert AFTER INSERT ON edit_conflicts BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('edit_conflicts', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;
CREATE TRIGGER sync_edit_conflicts_update AFTER UPDATE OF table_name, row_id, field_name, losing_value, losing_hlc, losing_staff_id, resolved_at, deleted_at, hlc, updated_by ON edit_conflicts BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('edit_conflicts', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;

INSERT INTO sync_rows (table_name, row_id, seq)
  SELECT 'audit_log', id, (SELECT COALESCE(MAX(seq), 0) FROM sync_rows) + ROW_NUMBER() OVER (ORDER BY rowid) FROM audit_log;
CREATE TRIGGER sync_audit_log_insert AFTER INSERT ON audit_log BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('audit_log', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;
CREATE TRIGGER sync_audit_log_update AFTER UPDATE OF staff_id, device_id, action, entity_type, entity_id, at, meta_json, deleted_at, hlc, updated_by ON audit_log BEGIN
  INSERT INTO sync_rows (table_name, row_id, seq)
  VALUES ('audit_log', NEW.id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sync_rows))
  ON CONFLICT (table_name, row_id) DO UPDATE SET seq = excluded.seq;
END;
