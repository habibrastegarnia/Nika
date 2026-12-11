-- Migration 0012: editable building profile and unit attributes.
-- Keep this migration in the isolated v2 sequence; never run it against legacy D1.
-- The canonical 32 units are seeded by 0003; this adds only building metadata.
CREATE TABLE building_settings (
  id INTEGER PRIMARY KEY CHECK (id=1),
  building_name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  building_type TEXT NOT NULL DEFAULT 'mixed'
    CHECK (building_type IN ('residential','commercial','mixed')),
  floors INTEGER NOT NULL DEFAULT 8 CHECK (floors=8),
  units_per_floor INTEGER NOT NULL DEFAULT 4 CHECK (units_per_floor=4),
  notes TEXT NOT NULL DEFAULT '',
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO building_settings(id,building_name,address,building_type,floors,units_per_floor,notes,updated_at)
VALUES(1,'نیکا','','mixed',8,4,'',strftime('%Y-%m-%dT%H:%M:%SZ','now'));
