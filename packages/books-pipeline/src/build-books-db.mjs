import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const CACHE_DIR = join(ROOT, 'cache');
const DIST_DIR = join(ROOT, 'dist');
const DB_PATH = join(DIST_DIR, 'books.db');
const MANIFEST_PATH = join(ROOT, 'sources.manifest.json');
const WEB_EXCERPT_PATH = join(ROOT, '..', '..', 'apps', 'web', 'src', 'data', 'books-excerpt.json');

// STRICTLY CC0 1.0 public-domain folders only. NEVER include repertory/repertorium-publicum-2008/ (GPL v3).
const BASE_URL =
  'https://raw.githubusercontent.com/drsamonline/homoeopathic-materia-medica-repertory-json/main';
const KENT_CHAPTERS = [
  'abdomen',
  'back',
  'bladder',
  'chest',
  'chill',
  'cough',
  'expectoration',
  'external-throat',
  'extremities',
  'extremities-2',
  'face',
  'fever',
  'generalities',
  'genitalia',
  'head',
  'hearing',
  'kidneys',
  'larynx-and-trachea',
  'mind',
  'mouth',
  'nose',
  'perspiration',
  'prostate-gland',
  'rectum',
  'respiration',
  'skin',
  'sleep',
  'stomach',
  'stool',
  'teeth',
  'throat',
  'urethra',
  'urine',
  'vertigo',
  'vision',
];

const FILES_TO_FETCH = [
  'materia_medica/boericke-pocket-manual-1906.json',
  'materia_medica/nash-leaders-1899.json',
  'treatise/organon-6th-1922.json',
  'repertory/kent-1897/index.json',
  ...KENT_CHAPTERS.map((ch) => `repertory/kent-1897/${ch}.json`),
];

for (const rel of FILES_TO_FETCH) {
  if (rel.includes('repertorium-publicum')) {
    throw new Error(`Refusing non-CC0 GPL path: ${rel}`);
  }
}

mkdirSync(CACHE_DIR, { recursive: true });
mkdirSync(DIST_DIR, { recursive: true });

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function slugId(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

async function fetchCached(relPath) {
  const localPath = join(CACHE_DIR, relPath);
  mkdirSync(dirname(localPath), { recursive: true });
  const url = `${BASE_URL}/${relPath}`;
  if (existsSync(localPath)) {
    const buf = readFileSync(localPath);
    return { relPath, url, buf, sha256: sha256Hex(buf), bytes: buf.length, cached: true };
  }
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(localPath, buf);
  return { relPath, url, buf, sha256: sha256Hex(buf), bytes: buf.length, cached: false };
}

console.log(`Fetching ${FILES_TO_FETCH.length} CC0 public-domain source files...`);
const manifestEntries = [];
const fetched = new Map();

// Fetch in modest batches to avoid saturating connections
const BATCH_SIZE = 8;
for (let i = 0; i < FILES_TO_FETCH.length; i += BATCH_SIZE) {
  const batch = FILES_TO_FETCH.slice(i, i + BATCH_SIZE);
  const results = await Promise.all(batch.map((rel) => fetchCached(rel)));
  for (const r of results) {
    fetched.set(r.relPath, r.buf);
    manifestEntries.push({
      path: r.relPath,
      url: r.url,
      sha256: r.sha256,
      bytes: r.bytes,
      license: 'CC0-1.0 (compilation of pre-1929 public-domain text)',
    });
  }
}

const manifest = {
  generatedAt: new Date().toISOString(),
  repository: 'https://github.com/drsamonline/homoeopathic-materia-medica-repertory-json',
  licenseNote:
    'Strictly CC0 1.0 public-domain datasets. GPL v3 folder repertory/repertorium-publicum-2008/ is explicitly excluded.',
  attribution:
    'Original historical public-domain authors: William Boericke (1906, 1922), James Tyler Kent (1897), E. B. Nash (1899), Samuel Hahnemann (1842/1922). Digital compilation by Dr Sohil Momin.',
  files: manifestEntries,
};
writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n');

// Build fresh books.db
const tmpDbPath = `${DB_PATH}.tmp`;
if (existsSync(tmpDbPath)) {
  const { unlinkSync } = await import('node:fs');
  unlinkSync(tmpDbPath);
}

const db = new DatabaseSync(tmpDbPath);
db.exec(`
  PRAGMA page_size = 4096;
  PRAGMA journal_mode = OFF;
  PRAGMA synchronous = OFF;
  PRAGMA foreign_keys = ON;

  CREATE TABLE books (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    author TEXT NOT NULL,
    year INTEGER NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('materia_medica', 'repertory', 'treatise')),
    license TEXT NOT NULL,
    source_url TEXT NOT NULL,
    attribution TEXT NOT NULL,
    quality_note TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE remedies (
    id TEXT PRIMARY KEY,
    canonical_name TEXT NOT NULL,
    abbrev TEXT NOT NULL DEFAULT '',
    common_name TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX idx_remedies_name ON remedies(canonical_name);

  CREATE TABLE mm_sections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id TEXT NOT NULL REFERENCES books(id),
    remedy_id TEXT NOT NULL REFERENCES remedies(id),
    section_heading TEXT NOT NULL,
    body_text TEXT NOT NULL
  );
  CREATE INDEX idx_mm_remedy ON mm_sections(remedy_id, book_id);

  CREATE TABLE repertory_rubrics (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL REFERENCES books(id),
    chapter TEXT NOT NULL,
    rubric_text TEXT NOT NULL,
    remedies_json TEXT NOT NULL
  );
  CREATE INDEX idx_rubrics_chapter ON repertory_rubrics(chapter);

  CREATE TABLE organon_aphorisms (
    id INTEGER PRIMARY KEY,
    book_id TEXT NOT NULL REFERENCES books(id),
    number INTEGER NOT NULL UNIQUE,
    body_text TEXT NOT NULL,
    footnotes_json TEXT NOT NULL DEFAULT '[]'
  );

  CREATE VIRTUAL TABLE fts_mm USING fts5(
    remedy_name,
    section_heading,
    body_text,
    content='',
    tokenize='unicode61'
  );

  CREATE VIRTUAL TABLE fts_rubrics USING fts5(
    chapter,
    rubric_text,
    content='',
    tokenize='unicode61'
  );
`);

const insertBook = db.prepare(`
  INSERT INTO books (id, title, author, year, category, license, source_url, attribution, quality_note)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const insertRemedy = db.prepare(`
  INSERT OR IGNORE INTO remedies (id, canonical_name, abbrev, common_name)
  VALUES (?, ?, ?, ?)
`);
const updateRemedyCommon = db.prepare(`
  UPDATE remedies SET common_name = COALESCE(NULLIF(common_name, ''), ?),
                      abbrev = COALESCE(NULLIF(abbrev, ''), ?)
  WHERE id = ?
`);
const insertMmSection = db.prepare(`
  INSERT INTO mm_sections (book_id, remedy_id, section_heading, body_text)
  VALUES (?, ?, ?, ?)
`);
const insertFtsMm = db.prepare(`
  INSERT INTO fts_mm (rowid, remedy_name, section_heading, body_text)
  VALUES (?, ?, ?, ?)
`);
const insertRubric = db.prepare(`
  INSERT INTO repertory_rubrics (id, book_id, chapter, rubric_text, remedies_json)
  VALUES (?, ?, ?, ?, ?)
`);
const insertFtsRubric = db.prepare(`
  INSERT INTO fts_rubrics (rowid, chapter, rubric_text)
  VALUES (?, ?, ?)
`);
const insertAphorism = db.prepare(`
  INSERT INTO organon_aphorisms (id, book_id, number, body_text, footnotes_json)
  VALUES (?, ?, ?, ?, ?)
`);

const remedySet = new Set();
function ensureRemedy(canonicalName, abbrev = '', commonName = '') {
  const cleanName = String(canonicalName || '').trim();
  const id = slugId(cleanName);
  if (!id) return null;
  if (!remedySet.has(id)) {
    insertRemedy.run(id, cleanName, abbrev || '', commonName || '');
    remedySet.add(id);
  } else if (abbrev || commonName) {
    updateRemedyCommon.run(commonName || '', abbrev || '', id);
  }
  return id;
}

db.exec('BEGIN');

// 1. Boericke 1906
const boericke = JSON.parse(fetched.get('materia_medica/boericke-pocket-manual-1906.json').toString('utf8'));
insertBook.run(
  'boericke-1906',
  boericke.book.title,
  boericke.book.author,
  boericke.book.year,
  'materia_medica',
  'CC0-1.0 / Public Domain',
  `${BASE_URL}/materia_medica/boericke-pocket-manual-1906.json`,
  'Source text public domain (1906). Digital compilation: Dr Sohil Momin.',
  'Verbatim OCR scan text; minor print/OCR artifacts retained faithfully. The repertory at the back of the book is left out: its scan cannot be split into rubrics.',
);
// The scan runs on from the last remedy into the repertory at the back of the book and files all of it under
// that remedy. Its first chapter is headed MIND; from there on nothing is about the remedy.
const last = boericke.remedies.at(-1);
const repertoryAt = (last.sections?.general ?? '').search(/\sMIND\s/);
if (repertoryAt >= 0) {
  last.sections = { general: last.sections.general.slice(0, repertoryAt) };
  last.symptoms = [];
}
let mmCount = 0;
for (const rem of boericke.remedies) {
  const rName = rem.canonical_name || rem.name;
  const rid = ensureRemedy(rName, rem.abbrev || '', rem.common_name || '');
  if (!rid) continue;
  if (rem.sections && typeof rem.sections === 'object') {
    for (const [heading, text] of Object.entries(rem.sections)) {
      if (typeof text === 'string' && text.trim()) {
        const res = insertMmSection.run('boericke-1906', rid, heading, text.trim());
        insertFtsMm.run(res.lastInsertRowid, rName, heading, text.trim());
        mmCount++;
      }
    }
  }
  if (Array.isArray(rem.symptoms)) {
    for (const sym of rem.symptoms) {
      if (sym && typeof sym.text === 'string' && sym.text.trim()) {
        const heading = String(sym.chapter || 'Symptoms').trim();
        const res = insertMmSection.run('boericke-1906', rid, heading, sym.text.trim());
        insertFtsMm.run(res.lastInsertRowid, rName, heading, sym.text.trim());
        mmCount++;
      }
    }
  }
}

// 2. Nash Leaders 1899
const nash = JSON.parse(fetched.get('materia_medica/nash-leaders-1899.json').toString('utf8'));
insertBook.run(
  'nash-1899',
  nash.book.title,
  nash.book.author,
  nash.book.year,
  'materia_medica',
  'CC0-1.0 / Public Domain',
  `${BASE_URL}/materia_medica/nash-leaders-1899.json`,
  'Source text public domain (1899). Digital compilation: Dr Sohil Momin.',
  'Verbatim OCR scan text; minor OCR quirks retained.',
);
for (const rem of nash.remedies) {
  const rName = rem.canonical_name || rem.name;
  const rid = ensureRemedy(rName, rem.abbrev || '', rem.common_name || '');
  if (!rid) continue;
  if (rem.sections && typeof rem.sections === 'object') {
    for (const [heading, text] of Object.entries(rem.sections)) {
      if (typeof text === 'string' && text.trim()) {
        const res = insertMmSection.run('nash-1899', rid, heading, text.trim());
        insertFtsMm.run(res.lastInsertRowid, rName, heading, text.trim());
        mmCount++;
      }
    }
  }
}

// 3. Kent 1897 Repertory (CC0 ungraded 1st edition)
const kentIndex = JSON.parse(fetched.get('repertory/kent-1897/index.json').toString('utf8'));
insertBook.run(
  'kent-1897',
  kentIndex.book.title,
  kentIndex.book.author,
  kentIndex.book.year,
  'repertory',
  'CC0-1.0 / Public Domain',
  `${BASE_URL}/repertory/kent-1897/index.json`,
  'Source text public domain (1897). Digital compilation: Dr Sohil Momin.',
  String(kentIndex.book.quality_note || 'First edition OCR text; ungraded.'),
);

let rubricRowId = 0;
let rubricCount = 0;
for (const ch of KENT_CHAPTERS) {
  const data = JSON.parse(fetched.get(`repertory/kent-1897/${ch}.json`).toString('utf8'));
  const chapterTitle = String(data.section?.title || ch).trim();
  const rubrics = Array.isArray(data.section?.rubrics) ? data.section.rubrics : [];
  for (const r of rubrics) {
    const rText = String(r.text || '').trim();
    if (!rText) continue;
    const compactRemedies = Array.isArray(r.remedies)
      ? r.remedies.map((rem) => {
          const name = rem.name || rem.abbrev || '';
          if (rem.name) {
            ensureRemedy(rem.name, rem.abbrev || '');
          }
          return {
            a: rem.abbrev || '',
            n: name,
            g: typeof rem.grade === 'number' ? rem.grade : null,
          };
        })
      : [];
    rubricRowId++;
    const uid = `${r.id || `${ch}-${rubricRowId}`}-${rubricRowId}`;
    insertRubric.run(uid, 'kent-1897', chapterTitle, rText, JSON.stringify(compactRemedies));
    insertFtsRubric.run(rubricRowId, chapterTitle, rText);
    rubricCount++;
  }
}

// 4. Hahnemann Organon 6th ed. (Boericke 1922 translation)
const organon = JSON.parse(fetched.get('treatise/organon-6th-1922.json').toString('utf8'));
insertBook.run(
  'organon-6th-1922',
  organon.book.title,
  organon.book.author,
  organon.book.year,
  'treatise',
  'CC0-1.0 / Public Domain',
  `${BASE_URL}/treatise/organon-6th-1922.json`,
  'Public domain: Hahnemann (d. 1843), William Boericke translation (1922).',
  `OCR verified against scans (median match ${organon.book.verification?.median ?? 'n/a'}).`,
);
let aphorismCount = 0;
for (const sec of organon.sections || []) {
  const num = Number(sec.n);
  if (!Number.isInteger(num) || !sec.text) continue;
  insertAphorism.run(
    num,
    'organon-6th-1922',
    num,
    String(sec.text).trim(),
    JSON.stringify(Array.isArray(sec.notes) ? sec.notes : []),
  );
  aphorismCount++;
}

db.exec('COMMIT');
db.exec('ANALYZE;');
db.exec('VACUUM;');

// Export a tiny verified excerpt for the promotional website Clinic Desk interactive illustration
const arsRow = db
  .prepare(
    `SELECT r.canonical_name, m.section_heading, m.body_text
     FROM mm_sections m JOIN remedies r ON r.id = m.remedy_id
     WHERE m.book_id = 'boericke-1906' AND r.canonical_name LIKE '%Arsenicum%' AND m.section_heading = 'Mind'
     LIMIT 1`,
  )
  .get();
const nuxRow = db
  .prepare(
    `SELECT r.canonical_name, m.section_heading, m.body_text
     FROM mm_sections m JOIN remedies r ON r.id = m.remedy_id
     WHERE m.book_id = 'boericke-1906' AND r.canonical_name LIKE '%Nux Vomica%' AND m.section_heading = 'Mind'
     LIMIT 1`,
  )
  .get();
const bellRow = db
  .prepare(
    `SELECT r.canonical_name, m.section_heading, m.body_text
     FROM mm_sections m JOIN remedies r ON r.id = m.remedy_id
     WHERE m.book_id = 'boericke-1906' AND r.canonical_name LIKE '%Belladonna%' AND m.section_heading = 'Head'
     LIMIT 1`,
  )
  .get();
const pulsRow = db
  .prepare(
    `SELECT r.canonical_name, m.section_heading, m.body_text
     FROM mm_sections m JOIN remedies r ON r.id = m.remedy_id
     WHERE m.book_id = 'boericke-1906' AND r.canonical_name LIKE '%Pulsatilla%' AND m.section_heading = 'Mind'
     LIMIT 1`,
  )
  .get();

db.close();

const { renameSync } = await import('node:fs');
renameSync(tmpDbPath, DB_PATH);

mkdirSync(dirname(WEB_EXCERPT_PATH), { recursive: true });
const truncate = (s, n = 220) => (s && s.length > n ? `${s.slice(0, n).trimEnd()}…` : s || '');
writeFileSync(
  WEB_EXCERPT_PATH,
  JSON.stringify(
    {
      source: 'William Boericke, Pocket Manual of Homoeopathic Materia Medica (1906), Public Domain (CC0 1.0 compilation)',
      entries: {
        arsenicum: {
          remedy: arsRow?.canonical_name ?? 'Arsenicum Album',
          potency: '200C',
          heading: arsRow?.section_heading ?? 'Mind',
          excerpt: truncate(arsRow?.body_text),
        },
        nuxVomica: {
          remedy: nuxRow?.canonical_name ?? 'Nux Vomica',
          potency: '30C',
          heading: nuxRow?.section_heading ?? 'Mind',
          excerpt: truncate(nuxRow?.body_text),
        },
        belladonna: {
          remedy: bellRow?.canonical_name ?? 'Belladonna',
          potency: '30C',
          heading: bellRow?.section_heading ?? 'Head',
          excerpt: truncate(bellRow?.body_text),
        },
        pulsatilla: {
          remedy: pulsRow?.canonical_name ?? 'Pulsatilla',
          potency: '200C',
          heading: pulsRow?.section_heading ?? 'Mind',
          excerpt: truncate(pulsRow?.body_text),
        },
      },
    },
    null,
    2,
  ) + '\n',
);

const sizeMb = (statSync(DB_PATH).size / (1024 * 1024)).toFixed(2);
console.log(
  JSON.stringify(
    {
      dbPath: DB_PATH,
      sizeMb: Number(sizeMb),
      books: 4,
      remedies: remedySet.size,
      mmSections: mmCount,
      kentRubrics: rubricCount,
      organonAphorisms: aphorismCount,
      webExcerpt: WEB_EXCERPT_PATH,
    },
    null,
    2,
  ),
);
