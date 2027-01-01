import assert from 'node:assert/strict';
import { createHash, pbkdf2Sync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  BASELINE_SQL,
  MIGRATION_SQL,
  SCHEMA_VERSION,
  SYNCED_TABLES,
  SYNC_ERROR_CODES,
  UI_STRINGS,
  computeFeeBalance,
  fill,
  hashPin,
  looksLikeSamePatient,
  buildRxItem,
  parsePatientLine,
  parseRxLine,
  pinDelaySeconds,
  pinNeedsRehash,
  verifyPin,
  type FeeLedgerEntry,
} from '../src/index.ts';
import { openDb } from './node-db.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

describe('upgrade to version 3', () => {
  for (const from of [1, 2]) {
    it(`keeps every row and value of a version ${from} database`, async () => {
      const { raw, migrate } = openDb();
      raw.exec(BASELINE_SQL);
      if (from === 2) raw.exec(`${MIGRATION_SQL[2]}; PRAGMA user_version = 2;`);
      raw.exec(fixture('rows-v1.sql'));
      if (from === 2) raw.exec(fixture('rows-v2.sql'));
      const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((t) => t.name);
      const before = tables.map((t) => raw.prepare(`SELECT * FROM ${t} ORDER BY 1`).all() as Record<string, unknown>[]);
      assert.ok(before.every((rows) => rows.length > 0), 'every table has a row to lose');

      await migrate();
      await migrate();

      assert.equal(raw.prepare('PRAGMA user_version').get()!.user_version, SCHEMA_VERSION);
      tables.forEach((t, i) => {
        const cols = Object.keys(before[i]![0]!);
        assert.deepEqual(raw.prepare(`SELECT ${cols.join(', ')} FROM ${t} ORDER BY 1`).all(), before[i], t);
      });
      assert.deepEqual(raw.prepare('PRAGMA foreign_key_check').all(), []);
      // Every old row waits to be sent, under a number of its own.
      const n = raw.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT seq) AS seqs, MIN(seq > sent_seq) AS unsent FROM sync_rows').get()!;
      const rows = SYNCED_TABLES.reduce((sum, t) => sum + Number(raw.prepare(`SELECT COUNT(*) AS n FROM ${t.name}`).get()!.n), 0);
      assert.deepEqual({ ...n }, { n: rows, seqs: rows, unsent: 1 });
    });
  }
});

describe('synced tables', () => {
  it('names every column, and the triggers watch exactly the synced ones', async () => {
    const { raw, migrate } = openDb();
    await migrate();
    for (const t of SYNCED_TABLES) {
      const real = (raw.prepare(`PRAGMA table_info(${t.name})`).all() as { name: string }[]).map((c) => c.name);
      const always = ['id', 'hlc', 'updated_by'];
      assert.deepEqual([...always, ...t.columns, ...t.local].sort(), real.sort(), t.name);
      const sql = String(raw.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(`sync_${t.name}_update`)!.sql);
      const watched = /UPDATE OF (.*?) ON/.exec(sql)![1]!.split(', ');
      assert.deepEqual(watched.sort(), [...t.columns, 'hlc', 'updated_by'].sort(), t.name);
      assert.ok([...t.clinical, ...t.keepBoth].every((c) => t.columns.includes(c)), t.name);
    }
  });

  it('come after every table they point at', async () => {
    const { raw, migrate } = openDb();
    await migrate();
    const order = SYNCED_TABLES.map((t) => t.name as string);
    for (const t of order) {
      for (const fk of raw.prepare(`PRAGMA foreign_key_list(${t})`).all() as { table: string }[]) {
        assert.ok(order.indexOf(fk.table) <= order.indexOf(t), `${t} before ${fk.table}`);
      }
    }
  });
});

describe('consent', () => {
  it('purges recordings when it is withdrawn, and any that arrive later', async () => {
    const { raw, migrate } = openDb();
    raw.exec(BASELINE_SQL);
    raw.exec(fixture('rows-v1.sql'));
    await migrate();
    raw.exec("UPDATE recording_consents SET revoked_at = '2026-01-02T00:00:00Z' WHERE id = 'c1'");
    raw.exec("INSERT INTO voice_recordings (id, visit_id, patient_id, consent_id, audio_sha256, hlc, updated_by) VALUES ('r2', 'v1', 'p1', 'c1', 'bb', '1', 'doc1')");
    assert.deepEqual(raw.prepare('SELECT status, audio_sha256 AS sha FROM voice_recordings ORDER BY id').all().map((r) => ({ ...r })), [
      { status: 'purged', sha: '' },
      { status: 'purged', sha: '' },
    ]);
    assert.deepEqual(raw.prepare('SELECT audio_sha256 AS sha FROM audio_trash ORDER BY 1').all().map((r) => r.sha), ['aa', 'bb']);
  });
});

describe('fees', () => {
  it('a reversed payment is owed again, in the view and in the code', async () => {
    const { raw, migrate } = openDb();
    raw.exec(BASELINE_SQL);
    raw.exec(fixture('rows-v1.sql'));
    await migrate();
    raw.exec("INSERT INTO fee_ledger (id, patient_id, entry_type, amount_paise, payment_mode, recorded_by, recorded_at, reverses_id, hlc, updated_by) VALUES ('f3', 'p1', 'payment', 20000, 'upi', 'doc1', 'x', 'f2', '1', 'doc1')");
    const view = raw.prepare('SELECT * FROM fee_balances').get()!;
    const code = computeFeeBalance(raw.prepare('SELECT * FROM fee_ledger').all() as unknown as FeeLedgerEntry[]);
    assert.deepEqual([view.charges_paise, view.payments_paise, view.pending_paise], [50050, 0, 50050]);
    assert.deepEqual([code.totalChargesPaise, code.totalPaymentsPaise, code.pendingPaise], [50050, 0, 50050]);
  });
});

describe('PINs', () => {
  const crypto = {
    pbkdf2: async (secret: string, salt: string, n: number) => pbkdf2Sync(secret, Buffer.from(salt, 'hex'), n, 32, 'sha256').toString('hex'),
    sha256: async (text: string) => createHash('sha256').update(text).digest('hex'),
  };

  it('agree with the shared examples', async () => {
    for (const c of JSON.parse(fixture('pins.json')) as { pin: string; stored: string; ok: boolean }[]) {
      assert.equal(await verifyPin(c.pin, c.stored, crypto), c.ok, c.stored);
    }
    const fresh = await hashPin('2580', 'ab'.repeat(16), crypto);
    assert.ok(await verifyPin('2580', fresh, crypto));
    assert.deepEqual([pinNeedsRehash(fresh), pinNeedsRehash('sha256$a$b')], [false, true]);
  });

  it('slow down after five wrong ones', () => {
    assert.deepEqual([4, 5, 6, 30].map(pinDelaySeconds), [0, 30, 60, 900]);
  });
});

describe('one-line entry', () => {
  it('reads a patient, and leaves what it is not sure of open', () => {
    assert.deepEqual(parsePatientLine('Ravi Example 41 m'), { full_name: 'Ravi Example', age: '41', sex: 'male', phone: null });
    assert.deepEqual(parsePatientLine('Meera Sample 52F'), { full_name: 'Meera Sample', age: '52', sex: 'female', phone: null });
    assert.deepEqual(parsePatientLine('Ravi'), { full_name: 'Ravi', age: null, sex: null, phone: null });
    assert.deepEqual(parsePatientLine('मीरा'), { full_name: 'मीरा', age: null, sex: null, phone: null });
    for (const line of ['Ravi Example 41 m 98765 43210', 'Ravi Example 98765 43210 41 m'])
      assert.deepEqual(parsePatientLine(line), { full_name: 'Ravi Example', age: '41', sex: 'male', phone: '98765 43210' });
    assert.equal(parsePatientLine('Ravi Example 41 m +91 9876543210').phone, '+91 9876543210');
    assert.equal(parsePatientLine('Ravi Example 41 m 12345').phone, null);
  });

  it('reads a prescription without guessing', () => {
    const { remedy, potency, dose, frequency, days } = parseRxLine('Lyc 200 4 globules night 7 days');
    assert.deepEqual([remedy, potency, dose, frequency, days], ['Lyc', '200', '4 globules', 'night', '7']);
    const bare = parseRxLine('Lyc');
    assert.deepEqual([bare.remedy, bare.potency, bare.dose, bare.frequency, bare.days], ['Lyc', '', '', '', '']);
  });

  const rx = (l: string) => { const d = parseRxLine(l); return [d.remedy, d.potency, d.dose, d.frequency, d.days, d.instructions]; };

  it('reads how often whole, never "daily" out of "twice daily"', () => {
    assert.deepEqual(rx('Lyc 200 4 pills twice daily 5 days'), ['Lyc', '200', '4 pills', 'twice daily', '5', '']);
    assert.deepEqual(rx('Lyc 30 4 pills 3 times a day for 7 days before food'), ['Lyc', '30', '4 pills', '3 times a day', '7', 'before food']);
    assert.deepEqual(rx('Lyc 200, 2 drops, every 2 hours, 1 day'), ['Lyc', '200', '2 drops', 'every 2 hours', '1', '']);
    assert.deepEqual(rx('Lyc 1M 1 dose alternate days 10 days'), ['Lyc', '1M', '1 dose', 'alternate days', '10', '']);
    assert.deepEqual(rx('Lyc 200 4 pills once weekly night 30 days'), ['Lyc', '200', '4 pills', 'once weekly night', '30', '']);
    assert.deepEqual(rx('Nat mur 200 1 dose every 3 days'), ['Nat mur', '200', '1 dose', 'every 3 days', '', '']);
    for (const often of ['daily twice', 'weekly twice', 'morning and night', 'daily at night', 'once in the morning', 'once monthly', '2 to 3 times daily', 'every other night', 'every 2-3 hours', 'thrice daily', 'Three times a week', 'BD', 'at night'])
      assert.deepEqual(rx(`Lyc 200 4 pills ${often} x 7 days, after food, warm water`), ['Lyc', '200', '4 pills', often, '7', 'after food, warm water'], often);
    assert.equal(parseRxLine('Lyc 200 4 pills twice daily 5 days night').frequency, 'twice daily, night');
    assert.deepEqual(rx('Lyc LM 1 5 drops daily'), ['Lyc', 'LM 1', '5 drops', 'daily', '', '']);
    assert.deepEqual(rx('Lyc 3x 4 pills daily'), ['Lyc', '3x', '4 pills', 'daily', '', '']);
  });

  it('asks how often when only part of it was understood', () => {
    for (const often of ['3x daily', '3 daily', 'three daily', 'daily 3x', 'every sunday night', 'once yearly', 'twice hourly', 'not daily']) {
      const d = parseRxLine(`Lyc 200 4 pills ${often}`);
      assert.deepEqual([d.potency, d.frequency, d.instructions], ['200', '', often]);
      assert.deepEqual(buildRxItem(d).missing, ['frequency']);
    }
    // The potency was forgotten: 3x is not one.
    assert.deepEqual(rx('Lyc 4 pills 3x daily'), ['Lyc', '', '4 pills', '', '', '3x daily']);
  });

  it('takes no number out of a range or a wait', () => {
    assert.deepEqual(rx('Lyc 200 2 to 3 pills night'), ['Lyc', '200', '', 'night', '', '2 to 3 pills']);
    assert.deepEqual(rx('Lyc 200 4 pills first 3 days twice daily then once daily'), ['Lyc', '200', '4 pills', '', '', 'first 3 days twice daily then once daily']);
    assert.deepEqual(rx('Lyc 200 1 dose stat repeat after 3 days'), ['Lyc', '200', '1 dose', 'stat', '', 'repeat after 3 days']);
  });

  it('asks about a likely duplicate only when the phone does not rule it out', () => {
    const a = { full_name: 'Meera  Sample', phone: '+91 00000 00001' };
    assert.ok(looksLikeSamePatient(a, { full_name: 'meera sample', phone: '0000000001' }));
    assert.ok(looksLikeSamePatient(a, { full_name: 'meera sample', phone: '' }));
    assert.ok(!looksLikeSamePatient(a, { full_name: 'meera sample', phone: '0000000009' }));
  });
});

describe('strings', () => {
  it('have the same keys and the same blanks in both languages', () => {
    const walk = (en: unknown, hi: unknown, path: string) => {
      if (typeof en === 'string') {
        assert.equal(typeof hi, 'string', path);
        const blanks = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
        assert.deepEqual(blanks(hi as string), blanks(en), path);
        assert.ok((hi as string).trim(), path);
        return;
      }
      assert.deepEqual(Object.keys(hi as object).sort(), Object.keys(en as object).sort(), path);
      for (const k of Object.keys(en as object)) walk((en as Record<string, unknown>)[k], (hi as Record<string, unknown>)[k], `${path}.${k}`);
    };
    walk(UI_STRINGS.en, UI_STRINGS.hi, 'strings');
    assert.deepEqual(Object.keys(UI_STRINGS.en.syncErrors).sort(), [...SYNC_ERROR_CODES].sort());
    assert.equal(fill('{n} of {n}', { n: 3 }), '3 of 3');
    assert.deepEqual([0, 1, 2].map((n) => fill(UI_STRINGS.en.common.minutesAgo, { n })), ['0 minutes ago', '1 minute ago', '2 minutes ago']);
  });
});
