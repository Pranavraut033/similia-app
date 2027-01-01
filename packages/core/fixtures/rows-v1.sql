-- One invented row in every synced table of a version 1 database. Used by the upgrade tests of both apps.
INSERT INTO clinic_config (id, clinic_name, address, phone, doctor_reg_no, default_locale, auto_lock_minutes, hlc, updated_by) VALUES ('clinic1', 'Sample Clinic', '1 Test Road', '0000000001', 'REG-0', 'hi', 9, '1760000000001:0000:phone001', 'doc1');
INSERT INTO staff_members (id, name, role, reg_no, pin_hash, active, hlc, updated_by) VALUES
  ('doc1', 'Dr Sample', 'admin_doctor', 'REG-0', 'sha256$00$00', 1, '1760000000002:0000:phone001', 'doc1'),
  ('desk1', 'Desk Sample', 'receptionist', '', 'sha256$01$01', 0, '1760000000003:0000:phone001', 'doc1');
INSERT INTO patients (id, clinic_uid, full_name, phone, dob_or_age, sex, address, blood_group, allergies, medical_history, family_history, hlc, updated_by, deleted_at) VALUES
  ('p1', 'SIM-0001', 'मीरा Sample', '0000000002', '52', 'female', '2 Test Road', 'O+', 'dust', 'history', 'family', '1760000000004:0000:phone001', 'doc1', NULL),
  ('p2', 'SIM-0002', 'Ravi Example', '', '', 'male', '', '', '', '', '', '1760000000005:0000:phone001', 'doc1', '2026-01-02T00:00:00Z');
INSERT INTO recording_consents (id, patient_id, granted_by_name, consent_method, signature_svg, granted_at, staff_id, hlc, updated_by) VALUES ('c1', 'p1', 'Meera Sample', 'signed', '<svg/>', '2026-01-01T09:00:00Z', 'doc1', '1760000000006:0000:phone001', 'doc1');
INSERT INTO appointments (id, patient_id, staff_id, scheduled_at, duration_min, status, reason, notes, hlc, updated_by) VALUES ('a1', 'p1', 'doc1', '2026-01-01T09:00:00Z', 30, 'completed', 'sleep', 'note', '1760000000007:0000:phone001', 'doc1');
INSERT INTO visits (id, patient_id, appointment_id, doctor_id, visit_date, visit_type, chief_complaints, symptoms_json, progress_notes, next_followup_at, hlc, updated_by) VALUES ('v1', 'p1', 'a1', 'doc1', '2026-01-01', 'initial_case', 'Poor sleep', '{"generals":{"thirst":"small sips"}}', 'progress', '2026-01-15T00:00:00Z', '1760000000008:0000:phone001', 'doc1');
INSERT INTO voice_recordings (id, visit_id, patient_id, consent_id, language_hint, detected_language, duration_ms, audio_sha256, audio_size_bytes, encryption_nonce, raw_transcript, edited_transcript, segments_json, status, hlc, updated_by) VALUES ('r1', 'v1', 'p1', 'c1', 'hi', 'hi', 1200, 'aa', 10, '00', 'raw', 'edited', '[1]', 'ready', '1760000000009:0000:phone001', 'doc1');
INSERT INTO prescriptions (id, visit_id, patient_id, doctor_id, issued_at, notes, hlc, updated_by) VALUES
  ('rx2', 'v1', 'p1', 'doc1', '2026-01-02T10:00:00Z', '', '1760000000011:0000:phone001', 'doc1');
INSERT INTO prescriptions (id, visit_id, patient_id, doctor_id, issued_at, notes, amended_by_id, hlc, updated_by) VALUES
  ('rx1', 'v1', 'p1', 'doc1', '2026-01-01T10:00:00Z', 'note', 'rx2', '1760000000010:0000:phone001', 'doc1');
INSERT INTO prescription_items (id, prescription_id, remedy_name, remedy_id, potency, dose, frequency, duration_days, instructions, sort_order, hlc, updated_by) VALUES ('i1', 'rx1', 'Test remedy', NULL, '30C', '4 pills', 'BD', 7, 'before food', 1, '1760000000012:0000:phone001', 'doc1');
INSERT INTO fee_ledger (id, patient_id, visit_id, entry_type, amount_paise, payment_mode, reference_note, recorded_by, recorded_at, hlc, updated_by) VALUES
  ('f1', 'p1', 'v1', 'charge', 50050, 'none', '', 'doc1', '2026-01-01T10:00:00Z', '1760000000013:0000:phone001', 'doc1'),
  ('f2', 'p1', 'v1', 'payment', 20000, 'upi', 'ref', 'doc1', '2026-01-01T10:01:00Z', '1760000000014:0000:phone001', 'doc1');
INSERT INTO reminders (id, patient_id, visit_id, due_at, title, status, hlc, updated_by) VALUES ('m1', 'p1', 'v1', '2026-01-15T00:00:00Z', 'Follow-up', 'pending', '1760000000015:0000:phone001', 'doc1');
INSERT INTO edit_conflicts (id, table_name, row_id, field_name, losing_value, losing_hlc, losing_staff_id, hlc, updated_by) VALUES ('e1', 'visits', 'v1', 'progress_notes', 'the other text', '1760000000001:0000:phone001', 'doc1', '1760000000016:0000:phone001', 'doc1');
INSERT INTO audit_log (id, staff_id, device_id, action, entity_type, entity_id, at, meta_json, hlc, updated_by) VALUES ('l1', 'doc1', 'phone001', 'create', 'patient', 'p1', '2026-01-01T09:00:00Z', '{"a":1}', '1760000000017:0000:phone001', 'doc1');
INSERT INTO sync_peers (device_id, device_name, role, cert_sha256, token_hash, last_seen_at) VALUES ('d1', 'Old phone', 'doctor', 'cc', 'dd', '2026-01-01T09:00:00Z');
INSERT INTO schema_meta (key, value) VALUES ('kept', 'yes');
