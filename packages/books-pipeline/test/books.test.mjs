import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DB_PATH = join(ROOT, 'dist', 'books.db');
const MANIFEST_PATH = join(ROOT, 'sources.manifest.json');

describe('books.db provenance & integrity', () => {
  it('excludes GPL repertorium-publicum and records SHA-256 manifest', () => {
    assert.ok(existsSync(MANIFEST_PATH), 'sources.manifest.json missing');
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
    assert.ok(manifest.files.length >= 38, `expected >= 38 files, got ${manifest.files.length}`);
    for (const f of manifest.files) {
      assert.ok(!f.path.includes('repertorium-publicum'), `GPL file leaked: ${f.path}`);
      assert.match(f.sha256, /^[0-9a-f]{64}$/);
    }
  });

  it('contains all 4 public-domain books and canonical remedies', () => {
    assert.ok(existsSync(DB_PATH), 'books.db missing');
    const db = new DatabaseSync(DB_PATH, { readOnly: true });

    const books = db.prepare('SELECT id FROM books ORDER BY id').all().map((r) => r.id);
    assert.deepEqual(books, ['boericke-1906', 'kent-1897', 'nash-1899', 'organon-6th-1922']);

    const mmCount = db.prepare('SELECT COUNT(*) AS c FROM mm_sections').get().c;
    const rubricCount = db.prepare('SELECT COUNT(*) AS c FROM repertory_rubrics').get().c;
    const aphorismCount = db.prepare('SELECT COUNT(*) AS c FROM organon_aphorisms').get().c;
    assert.ok(mmCount > 3000, `mm_sections too low: ${mmCount}`);
    assert.ok(rubricCount > 50000, `kent rubrics too low: ${rubricCount}`);
    assert.equal(aphorismCount, 291);

    for (const name of ['Arsenicum Album', 'Nux Vomica', 'Pulsatilla', 'Sulphur']) {
      const row = db
        .prepare('SELECT canonical_name FROM remedies WHERE canonical_name LIKE ? LIMIT 1')
        .get(`%${name}%`);
      assert.ok(row, `canonical remedy missing: ${name}`);
    }
    db.close();
  });

  it('keeps the repertory at the back of Boericke out of his last remedy', () => {
    const db = new DatabaseSync(DB_PATH, { readOnly: true });
    const size = db.prepare("SELECT r.canonical_name AS name, SUM(LENGTH(m.body_text)) AS n FROM mm_sections m JOIN remedies r ON r.id = m.remedy_id WHERE m.book_id = 'boericke-1906' GROUP BY r.id ORDER BY n DESC").all();
    assert.ok(size[0].n < 30_000, `${size[0].name} holds ${size[0].n} characters`);
    assert.equal(db.prepare("SELECT body_text FROM mm_sections m JOIN remedies r ON r.id = m.remedy_id WHERE r.canonical_name = 'Zizia Aurea' AND m.book_id = 'boericke-1906'").get().body_text, 'See Thaspium, page 635.');
    db.close();
  });

  it('executes 20 FTS5 symptom queries under 50ms average', () => {
    const db = new DatabaseSync(DB_PATH, { readOnly: true });
    const queries = [
      'restlessness',
      'anxiety',
      'headache',
      'burning',
      'throbbing',
      'fever',
      'cough',
      'nausea',
      'vertigo',
      'thirst',
      'constipation',
      'cold',
      'anger',
      'fear',
      'sleep',
      'pain',
      'stomach',
      'sweat',
      'weakness',
      'itching',
    ];
    const mmStmt = db.prepare(
      'SELECT rowid FROM fts_mm WHERE fts_mm MATCH ? LIMIT 15',
    );
    const rubStmt = db.prepare(
      'SELECT rowid FROM fts_rubrics WHERE fts_rubrics MATCH ? LIMIT 15',
    );

    const t0 = performance.now();
    for (const q of queries) {
      const mmRows = mmStmt.all(q);
      const rubRows = rubStmt.all(q);
      assert.ok(mmRows.length > 0 || rubRows.length > 0, `no match for "${q}"`);
    }
    const avgMs = (performance.now() - t0) / queries.length;
    assert.ok(avgMs < 50, `FTS5 avg query too slow: ${avgMs.toFixed(2)}ms`);
    db.close();
  });
});
