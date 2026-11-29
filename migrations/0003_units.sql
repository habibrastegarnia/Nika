CREATE TABLE units (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  floor INTEGER NOT NULL CHECK (floor BETWEEN 1 AND 8),
  area_sqm REAL CHECK (area_sqm IS NULL OR area_sqm > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at TEXT NOT NULL
);

CREATE TABLE unit_memberships (
  id INTEGER PRIMARY KEY,
  unit_id INTEGER NOT NULL REFERENCES units(id) ON DELETE RESTRICT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  relation TEXT NOT NULL CHECK (relation IN ('owner','resident')),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  CHECK (valid_to IS NULL OR valid_to > valid_from)
);
CREATE UNIQUE INDEX ux_unit_membership_current ON unit_memberships(unit_id,relation) WHERE valid_to IS NULL;
CREATE INDEX ix_unit_membership_unit ON unit_memberships(unit_id,relation,valid_to);
CREATE INDEX ix_unit_membership_user ON unit_memberships(user_id,valid_to);

CREATE TRIGGER trg_membership_overlap_ins
BEFORE INSERT ON unit_memberships
WHEN EXISTS (
 SELECT 1 FROM unit_memberships m
 WHERE m.unit_id=NEW.unit_id AND m.relation=NEW.relation
 AND (m.valid_to IS NULL OR m.valid_to>NEW.valid_from)
 AND (NEW.valid_to IS NULL OR m.valid_from<NEW.valid_to)
)
BEGIN SELECT RAISE(ABORT,'MEMBERSHIP_PERIOD_OVERLAP'); END;

CREATE TRIGGER trg_membership_overlap_upd
BEFORE UPDATE ON unit_memberships
WHEN EXISTS (
 SELECT 1 FROM unit_memberships m
 WHERE m.id<>NEW.id AND m.unit_id=NEW.unit_id AND m.relation=NEW.relation
 AND (m.valid_to IS NULL OR m.valid_to>NEW.valid_from)
 AND (NEW.valid_to IS NULL OR m.valid_from<NEW.valid_to)
)
BEGIN SELECT RAISE(ABORT,'MEMBERSHIP_PERIOD_OVERLAP'); END;

-- Chair candidates must be current owners or residents of this building.
CREATE TRIGGER trg_ct_to_eligible
BEFORE INSERT ON chair_transfers
WHEN NOT EXISTS (
 SELECT 1 FROM unit_memberships m
 WHERE m.user_id=NEW.to_user_id AND m.valid_from<=NEW.requested_at
   AND (m.valid_to IS NULL OR m.valid_to>NEW.requested_at)
)
BEGIN SELECT RAISE(ABORT,'CHAIR_SUCCESSOR_NOT_ELIGIBLE'); END;

CREATE TRIGGER trg_ct_complete_eligible
BEFORE UPDATE OF status ON chair_transfers
WHEN NEW.status='completed' AND NOT EXISTS (
 SELECT 1 FROM unit_memberships m
 WHERE m.user_id=NEW.to_user_id AND m.valid_from<=NEW.completed_at
   AND (m.valid_to IS NULL OR m.valid_to>NEW.completed_at)
)
BEGIN SELECT RAISE(ABORT,'CHAIR_SUCCESSOR_NOT_ELIGIBLE'); END;

-- Canonical 32-unit building structure: floors 1-8, units 01-04.
WITH RECURSIVE floors(f) AS (SELECT 1 UNION ALL SELECT f+1 FROM floors WHERE f<8),
slots(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM slots WHERE n<4)
INSERT INTO units(code,floor,created_at)
SELECT printf('%d%02d',f*100/100,n),f,strftime('%Y-%m-%dT%H:%M:%SZ','now')
FROM floors CROSS JOIN slots;
