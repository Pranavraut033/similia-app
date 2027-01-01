import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import {
  buildRxItem,
  compareHlc,
  computeFeeBalance,
  createHlc,
  formatInr,
  parsePairingQr,
  parseRupeesToPaise,
  receiveHlc,
  renderPrescriptionHtml,
  tickHlc,
  canAccess,
  canScanPairingCode,
  type FeeLedgerEntry,
} from '../src/index.ts';

describe('schema.sql', () => {
  it('applies cleanly in SQLite and enforces consent FK on voice_recordings', () => {
    const sql = readFileSync(new URL('../src/schema.sql', import.meta.url), 'utf8');
    const db = new DatabaseSync(':memory:');
    db.exec(sql);
    db.exec('PRAGMA foreign_keys = ON;');

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[];
    const names = new Set(tables.map((t) => t.name));
    for (const required of [
      'clinic_config',
      'staff_members',
      'patients',
      'recording_consents',
      'appointments',
      'visits',
      'voice_recordings',
      'prescriptions',
      'prescription_items',
      'fee_ledger',
      'reminders',
      'edit_conflicts',
      'sync_peers',
      'audit_log',
    ]) {
      assert.ok(names.has(required), `missing table ${required}`);
    }

    assert.throws(() => {
      db.prepare(
        `INSERT INTO voice_recordings (id, visit_id, patient_id, consent_id, hlc, updated_by)
         VALUES ('r1', 'v1', 'p1', 'missing-consent', '1700000000000:0000:dev00001', 's1')`,
      ).run();
    });
  });
});

describe('HLC clock', () => {
  it('ticks monotonically and handles receive skew guard', () => {
    const base = 1_760_000_000_000;
    const h1 = createHlc('phone-a', base);
    const h2 = tickHlc(h1, 'phone-a', base);
    const h3 = receiveHlc(h2, createHlc('desk-1', base + 5_000), 'phone-a', base);

    assert.equal(compareHlc(h1, h2), -1);
    assert.equal(compareHlc(h2, h3), -1);

    assert.throws(() => {
      receiveHlc(h3, createHlc('bad-dev', base + 120_000), 'phone-a', base);
    }, /skew/i);
  });
});

describe('RBAC, money & QR validation', () => {
  it('a device the admin cannot sign in on can still be paired again', () => {
    assert.equal(canScanPairingCode('doctor', 'doctor'), true);
    assert.equal(canScanPairingCode('receptionist', 'receptionist'), true);
    assert.equal(canScanPairingCode('admin_doctor', null), true);
    // On the admin's own device, and on one that is not paired, it stays the admin's.
    assert.equal(canScanPairingCode('doctor', 'admin_doctor'), false);
    assert.equal(canScanPairingCode('receptionist', null), false);
  });

  it('blocks receptionist from voice recordings and clinical history', () => {
    assert.equal(canAccess('receptionist', 'appointments'), true);
    assert.equal(canAccess('receptionist', 'fees'), true);
    assert.equal(canAccess('receptionist', 'patients_demographics'), true);
    assert.equal(canAccess('receptionist', 'voice_recordings'), false);
    assert.equal(canAccess('receptionist', 'visits_clinical'), false);
    assert.equal(canAccess('receptionist', 'patients_clinical_history'), false);
    assert.equal(canAccess('receptionist', 'backup_export'), false);
    assert.equal(canAccess('admin_doctor', 'backup_export'), true);
  });

  it('calculates fee ledger accurately using integer paise', () => {
    const base = {
      patient_id: 'p1',
      visit_id: 'v1',
      payment_mode: 'cash' as const,
      reference_note: '',
      recorded_by: 's1',
      recorded_at: '2026-12-30T10:00:00Z',
      hlc: '1760000000001:0000:phone001',
      updated_by: 's1',
      reverses_id: null,
      deleted_at: null,
    };
    const balance = computeFeeBalance([
      { ...base, id: '1', entry_type: 'charge', amount_paise: parseRupeesToPaise('750.50') },
      { ...base, id: '2', entry_type: 'payment', amount_paise: parseRupeesToPaise('500') },
      { ...base, id: '3', entry_type: 'waiver', amount_paise: parseRupeesToPaise('50.50') },
    ]);
    assert.equal(balance.pendingPaise, 20000);
    assert.equal(formatInr(balance.pendingPaise), '₹200');
    assert.equal(formatInr(75050), '₹750.50');
  });

  it('validates pairing QR payloads and rejects expired codes', () => {
    const valid = JSON.stringify({
      v: 2,
      host: '192.168.1.42',
      port: 47821,
      certSha256: 'a'.repeat(64),
      pairToken: 't'.repeat(32),
      clinicId: 'clinic-1',
      clinicName: 'Seva Homeo',
      expiresAt: 10_000,
    });
    const parsed = parsePairingQr(valid, 5_000);
    assert.equal(parsed.host, '192.168.1.42');
    assert.throws(() => parsePairingQr(valid, 15_000), /expired/i);
  });
});

describe('PDF escaping', () => {
  it('escapes HTML injection inside prescription PDF rendering (EN + HI)', () => {
    const html = renderPrescriptionHtml(
      {
        clinic: { clinic_name: 'A <script>alert(1)</script> Clinic', address: 'Pune', phone: '', doctor_reg_no: 'BHMS-1' },
        doctor: { name: 'Dr. Meera', reg_no: 'BHMS-1' },
        patient: { clinic_uid: 'SIM-0001', full_name: 'Ramesh & Co', dob_or_age: '42', sex: 'male', allergies: '' },
        visit: { visit_date: '2026-12-30', next_followup_at: '2027-01-13' },
        prescription: { id: 'rx-1', issued_at: '2026-12-30T10:00:00Z', notes: 'Avoid coffee', replaced: 0 },
        items: [
          {
            remedy_name: 'Arsenicum album',
            potency: '200C',
            dose: '4 pills',
            frequency: 'BD',
            duration_days: 7,
            instructions: 'Before food',
          },
        ],
      },
      'hi',
    );
    assert.ok(!html.includes('<script>'));
    assert.ok(html.includes('&lt;script&gt;'));
    assert.ok(html.includes('औषधि'));
    assert.ok(html.includes('Arsenicum album'));
  });
});

describe('prescription page', () => {
  const page = (replaced: boolean | number) => renderPrescriptionHtml({
    clinic: { clinic_name: 'Sample', address: 'Pune', phone: '', doctor_reg_no: 'X-1' }, doctor: { name: 'Dr. Sample', reg_no: '' },
    patient: { clinic_uid: 'SIM-1', full_name: 'Ravi Example', dob_or_age: '41', sex: 'male', allergies: '' },
    visit: { visit_date: '', next_followup_at: '2027-01-08T19:00:00.000Z' }, items: [],
    prescription: { id: 'rx-1', issued_at: '2026-12-31T20:00:00.000Z', notes: '', replaced },
  });

  it('prints the clinic’s own dates, not the UTC ones', () => {
    const before = process.env.TZ;
    process.env.TZ = 'Asia/Kolkata';
    try {
      assert.match(page(0), /2027-01-01[^]*2027-01-09/);
      assert.ok(!page(0).includes('2026-12-31'));
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  it('says when a newer prescription took its place', () => {
    assert.ok(page(1).includes('Replaced by a newer prescription'));
    assert.ok(!page(0).includes('Replaced by'));
  });
});

describe('prescription draft', () => {
  const blank = { remedy: '', remedyId: null, potency: '', dose: '', frequency: '', days: '', instructions: '' };

  it('never invents a remedy, potency or dose', () => {
    assert.deepStrictEqual(buildRxItem(blank), { item: null, missing: ['remedy', 'potency', 'dose', 'frequency'] });
    assert.strictEqual(buildRxItem({ ...blank, remedy: 'Sulphur', potency: '30C', frequency: 'BD' }).item, null);
  });

  it('keeps only what was typed', () => {
    const typed = { ...blank, remedy: ' Sulphur ', potency: '30C', dose: '4 pills', frequency: 'BD' };
    assert.deepStrictEqual(buildRxItem(typed).item, {
      remedy_name: 'Sulphur',
      remedy_id: null,
      potency: '30C',
      dose: '4 pills',
      frequency: 'BD',
      duration_days: 0,
      instructions: '',
    });
    assert.strictEqual(buildRxItem({ ...typed, days: '0' }).item, null);
    assert.strictEqual(buildRxItem({ ...typed, days: '14' }).item?.duration_days, 14);
  });
});
