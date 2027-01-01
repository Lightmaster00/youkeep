import type Database from 'better-sqlite3';

/** The files an administrator is adding: one row from the first byte sent until it is taken off the list. */
export function ensureMediaImports(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS media_imports (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK(kind IN ('video', 'music', 'podcast')),
      asked_kind TEXT,
      status TEXT NOT NULL CHECK(status IN ('uploading', 'analysing', 'needs_info', 'filing', 'done', 'failed')),
      file_name TEXT NOT NULL,
      size INTEGER NOT NULL,
      received INTEGER NOT NULL DEFAULT 0,
      work_dir TEXT NOT NULL,
      duration REAL,
      meta TEXT,
      extra TEXT,
      candidates TEXT,
      source TEXT,
      doubt TEXT,
      has_cover INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      media_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_media_imports_status ON media_imports(status, created_at);
  `);
}
