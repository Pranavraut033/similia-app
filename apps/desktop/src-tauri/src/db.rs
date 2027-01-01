use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::path::Path;

// Shared exact schema from packages/core/src/schema.sql
pub const SCHEMA_SQL: &str = include_str!("../../../../packages/core/src/schema.sql");
/// Numbered upgrades after the baseline, in order. Keep in step with migrations.ts.
const MIGRATIONS: &[(i64, &str)] = &[
    (2, include_str!("../../../../packages/core/src/migrations/002.sql")),
    (3, include_str!("../../../../packages/core/src/migrations/003.sql")),
];
/// Phone and computer must agree on this to sync.
pub const SCHEMA_VERSION: i64 = MIGRATIONS[MIGRATIONS.len() - 1].0;

/// A value that belongs to this computer and is never synced.
pub fn meta(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM schema_meta WHERE key = ?1", [key], |r| r.get(0)).ok()
}

pub fn set_meta(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO schema_meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        [key, value],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// Reads a random secret, making it on first use. The database file itself is encrypted.
pub fn meta_secret(conn: &Connection, key: &str, bytes: usize) -> Result<String, String> {
    if let Some(v) = meta(conn, key) {
        return Ok(v);
    }
    let v = crate::crypto::random_hex(bytes);
    set_meta(conn, key, &v)?;
    Ok(v)
}

pub fn migrate(conn: &Connection) -> Result<(), String> {
    let fail = |e: rusqlite::Error| format!("Schema migration failed: {e}");
    conn.execute_batch(SCHEMA_SQL).map_err(fail)?;
    let current: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(fail)?;
    let current = current.max(1);
    if current > SCHEMA_VERSION {
        return Err("These records were saved by a newer version of Similia. Update the app.".into());
    }
    for (version, sql) in MIGRATIONS.iter().filter(|m| m.0 > current) {
        let tx = conn.unchecked_transaction().map_err(fail)?;
        tx.execute_batch(sql).map_err(fail)?;
        tx.pragma_update(None, "user_version", version).map_err(fail)?;
        tx.commit().map_err(fail)?;
    }
    Ok(())
}

pub fn open_sqlcipher_db(path: &Path, key_hex: &str) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Failed creating DB dir: {e}"))?;
    }
    let conn = Connection::open(path).map_err(|e| format!("Failed opening DB: {e}"))?;
    let pragma = format!("PRAGMA key = \"x'{key_hex}'\";");
    conn.execute_batch(&pragma)
        .map_err(|e| format!("Failed setting SQLCipher key: {e}"))?;

    // Integrity check refuses silent overwrite of corrupted or wrong-key DB
    let check: String = conn
        .query_row("PRAGMA integrity_check;", [], |r| r.get(0))
        .map_err(|e| format!("Database unreadable or wrong key: {e}"))?;
    if check != "ok" {
        return Err(format!("Database integrity check failed: {check}"));
    }

    migrate(&conn)?;
    Ok(conn)
}

pub fn open_books_db(path: &Path) -> Result<Connection, String> {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("Failed opening books.db ({}): {e}", path.display()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookSearchHit {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub snippet: String,
    pub remedy_id: Option<String>,
    /// For a rubric: the remedies the book lists under it. The data has no grades.
    pub remedies: Vec<String>,
}

pub fn search_books_fts(conn: &Connection, query: &str) -> Result<Vec<BookSearchHit>, String> {
    let cleaned: String = query
        .trim()
        .chars()
        .map(|c| if c.is_alphanumeric() || c.is_whitespace() || c == '-' { c } else { ' ' })
        .collect();
    let terms: Vec<String> = cleaned
        .split_whitespace()
        .filter(|w| !w.is_empty())
        .map(|w| format!("\"{w}\"*"))
        .collect();
    if terms.is_empty() {
        return Ok(vec![]);
    }
    let fts_query = terms.join(" AND ");
    let mut hits = Vec::new();

    if let Ok(mut stmt) = conn.prepare(
        "SELECT m.id, m.remedy_id, r.canonical_name, m.section_heading, substr(m.body_text, 1, 220), b.author || ' ' || b.year
         FROM fts_mm f
         JOIN mm_sections m ON m.id = f.rowid
         JOIN remedies r ON r.id = m.remedy_id
         JOIN books b ON b.id = m.book_id
         WHERE fts_mm MATCH ?1
         ORDER BY rank LIMIT 40",
    ) {
        if let Ok(rows) = stmt.query_map(params![fts_query], |r| {
            Ok(BookSearchHit {
                kind: "mm".into(),
                id: format!("mm-{}", r.get::<_, i64>(0)?),
                remedy_id: Some(r.get(1)?),
                title: r.get(2)?,
                subtitle: format!("{} · {}", r.get::<_, String>(5)?, r.get::<_, String>(3)?),
                snippet: r.get(4)?,
                remedies: vec![],
            })
        }) {
            for row in rows.flatten() {
                hits.push(row);
            }
        }
    }

    if let Ok(mut stmt) = conn.prepare(
        "SELECT rr.id, rr.chapter, rr.rubric_text, rr.remedies_json
         FROM fts_rubrics f
         JOIN repertory_rubrics rr ON rr.rowid = f.rowid
         WHERE fts_rubrics MATCH ?1
         ORDER BY rank LIMIT 60",
    ) {
        if let Ok(rows) = stmt.query_map(params![fts_query], |r| {
            Ok(BookSearchHit {
                kind: "rubric".into(),
                id: format!("rub-{}", r.get::<_, String>(0)?),
                remedy_id: None,
                title: r.get(2)?,
                subtitle: format!("Kent 1897 · {}", r.get::<_, String>(1)?),
                snippet: String::new(),
                remedies: serde_json::from_str::<Vec<serde_json::Value>>(&r.get::<_, String>(3)?)
                    .unwrap_or_default()
                    .iter()
                    .filter_map(|x| x["n"].as_str().map(str::to_string))
                    .collect(),
            })
        }) {
            for row in rows.flatten() {
                hits.push(row);
            }
        }
    }

    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn sqlcipher_rejects_wrong_key() {
        let dir = std::env::temp_dir().join(format!("similia-sqlc-{}", uuid::Uuid::new_v4()));
        let db_path = dir.join("clinic.db");
        let good_key = "11".repeat(32);
        let bad_key = "22".repeat(32);

        {
            let conn = open_sqlcipher_db(&db_path, &good_key).unwrap();
            conn.execute(
                "INSERT INTO schema_meta (key, value) VALUES ('v', '1')",
                [],
            )
            .unwrap();
        }

        // Wrong key must fail cleanly
        assert!(open_sqlcipher_db(&db_path, &bad_key).is_err());

        // Good key succeeds
        let conn = open_sqlcipher_db(&db_path, &good_key).unwrap();
        let val: String = conn
            .query_row("SELECT value FROM schema_meta WHERE key = 'v'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(val, "1");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Every table with its rows, with only the tables and columns in `only` if given.
    fn dump(conn: &Connection, only: Option<&[(String, Vec<String>)]>) -> Vec<(String, Vec<String>, Vec<Vec<rusqlite::types::Value>>)> {
        let names: Vec<(String, Vec<String>)> = match only {
            Some(o) => o.to_vec(),
            None => {
                let mut q = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").unwrap();
                let tables: Vec<String> = q.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
                tables.into_iter().map(|t| {
                    let cols = conn.prepare(&format!("SELECT * FROM {t}")).unwrap().column_names().iter().map(|c| c.to_string()).collect();
                    (t, cols)
                }).collect()
            }
        };
        names.into_iter().map(|(t, cols)| {
            let mut q = conn.prepare(&format!("SELECT {} FROM {t} ORDER BY 1", cols.join(", "))).unwrap();
            let rows = q.query_map([], |r| (0..cols.len()).map(|i| r.get(i)).collect()).unwrap().map(Result::unwrap).collect();
            (t, cols, rows)
        }).collect()
    }

    #[test]
    fn old_databases_upgrade_with_every_row_and_value() {
        for from in [1, 2] {
            let conn = Connection::open_in_memory().unwrap();
            conn.execute_batch(SCHEMA_SQL).unwrap();
            if from == 2 {
                conn.execute_batch(MIGRATIONS[0].1).unwrap();
                conn.pragma_update(None, "user_version", 2).unwrap();
            }
            conn.execute_batch(include_str!("../../../../packages/core/fixtures/rows-v1.sql")).unwrap();
            if from == 2 {
                conn.execute_batch(include_str!("../../../../packages/core/fixtures/rows-v2.sql")).unwrap();
            }
            let before = dump(&conn, None);
            assert!(before.iter().all(|(_, _, rows)| !rows.is_empty()), "every table has a row to lose");
            migrate(&conn).unwrap();
            migrate(&conn).unwrap();
            let shape: Vec<_> = before.iter().map(|(t, c, _)| (t.clone(), c.clone())).collect();
            assert_eq!(dump(&conn, Some(&shape)), before);
            assert_eq!(conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(), SCHEMA_VERSION);
            assert!(!conn.prepare("PRAGMA foreign_key_check").unwrap().exists([]).unwrap());
            let rows: usize = before.iter().filter(|(t, ..)| t != "schema_meta" && t != "sync_peers").map(|(_, _, r)| r.len()).sum();
            assert_eq!(conn.query_row("SELECT COUNT(DISTINCT seq) FROM sync_rows", [], |r| r.get::<_, i64>(0)).unwrap(), rows as i64);
        }
    }

    #[test]
    fn books_fts_query_finds_real_entries() {
        let books_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/books.db");
        if books_path.exists() {
            let conn = open_books_db(&books_path).unwrap();
            let hits = search_books_fts(&conn, "restlessness").unwrap();
            assert!(!hits.is_empty(), "expected real matches for restlessness");
        }
    }
}
