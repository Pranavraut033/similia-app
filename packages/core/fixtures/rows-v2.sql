-- What version 2 added, on top of rows-v1.sql.
UPDATE patients SET area = 'Test Nagar', pincode = '000001', occupation = 'teacher', emergency_name = 'Asha Sample', emergency_phone = '0000000003', emergency_relation = 'sister', past_treatment = 'none' WHERE id = 'p1';
UPDATE visits SET female_complaint = 'fc', during_acute = 'da', diagnosis = 'dx', other_treatment = 'ot' WHERE id = 'v1';
UPDATE voice_recordings SET audio_path = 'audio/2026-01-01.sima' WHERE id = 'r1';
UPDATE recording_consents SET guardian_relation = 'mother' WHERE id = 'c1';
INSERT INTO prescriptions (id, visit_id, patient_id, doctor_id, issued_at, notes, amends_id, hlc, updated_by) VALUES ('rx3', 'v1', 'p1', 'doc1', '2026-01-03T10:00:00Z', '', 'rx2', '1760000000018:0000:phone001', 'doc1');
INSERT INTO appointment_changes (id, appointment_id, from_at, to_at, hlc, updated_by) VALUES ('ch1', 'a1', '2026-01-01T08:00:00Z', '2026-01-01T09:00:00Z', '1760000000019:0000:phone001', 'doc1');
