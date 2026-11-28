CREATE TABLE IF NOT EXISTS official_calendar_cache (
  year INTEGER PRIMARY KEY,
  items_json TEXT NOT NULL,
  data_version TEXT NOT NULL,
  source_url TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
