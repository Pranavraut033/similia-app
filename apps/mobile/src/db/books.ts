import type * as SQLite from 'expo-sqlite';

// Read-only: everything here comes from books.db as the pipeline built it.
type Db = SQLite.SQLiteDatabase;

export interface Book {
  id: string;
  title: string;
  author: string;
  year: number;
  category: 'materia_medica' | 'repertory' | 'treatise';
  quality_note: string;
}

export interface Remedy {
  id: string;
  canonical_name: string;
  abbrev: string;
  common_name: string;
}

export interface Rubric {
  id: string;
  chapter: string;
  text: string;
  book: string;
  remedies: string[];
}

export interface TextHit {
  id: number;
  remedy_id: string;
  remedy: string;
  heading: string;
  body: string;
  book: string;
}

/** Every word must be there, the last one may be unfinished. */
export function ftsQuery(query: string): string | null {
  const words = query.replace(/[^\p{L}\p{M}\p{N}\s-]/gu, ' ').split(/[\s-]+/).filter(Boolean);
  if (words.join('').length < 2) return null;
  return words.map((w) => `"${w}"*`).join(' AND ');
}

export const listBooks = (db: Db): Promise<Book[]> => db.getAllAsync('SELECT id, title, author, year, category, quality_note FROM books ORDER BY category DESC, year');

interface RubricRow {
  id: string;
  chapter: string;
  rubric_text: string;
  remedies_json: string;
  book: string;
}
const RUBRIC = `SELECT r.id, r.chapter, r.rubric_text, r.remedies_json, b.author || ', ' || b.title || ' (' || b.year || ')' AS book
  FROM repertory_rubrics r JOIN books b ON b.id = r.book_id`;

function toRubric(r: RubricRow): Rubric {
  const remedies = (JSON.parse(r.remedies_json) as { a: string; n: string }[]).map((x) => x.n || x.a);
  return { id: r.id, chapter: r.chapter, text: r.rubric_text, book: r.book, remedies: [...new Set(remedies)] };
}

export async function searchRubrics(db: Db, query: string, limit = 40): Promise<Rubric[]> {
  const q = ftsQuery(query);
  if (!q) return [];
  // Short rubrics first: they are the general ones. FTS picks, the join only fetches.
  const rows = await db.getAllAsync<RubricRow>(
    `${RUBRIC} WHERE r.rowid IN (SELECT rowid FROM fts_rubrics WHERE fts_rubrics MATCH ? ORDER BY rank LIMIT ?) ORDER BY length(r.rubric_text)`,
    [q, limit],
  );
  return rows.map(toRubric);
}

export async function searchText(db: Db, query: string, limit = 20): Promise<TextHit[]> {
  const q = ftsQuery(query);
  if (!q) return [];
  return db.getAllAsync(
    `SELECT m.id, m.remedy_id, r.canonical_name AS remedy, m.section_heading AS heading, substr(m.body_text, 1, 220) AS body, b.author || ' (' || b.year || ')' AS book
     FROM fts_mm f JOIN mm_sections m ON m.id = f.rowid JOIN remedies r ON r.id = m.remedy_id JOIN books b ON b.id = m.book_id
     WHERE fts_mm MATCH ? ORDER BY f.rank LIMIT ?`,
    [q, limit],
  );
}

export async function getRubrics(db: Db, ids: readonly string[]): Promise<Rubric[]> {
  if (!ids.length) return [];
  const rows = await db.getAllAsync<RubricRow>(`${RUBRIC} WHERE r.id IN (${ids.map(() => '?').join(',')})`, [...ids]);
  return ids.flatMap((id) => rows.filter((r) => r.id === id).map(toRubric));
}

export async function listChapters(db: Db, bookId: string): Promise<string[]> {
  return (await db.getAllAsync<{ chapter: string }>('SELECT chapter FROM repertory_rubrics WHERE book_id = ? GROUP BY chapter ORDER BY MIN(rowid)', [bookId])).map((r) => r.chapter);
}

export async function chapterPage(db: Db, bookId: string, chapter: string, offset: number, limit = 100): Promise<Rubric[]> {
  return (await db.getAllAsync<RubricRow>(`${RUBRIC} WHERE r.book_id = ? AND r.chapter = ? ORDER BY r.rowid LIMIT ? OFFSET ?`, [bookId, chapter, limit, offset])).map(toRubric);
}

export const listBookRemedies = (db: Db, bookId: string): Promise<Remedy[]> =>
  db.getAllAsync('SELECT * FROM remedies WHERE id IN (SELECT remedy_id FROM mm_sections WHERE book_id = ?) ORDER BY canonical_name', [bookId]);

/** What the books say about one remedy, in the order they were printed. */
export const readRemedy = (db: Db, remedyId: string): Promise<{ id: number; heading: string; body: string; book_id: string; book: string }[]> =>
  db.getAllAsync(
    `SELECT m.id, m.section_heading AS heading, m.body_text AS body, m.book_id, b.author || ', ' || b.title || ' (' || b.year || ')' AS book
     FROM mm_sections m JOIN books b ON b.id = m.book_id WHERE m.remedy_id = ? ORDER BY b.year, m.id`,
    [remedyId],
  );

export const listAphorisms = (db: Db): Promise<{ number: number; body_text: string; footnotes_json: string }[]> =>
  db.getAllAsync('SELECT number, body_text, footnotes_json FROM organon_aphorisms ORDER BY number');

/**
 * Remedies a short name may stand for, to be confirmed by the doctor: "Lyc" offers Lycopodium.
 * Exact abbreviations first.
 */
export async function suggestRemedies(db: Db, typed: string, limit = 4): Promise<Remedy[]> {
  const t = typed.trim().toLowerCase().replace(/\.$/, '');
  if (t.length < 2) return [];
  const like = t.replace(/[\\%_]/g, '\\$&');
  const rows = await db.getAllAsync<Remedy>(
    `SELECT * FROM remedies WHERE lower(abbrev) LIKE ? ESCAPE '\\' OR lower(canonical_name) LIKE ? ESCAPE '\\' OR lower(canonical_name) LIKE ? ESCAPE '\\' LIMIT 40`,
    [`${like}%`, `${like}%`, `${like.split(/\s+/).map((w) => `${w}%`).join(' ')}`],
  );
  const score = (r: Remedy) => (r.canonical_name.toLowerCase() === t ? 0 : r.abbrev.toLowerCase().replace(/\.$/, '') === t ? 1 : 2) + (r.abbrev ? 0 : 0.5);
  return rows.sort((a, b) => score(a) - score(b) || a.canonical_name.localeCompare(b.canonical_name)).slice(0, limit);
}

export interface GridRow {
  remedy: string;
  /** One per rubric, in order. */
  has: boolean[];
  count: number;
}

/** Which picked rubrics list each remedy. Coverage only: the book data has no grades. */
export function buildGrid(rubrics: readonly Rubric[]): GridRow[] {
  const rows = new Map<string, GridRow>();
  rubrics.forEach((r, i) => {
    for (const name of r.remedies) {
      const row = rows.get(name) ?? { remedy: name, has: rubrics.map(() => false), count: 0 };
      row.has[i] = true;
      row.count++;
      rows.set(name, row);
    }
  });
  return [...rows.values()].sort((a, b) => b.count - a.count || a.remedy.localeCompare(b.remedy));
}
