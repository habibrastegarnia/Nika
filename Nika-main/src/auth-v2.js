// Isolated v2 identity/session reader. Not wired into legacy routes yet.
const ISO = seconds => new Date(seconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

export async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(String(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export async function loadUserV2(db, userId, nowSeconds = Math.floor(Date.now() / 1000)) {
  const now = ISO(nowSeconds);
  const user = await db.prepare(
    "SELECT id,public_id,username,full_name,phone,email,must_change_password,status FROM users WHERE id=? AND status='active'"
  ).bind(userId).first();
  if (!user) return null;

  const [assigned, chair, membership, delegations] = await Promise.all([
    db.prepare(`SELECT r.code FROM user_roles ur JOIN roles r ON r.id=ur.role_id
      WHERE ur.user_id=? AND ur.granted_at<=? AND (ur.revoked_at IS NULL OR ur.revoked_at>?)
      ORDER BY r.code`).bind(userId, now, now).all(),
    db.prepare('SELECT id FROM chair_tenures WHERE user_id=? AND ended_at IS NULL AND started_at<=?')
      .bind(userId, now).first(),
    db.prepare(`SELECT u.id AS unit_id,u.code AS unit_code,m.relation,m.valid_from,m.valid_to
      FROM unit_memberships m JOIN units u ON u.id=m.unit_id
      WHERE m.user_id=? AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?)
      ORDER BY m.valid_from DESC`).bind(userId, now, now).all(),
    db.prepare(`SELECT r.code FROM manager_delegations d
      JOIN roles r ON r.id=d.delegator_role_id
      JOIN users owner ON owner.id=d.delegator_user_id AND owner.status='active'
      JOIN user_roles ur ON ur.user_id=owner.id AND ur.role_id=r.id
        AND ur.granted_at<=? AND (ur.revoked_at IS NULL OR ur.revoked_at>?)
      WHERE d.delegate_user_id=? AND d.enabled=1
        AND r.code IN ('board_member','exec_manager','finance_manager')
      ORDER BY r.code`).bind(now, now, userId).all()
  ]);

  const roles = [...new Set([...(assigned.results || []).map(x => x.code), ...(chair ? ['chair'] : [])])];
  const delegatedRoles = [...new Set((delegations.results || []).map(x => x.code))];
  const allRoleCodes = [...new Set([...roles, ...delegatedRoles])];
  let permissions = [];
  if (allRoleCodes.length) {
    const placeholders = allRoleCodes.map(() => '?').join(',');
    const rows = await db.prepare(`SELECT DISTINCT p.code FROM role_permissions rp
      JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id
      WHERE r.code IN (${placeholders}) ORDER BY p.code`).bind(...allRoleCodes).all();
    permissions = (rows.results || []).map(x => x.code);
  }
  return {
    id: user.id, public_id: user.public_id, username: user.username,
    full_name: user.full_name, phone: user.phone, email: user.email,
    must_change_password: !!user.must_change_password,
    roles, delegatedRoles, permissions,
    unit_memberships: membership.results || []
  };
}

export async function authenticateV2(db, rawToken, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof rawToken !== 'string' || rawToken.length < 32 || rawToken.length > 512) return null;
  const tokenHash = await sha256Hex(rawToken);
  const session = await db.prepare(`SELECT id,user_id,issued_at,expires_at FROM sessions
    WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?`)
    .bind(tokenHash, ISO(nowSeconds)).first();
  if (!session) return null;
  const user = await loadUserV2(db, session.user_id, nowSeconds);
  if (!user) return null;
  return { ...user, session_id: session.id, session_expires_at: session.expires_at };
}

const PBKDF2_MIN_ITERATIONS = 100000;
// workerd documents a 100,000-iteration PBKDF2 guard; see
// https://github.com/cloudflare/workerd/issues/1346 . The public Web Crypto
// reference lists PBKDF2 support but does not publish this numeric ceiling.
const PBKDF2_WORKERS_MAX_ITERATIONS = 100000;

function encodeBase64Url(buffer) {
  let binary = '';
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function derivePasswordHashV2(password, salt, iterations) {
  if (typeof password !== 'string' || password.length < 1 || password.length > 128) {
    throw new TypeError('INVALID_PASSWORD');
  }
  if (typeof salt !== 'string' || salt.length < 16 || salt.length > 256) {
    throw new TypeError('INVALID_PASSWORD_SALT');
  }
  if (!Number.isSafeInteger(iterations) ||
      iterations < PBKDF2_MIN_ITERATIONS ||
      iterations > PBKDF2_WORKERS_MAX_ITERATIONS) {
    throw new RangeError('PASSWORD_ITERATIONS_UNSUPPORTED');
  }
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2',
    salt: new TextEncoder().encode(salt),
    iterations,
    hash: 'SHA-256'
  }, key, 256);
  return encodeBase64Url(bits);
}

// Initial account password is the user's registered mobile number.
// Staging accounts do not require a password change on first login (must_change_password defaults to 0).
export async function deriveInitialMobilePasswordHashV2(mobile, salt) {
  if (typeof mobile !== 'string' || !/^\d{8,15}$/.test(mobile)) {
    throw new TypeError('INVALID_INITIAL_MOBILE_PASSWORD');
  }
  return derivePasswordHashV2(mobile, salt, 100000);
}

export async function verifyPasswordV2(db, userId, password) {
  if (typeof password !== 'string' || password.length < 1 || password.length > 128) return false;
  const row = await db.prepare(
    'SELECT password_hash,password_salt,password_iterations FROM users WHERE id=? AND status=\'active\''
  ).bind(userId).first();
  if (!row) return false;
  const candidate = await derivePasswordHashV2(password, row.password_salt, row.password_iterations);
  if (candidate.length !== row.password_hash.length) return false;
  let difference = 0;
  for (let i = 0; i < candidate.length; i++) {
    difference |= candidate.charCodeAt(i) ^ row.password_hash.charCodeAt(i);
  }
  return difference === 0;
}

// Authenticate with unit-number username and the registered mobile as initial password.
// Returns the raw session token once; only its SHA-256 hash is persisted.
export async function loginV2(db, username, password, {
  nowSeconds = Math.floor(Date.now() / 1000),
  sessionTtlSeconds = 30 * 24 * 60 * 60
} = {}) {
  if (typeof username !== 'string' || !/^\d{1,8}$/.test(username) ||
      typeof password !== 'string' || password.length < 1 || password.length > 128 ||
      !Number.isSafeInteger(nowSeconds) || !Number.isSafeInteger(sessionTtlSeconds) ||
      sessionTtlSeconds < 60 || sessionTtlSeconds > 90 * 24 * 60 * 60) return null;

  // A unit has both an owner and a resident; both accounts intentionally share
  // the unit-number username. The registered mobile distinguishes the account.
  const now = ISO(nowSeconds);
  const candidates = await db.prepare(`SELECT DISTINCT u.id FROM users u
    JOIN unit_memberships m ON m.user_id=u.id
    JOIN units un ON un.id=m.unit_id
    WHERE u.username=? AND u.status='active' AND un.code=?
      AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?)
    ORDER BY u.id`).bind(username, username, now, now).all();
  let accountId = null;
  for (const candidate of candidates.results || []) {
    if (await verifyPasswordV2(db, candidate.id, password)) {
      accountId = candidate.id;
      break;
    }
  }
  if (accountId === null) return null;

  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  const token = encodeBase64Url(random);
  const issuedAt = ISO(nowSeconds);
  const expiresAt = ISO(nowSeconds + sessionTtlSeconds);
  const tokenHash = await sha256Hex(token);
  await db.prepare(
    'INSERT INTO sessions (user_id,token_hash,issued_at,expires_at) VALUES (?,?,?,?)'
  ).bind(accountId, tokenHash, issuedAt, expiresAt).run();

  const user = await loadUserV2(db, accountId, nowSeconds);
  if (!user) return null;
  return { user, token, session_expires_at: expiresAt };
}

function randomHexV2(byteLength) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

// Creates one owner or resident account in the isolated v2 database.
// The unit number is the username; the registered mobile is the initial password.
// User, role and membership are committed together through D1 batch.
export async function provisionUnitMemberV2(db, {
  unitCode, relation, fullName, mobile, createdBy = null,
  validFrom = ISO(Math.floor(Date.now() / 1000))
}) {
  if (typeof unitCode !== 'string' || !/^\d{3}$/.test(unitCode) ||
      !['owner', 'resident'].includes(relation) ||
      typeof fullName !== 'string' || fullName.trim().length < 2 || fullName.trim().length > 120 ||
      typeof mobile !== 'string' || !/^\d{8,15}$/.test(mobile) ||
      (createdBy !== null && (!Number.isSafeInteger(createdBy) || createdBy < 1)) ||
      typeof validFrom !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(validFrom)) {
    throw new TypeError('INVALID_UNIT_MEMBER');
  }

  const unit = await db.prepare("SELECT id FROM units WHERE code=? AND status='active'")
    .bind(unitCode).first();
  if (!unit) throw new Error('UNIT_NOT_FOUND');

  const role = await db.prepare("SELECT id FROM roles WHERE code=? AND is_assignable=1")
    .bind(relation).first();
  if (!role) throw new Error('UNIT_ROLE_NOT_AVAILABLE');

  const membershipCheckAt = ISO(Math.floor(Date.now() / 1000));
  const current = await db.prepare(
    'SELECT id FROM unit_memberships WHERE unit_id=? AND relation=? AND valid_from<=? AND (valid_to IS NULL OR valid_to>?)'
  ).bind(unit.id, relation, membershipCheckAt, membershipCheckAt).first();
  if (current) throw new Error('CURRENT_UNIT_MEMBER_EXISTS');

  const salt = randomHexV2(32);
  const passwordHash = await deriveInitialMobilePasswordHashV2(mobile, salt);
  const publicId = randomHexV2(16);
  const now = ISO(Math.floor(Date.now() / 1000));

  await db.batch([
    db.prepare(`INSERT INTO users
      (public_id,username,full_name,phone,password_hash,password_salt,password_iterations,
       must_change_password,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,100000,0,'active',?,?)`)
      .bind(publicId, unitCode, fullName.trim(), mobile, passwordHash, salt, now, now),
    db.prepare(`INSERT INTO user_roles(user_id,role_id,granted_by,granted_at)
      SELECT id,?,?,? FROM users WHERE public_id=?`)
      .bind(role.id, createdBy, validFrom, publicId),
    db.prepare(`INSERT INTO unit_memberships(unit_id,user_id,relation,valid_from,created_by,created_at)
      SELECT ?,id,?,?,?,? FROM users WHERE public_id=?`)
      .bind(unit.id, relation, validFrom, createdBy, now, publicId)
  ]);

  return { public_id: publicId, username: unitCode, relation, unit_code: unitCode,
    must_change_password: false };
}


const MANAGEMENT_ROLE_CODES = new Set(['board_member', 'exec_manager', 'finance_manager', 'janitor']);

// The caller ID must come from authenticateV2's verified session result.
// Authority is rechecked against the current chair tenure on every write.
async function assertCurrentChairV2(db, actorUserId, now) {
  if (!Number.isSafeInteger(actorUserId) || actorUserId < 1) throw new Error('CHAIR_AUTH_REQUIRED');
  const chair = await db.prepare(`SELECT id FROM chair_tenures
    WHERE user_id=? AND ended_at IS NULL AND started_at<=?`)
    .bind(actorUserId, now).first();
  if (!chair) throw new Error('CHAIR_AUTH_REQUIRED');
}

async function changeManagementRoleV2(db, {
  actorUserId, targetUserId, roleCode, nowSeconds = Math.floor(Date.now() / 1000), revoke = false
}) {
  if (!Number.isSafeInteger(targetUserId) || targetUserId < 1 ||
      !MANAGEMENT_ROLE_CODES.has(roleCode) || !Number.isSafeInteger(nowSeconds)) {
    throw new TypeError('INVALID_MANAGEMENT_ROLE_CHANGE');
  }
  const now = ISO(nowSeconds);
  await assertCurrentChairV2(db, actorUserId, now);

  const target = await db.prepare("SELECT id FROM users WHERE id=? AND status='active'")
    .bind(targetUserId).first();
  if (!target) throw new Error('TARGET_USER_NOT_ACTIVE');

  const membership = await db.prepare(`SELECT id FROM unit_memberships
    WHERE user_id=? AND valid_from<=? AND (valid_to IS NULL OR valid_to>?) LIMIT 1`)
    .bind(targetUserId, now, now).first();
  if (!membership) throw new Error('TARGET_HAS_NO_CURRENT_UNIT');

  const role = await db.prepare('SELECT id FROM roles WHERE code=? AND is_assignable=1')
    .bind(roleCode).first();
  if (!role) throw new Error('MANAGEMENT_ROLE_NOT_ASSIGNABLE');

  if (revoke) {
    const result = await db.prepare(`UPDATE user_roles SET revoked_at=?,revoked_by=?
      WHERE user_id=? AND role_id=? AND revoked_at IS NULL`)
      .bind(now, actorUserId, targetUserId, role.id).run();
    if (!result?.meta?.changes) throw new Error('ACTIVE_ROLE_NOT_FOUND');
    return { target_user_id: targetUserId, role_code: roleCode, revoked: true };
  }

  const existing = await db.prepare(`SELECT id FROM user_roles
    WHERE user_id=? AND role_id=? AND revoked_at IS NULL`)
    .bind(targetUserId, role.id).first();
  if (existing) throw new Error('ROLE_ALREADY_ASSIGNED');

  await db.prepare(`INSERT INTO user_roles(user_id,role_id,granted_by,granted_at)
    VALUES(?,?,?,?)`).bind(targetUserId, role.id, actorUserId, now).run();
  return { target_user_id: targetUserId, role_code: roleCode, assigned: true };
}

export async function assignManagementRoleV2(db, input) {
  return changeManagementRoleV2(db, input);
}

export async function revokeManagementRoleV2(db, input) {
  return changeManagementRoleV2(db, { ...input, revoke: true });
}


// Complete a chair succession as one D1 batch. The database triggers close
// the previous tenure; the final statement opens the successor's tenure.
export async function transferChairV2(db, {
  actorUserId, successorUserId, nowSeconds = Math.floor(Date.now() / 1000)
}) {
  if (!Number.isSafeInteger(actorUserId) || actorUserId < 1 ||
      !Number.isSafeInteger(successorUserId) || successorUserId < 1 ||
      actorUserId === successorUserId || !Number.isSafeInteger(nowSeconds)) {
    throw new TypeError('INVALID_CHAIR_TRANSFER');
  }
  const now = ISO(nowSeconds);
  const statements = [
    db.prepare(`INSERT INTO chair_transfers
      (kind,from_tenure_id,from_user_id,to_user_id,status,requested_by,requested_at)
      SELECT 'succession',t.id,t.user_id,?,'pending',?,?
      FROM chair_tenures t
      WHERE t.user_id=? AND t.ended_at IS NULL AND t.started_at<=?
        AND EXISTS(SELECT 1 FROM users u WHERE u.id=? AND u.status='active')
        AND EXISTS(SELECT 1 FROM unit_memberships m WHERE m.user_id=?
          AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?))
        AND EXISTS(SELECT 1 FROM chair_tenures c WHERE c.user_id=?
          AND c.ended_at IS NULL AND c.started_at<=?)`)
      .bind(successorUserId, actorUserId, now, actorUserId, now,
        successorUserId, successorUserId, now, now, actorUserId, now),
    db.prepare(`UPDATE chair_transfers SET status='completed',completed_at=?
      WHERE id=(SELECT id FROM chair_transfers WHERE kind='succession'
        AND status='pending' AND requested_by=? AND to_user_id=?
        ORDER BY id DESC LIMIT 1)`)
      .bind(now, actorUserId, successorUserId),
    db.prepare(`INSERT INTO chair_tenures(user_id,started_at,granted_by_transfer_id)
      SELECT to_user_id,completed_at,id FROM chair_transfers
      WHERE id=(SELECT MAX(id) FROM chair_transfers WHERE kind='succession'
        AND status='completed' AND requested_by=? AND to_user_id=? AND completed_at=?)`)
      .bind(actorUserId, successorUserId, now)
  ];
  const results = await db.batch(statements);
  if (!results?.[0]?.meta?.changes || !results?.[1]?.meta?.changes ||
      !results?.[2]?.meta?.changes) {
    throw new Error('CHAIR_TRANSFER_NOT_COMPLETED');
  }
  return {
    from_user_id: actorUserId,
    to_user_id: successorUserId,
    started_at: now,
    completed: true
  };
}


// Replace the current owner/resident while preserving the former member's
// user row and all financial/history references. Former memberships are closed,
// never deleted. The active chair must be transferred before replacing their
// membership.
export async function replaceUnitMemberV2(db, {
  actorUserId, unitCode, relation, fullName, mobile,
  effectiveAt = ISO(Math.floor(Date.now() / 1000)),
  nowSeconds = Math.floor(Date.now() / 1000)
}) {
  if (!Number.isSafeInteger(actorUserId) || actorUserId < 1 ||
      typeof unitCode !== 'string' || !/^\d{3}$/.test(unitCode) ||
      !['owner', 'resident'].includes(relation) ||
      typeof fullName !== 'string' || fullName.trim().length < 2 || fullName.trim().length > 120 ||
      typeof mobile !== 'string' || !/^\d{8,15}$/.test(mobile) ||
      typeof effectiveAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(effectiveAt) ||
      !Number.isSafeInteger(nowSeconds)) {
    throw new TypeError('INVALID_UNIT_MEMBER_REPLACEMENT');
  }
  const now = ISO(nowSeconds);
  await assertCurrentChairV2(db, actorUserId, now);

  const unit = await db.prepare("SELECT id FROM units WHERE code=? AND status='active'")
    .bind(unitCode).first();
  if (!unit) throw new Error('UNIT_NOT_FOUND');

  const current = await db.prepare(`SELECT m.id,m.user_id FROM unit_memberships m
    WHERE m.unit_id=? AND m.relation=? AND m.valid_from<=?
      AND (m.valid_to IS NULL OR m.valid_to>?) LIMIT 1`)
    .bind(unit.id, relation, effectiveAt, effectiveAt).first();
  if (!current) throw new Error('CURRENT_UNIT_MEMBER_NOT_FOUND');
  if (current.user_id === actorUserId) throw new Error('CHAIR_SUCCESSION_REQUIRED');

  const activeChair = await db.prepare(`SELECT id FROM chair_tenures
    WHERE user_id=? AND ended_at IS NULL AND started_at<=?`)
    .bind(current.user_id, effectiveAt).first();
  if (activeChair) throw new Error('CHAIR_SUCCESSION_REQUIRED');

  const role = await db.prepare("SELECT id FROM roles WHERE code=? AND is_assignable=1")
    .bind(relation).first();
  if (!role) throw new Error('UNIT_ROLE_NOT_AVAILABLE');

  const salt = randomHexV2(32);
  const passwordHash = await deriveInitialMobilePasswordHashV2(mobile, salt);
  const publicId = randomHexV2(16);
  const statements = [
    db.prepare(`UPDATE unit_memberships SET valid_to=?
      WHERE id=? AND (valid_to IS NULL OR valid_to>?)`).bind(effectiveAt, current.id, effectiveAt),
    db.prepare(`UPDATE user_roles SET revoked_at=?,revoked_by=?
      WHERE user_id=? AND role_id=? AND revoked_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM unit_memberships m
          WHERE m.user_id=? AND m.relation=? AND m.valid_from<=?
            AND (m.valid_to IS NULL OR m.valid_to>?))`)
      .bind(effectiveAt, actorUserId, current.user_id, role.id,
        current.user_id, relation, effectiveAt, effectiveAt),
    db.prepare(`UPDATE user_roles SET revoked_at=?,revoked_by=?
      WHERE user_id=? AND revoked_at IS NULL
        AND role_id IN (SELECT id FROM roles WHERE code IN
          ('board_member','exec_manager','finance_manager','janitor'))
        AND NOT EXISTS (SELECT 1 FROM unit_memberships m
          WHERE m.user_id=? AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?))`)
      .bind(effectiveAt, actorUserId, current.user_id, current.user_id, effectiveAt, effectiveAt),
    db.prepare(`INSERT INTO users
      (public_id,username,full_name,phone,password_hash,password_salt,password_iterations,
       must_change_password,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,100000,0,'active',?,?)`)
      .bind(publicId, unitCode, fullName.trim(), mobile, passwordHash, salt, now, now),
    db.prepare(`INSERT INTO user_roles(user_id,role_id,granted_by,granted_at)
      SELECT id,?,?,? FROM users WHERE public_id=?`)
      .bind(role.id, actorUserId, effectiveAt, publicId),
    db.prepare(`INSERT INTO unit_memberships(unit_id,user_id,relation,valid_from,created_by,created_at)
      SELECT ?,id,?,?,?,? FROM users WHERE public_id=?`)
      .bind(unit.id, relation, effectiveAt, actorUserId, now, publicId)
  ];
  const results = await db.batch(statements);
  if (!results?.[0]?.meta?.changes || !results?.[3]?.meta?.changes ||
      !results?.[4]?.meta?.changes || !results?.[5]?.meta?.changes) {
    throw new Error('UNIT_MEMBER_REPLACEMENT_NOT_COMPLETED');
  }
  return {
    unit_code: unitCode, relation, former_user_id: current.user_id,
    new_public_id: publicId, effective_at: effectiveAt,
    former_account_preserved: true
  };
}


// A signed-in member may update their own contact/profile details. Account IDs
// are supplied from the verified session, never from an untrusted form field.
export async function updateMyProfileV2(db, {
  userId, fullName, phone = null, email = null,
  nowSeconds = Math.floor(Date.now() / 1000)
}) {
  if (!Number.isSafeInteger(userId) || userId < 1 ||
      typeof fullName !== 'string' || fullName.trim().length < 2 || fullName.trim().length > 120 ||
      (phone !== null && (typeof phone !== 'string' || !/^\d{8,15}$/.test(phone))) ||
      (email !== null && (typeof email !== 'string' || email.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) ||
      !Number.isSafeInteger(nowSeconds)) {
    throw new TypeError('INVALID_PROFILE_UPDATE');
  }
  const result = await db.prepare(`UPDATE users SET full_name=?,phone=?,email=?,updated_at=?
    WHERE id=? AND status='active'`)
    .bind(fullName.trim(), phone, email, ISO(nowSeconds), userId).run();
  if (!result?.meta?.changes) throw new Error('ACTIVE_ACCOUNT_NOT_FOUND');
  return { user_id: userId, full_name: fullName.trim(), phone, email, updated: true };
}

// Password changes are optional. A successful change invalidates every other
// login session but keeps the current verified session alive.
export async function changeMyPasswordV2(db, {
  userId, currentPassword, newPassword,
  currentSessionId = null,
  nowSeconds = Math.floor(Date.now() / 1000)
}) {
  if (!Number.isSafeInteger(userId) || userId < 1 ||
      typeof currentPassword !== 'string' || currentPassword.length < 1 || currentPassword.length > 128 ||
      typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128 ||
      currentPassword === newPassword ||
      (currentSessionId !== null && (!Number.isSafeInteger(currentSessionId) || currentSessionId < 1)) ||
      !Number.isSafeInteger(nowSeconds)) {
    throw new TypeError('INVALID_PASSWORD_CHANGE');
  }
  if (!await verifyPasswordV2(db, userId, currentPassword)) {
    throw new Error('CURRENT_PASSWORD_INCORRECT');
  }
  const salt = randomHexV2(32);
  const hash = await derivePasswordHashV2(newPassword, salt, PBKDF2_MIN_ITERATIONS);
  const now = ISO(nowSeconds);
  const statements = [
    db.prepare(`UPDATE users SET password_hash=?,password_salt=?,password_iterations=?,
      must_change_password=0,updated_at=? WHERE id=? AND status='active'`)
      .bind(hash, salt, PBKDF2_MIN_ITERATIONS, now, userId),
    db.prepare(`UPDATE sessions SET revoked_at=?
      WHERE user_id=? AND revoked_at IS NULL AND (? IS NULL OR id<>?)`)
      .bind(now, userId, currentSessionId, currentSessionId)
  ];
  const results = await db.batch(statements);
  if (!results?.[0]?.meta?.changes) throw new Error('PASSWORD_CHANGE_NOT_COMPLETED');
  return { user_id: userId, changed: true, other_sessions_revoked: true };
}

// Explicit sign-out: revoke only the session being used.
export async function logoutV2(db, {
  userId, sessionId, nowSeconds = Math.floor(Date.now() / 1000)
}) {
  if (!Number.isSafeInteger(userId) || userId < 1 ||
      !Number.isSafeInteger(sessionId) || sessionId < 1 ||
      !Number.isSafeInteger(nowSeconds)) throw new TypeError('INVALID_LOGOUT');
  const result = await db.prepare(`UPDATE sessions SET revoked_at=?
    WHERE id=? AND user_id=? AND revoked_at IS NULL`)
    .bind(ISO(nowSeconds), sessionId, userId).run();
  if (!result?.meta?.changes) throw new Error('ACTIVE_SESSION_NOT_FOUND');
  return { logged_out: true, session_id: sessionId };
}

// Revoke every active login session for a member, including the current one.
export async function logoutAllSessionsV2(db, {
  userId, nowSeconds = Math.floor(Date.now() / 1000)
}) {
  if (!Number.isSafeInteger(userId) || userId < 1 || !Number.isSafeInteger(nowSeconds)) {
    throw new TypeError('INVALID_SESSION_REVOCATION');
  }
  const result = await db.prepare(`UPDATE sessions SET revoked_at=?
    WHERE user_id=? AND revoked_at IS NULL`)
    .bind(ISO(nowSeconds), userId).run();
  return { user_id: userId, revoked_sessions: result?.meta?.changes || 0 };
}


// Bulk initial enrollment for the canonical 32-unit building. This is a
// chair-only operation and creates only the owner/resident records supplied;
// it never invents names, phone numbers, or missing occupants.
export async function provisionBuildingMembersV2(db, {
  actorUserId, members, nowSeconds = Math.floor(Date.now() / 1000)
}) {
  if (!Number.isSafeInteger(actorUserId) || actorUserId < 1 ||
      !Array.isArray(members) || members.length < 1 || members.length > 64 ||
      !Number.isSafeInteger(nowSeconds)) {
    throw new TypeError('INVALID_BUILDING_ENROLLMENT');
  }
  const now = ISO(nowSeconds);
  await assertCurrentChairV2(db, actorUserId, now);

  const seen = new Set();
  for (const member of members) {
    if (!member || typeof member.unitCode !== 'string' || !/^([1-8])0[1-4]$/.test(member.unitCode) ||
        !['owner', 'resident'].includes(member.relation) ||
        typeof member.fullName !== 'string' || member.fullName.trim().length < 2 ||
        member.fullName.trim().length > 120 ||
        typeof member.mobile !== 'string' || !/^\d{8,15}$/.test(member.mobile)) {
      throw new TypeError('INVALID_BUILDING_MEMBER');
    }
    const key = member.unitCode + ':' + member.relation;
    if (seen.has(key)) throw new Error('DUPLICATE_UNIT_RELATION');
    seen.add(key);
  }

  const uniqueUnitCodes = [...new Set(members.map(x => x.unitCode))];
  const unitRows = await db.prepare(`SELECT id,code FROM units WHERE status='active' AND code IN (${uniqueUnitCodes.map(() => '?').join(',')})`)
    .bind(...uniqueUnitCodes).all();
  const unitIds = new Map((unitRows.results || []).map(x => [x.code, x.id]));
  if ([...new Set(members.map(x => x.unitCode))].some(code => !unitIds.has(code))) {
    throw new Error('UNIT_NOT_FOUND');
  }
  const roleRows = await db.prepare("SELECT id,code FROM roles WHERE is_assignable=1 AND code IN ('owner','resident')").bind().all();
  const roleIds = new Map((roleRows.results || []).map(x => [x.code, x.id]));
  if (!roleIds.has('owner') || !roleIds.has('resident')) throw new Error('UNIT_ROLE_NOT_AVAILABLE');

  const existing = await db.prepare(`SELECT u.code AS unit_code,m.relation
    FROM unit_memberships m JOIN units u ON u.id=m.unit_id
    WHERE (m.valid_to IS NULL OR m.valid_to>?) AND (${members.map(() => '(u.code=? AND m.relation=?)').join(' OR ')})`)
    .bind(now, ...members.flatMap(x => [x.unitCode, x.relation])).all();
  const occupied = new Set((existing.results || []).map(x => x.unit_code + ':' + x.relation));
  if (members.some(x => occupied.has(x.unitCode + ':' + x.relation))) {
    throw new Error('CURRENT_UNIT_MEMBER_EXISTS');
  }

  const statements = [];
  const publicIds = [];
  for (const member of members) {
    const salt = randomHexV2(32);
    const passwordHash = await deriveInitialMobilePasswordHashV2(member.mobile, salt);
    const publicId = randomHexV2(16);
    publicIds.push(publicId);
    statements.push(
      db.prepare(`INSERT INTO users
        (public_id,username,full_name,phone,password_hash,password_salt,password_iterations,
         must_change_password,status,created_at,updated_at)
        VALUES (?,?,?,?,?,?,100000,0,'active',?,?)`)
        .bind(publicId, member.unitCode, member.fullName.trim(), member.mobile, passwordHash, salt, now, now),
      db.prepare(`INSERT INTO user_roles(user_id,role_id,granted_by,granted_at)
        SELECT id,?,?,? FROM users WHERE public_id=?`)
        .bind(roleIds.get(member.relation), actorUserId, now, publicId),
      db.prepare(`INSERT INTO unit_memberships(unit_id,user_id,relation,valid_from,created_by,created_at)
        SELECT ?,id,?,?,?,? FROM users WHERE public_id=?`)
        .bind(unitIds.get(member.unitCode), member.relation, now, actorUserId, now, publicId)
    );
  }
  const results = await db.batch(statements);
  if (!Array.isArray(results) || results.length !== statements.length ||
      results.some(result => !result?.meta?.changes)) {
    throw new Error('BUILDING_ENROLLMENT_NOT_COMPLETED');
  }
  return {
    created: members.length,
    owners: members.filter(x => x.relation === 'owner').length,
    residents: members.filter(x => x.relation === 'resident').length,
    unit_codes: [...new Set(members.map(x => x.unitCode))],
    must_change_password: false
  };
}


// First chair bootstrap: the one-time raw token is compared only by its hash.
// The grant itself must be created by a trusted operator in the isolated DB.
export async function completeChairBootstrapV2(db, {
  bootstrapToken, userId, nowSeconds = Math.floor(Date.now() / 1000)
}) {
  if (typeof bootstrapToken !== 'string' || bootstrapToken.length < 24 ||
      bootstrapToken.length > 256 || !Number.isSafeInteger(userId) || userId < 1 ||
      !Number.isSafeInteger(nowSeconds)) {
    throw new TypeError('INVALID_CHAIR_BOOTSTRAP');
  }
  const now = ISO(nowSeconds);
  const tokenHash = await sha256Hex(bootstrapToken);
  const results = await db.batch([
    db.prepare(`INSERT INTO chair_transfers
      (kind,to_user_id,bootstrap_grant_id,status,requested_by,requested_at)
      SELECT 'bootstrap',u.id,g.id,'pending',u.id,?
      FROM users u JOIN bootstrap_grants g
        ON g.token_hash=? AND g.consumed_at IS NULL AND g.expires_at>?
      WHERE u.id=? AND u.status='active'
        AND EXISTS(SELECT 1 FROM unit_memberships m
          WHERE m.user_id=u.id AND m.valid_from<=?
            AND (m.valid_to IS NULL OR m.valid_to>?))
        AND NOT EXISTS(SELECT 1 FROM chair_tenures WHERE ended_at IS NULL)`)
      .bind(now, tokenHash, now, userId, now, now),
    db.prepare(`UPDATE chair_transfers SET status='completed',completed_at=?
      WHERE kind='bootstrap' AND status='pending' AND to_user_id=?
        AND bootstrap_grant_id=(SELECT id FROM bootstrap_grants
          WHERE token_hash=? AND consumed_at IS NULL)`)
      .bind(now, userId, tokenHash),
    db.prepare(`INSERT INTO chair_tenures(user_id,started_at,granted_by_transfer_id)
      SELECT to_user_id,completed_at,id FROM chair_transfers
      WHERE kind='bootstrap' AND status='completed' AND to_user_id=?
        AND bootstrap_grant_id=(SELECT consumed_by_transfer_id FROM bootstrap_grants
          WHERE token_hash=? AND consumed_at=?)`)
      .bind(userId, tokenHash, now)
  ]);
  if (!Array.isArray(results) || results.length !== 3 ||
      results.some(result => !result?.meta?.changes)) {
    throw new Error('CHAIR_BOOTSTRAP_NOT_COMPLETED');
  }
  return { user_id: userId, role: 'chair', started_at: now, completed: true };
}


// Create the first building member and chair in one atomic D1 batch.
// The one-time bootstrap secret is supplied by the deployment environment,
// while only its SHA-256 hash is written to the isolated database.
export async function bootstrapInitialChairV2(db, {
  bootstrapToken, unitCode, relation, fullName, mobile,
  nowSeconds = Math.floor(Date.now() / 1000)
}) {
  if (typeof bootstrapToken !== 'string' || bootstrapToken.length < 24 || bootstrapToken.length > 256 ||
      typeof unitCode !== 'string' || !/^([1-8])0[1-4]$/.test(unitCode) ||
      !['owner', 'resident'].includes(relation) ||
      typeof fullName !== 'string' || fullName.trim().length < 2 || fullName.trim().length > 120 ||
      typeof mobile !== 'string' || !/^\d{8,15}$/.test(mobile) ||
      !Number.isSafeInteger(nowSeconds)) throw new TypeError('INVALID_INITIAL_CHAIR');
  const unit = await db.prepare("SELECT id FROM units WHERE code=? AND status='active'").bind(unitCode).first();
  if (!unit) throw new Error('UNIT_NOT_FOUND');
  const now = ISO(nowSeconds);
  const expires = ISO(nowSeconds + 600);
  const tokenHash = await sha256Hex(bootstrapToken);
  const salt = randomHexV2(32);
  const passwordHash = await deriveInitialMobilePasswordHashV2(mobile, salt);
  const publicId = randomHexV2(16);
  const results = await db.batch([
    db.prepare(`INSERT INTO bootstrap_grants(token_hash,created_at,expires_at)
      SELECT ?,?,? WHERE NOT EXISTS(SELECT 1 FROM users)
        AND NOT EXISTS(SELECT 1 FROM chair_tenures WHERE ended_at IS NULL)`)
      .bind(tokenHash, now, expires),
    db.prepare(`INSERT INTO users
      (public_id,username,full_name,phone,password_hash,password_salt,password_iterations,
       must_change_password,status,created_at,updated_at)
      SELECT ?,?,?,?,?,?,100000,0,'active',?,?
      WHERE NOT EXISTS(SELECT 1 FROM users)
        AND EXISTS(SELECT 1 FROM bootstrap_grants WHERE token_hash=? AND consumed_at IS NULL)`)
      .bind(publicId, unitCode, fullName.trim(), mobile, passwordHash, salt, now, now, tokenHash),
    db.prepare(`INSERT INTO user_roles(user_id,role_id,granted_at)
      SELECT u.id,r.id,? FROM users u JOIN roles r ON r.code=?
      WHERE u.public_id=? AND r.is_assignable=1`)
      .bind(now, relation, publicId),
    db.prepare(`INSERT INTO unit_memberships(unit_id,user_id,relation,valid_from,created_at)
      SELECT ?,u.id,?,?,? FROM users u WHERE u.public_id=?`)
      .bind(unit.id, relation, now, now, publicId),
    db.prepare(`INSERT INTO chair_transfers(kind,to_user_id,bootstrap_grant_id,status,requested_by,requested_at)
      SELECT 'bootstrap',u.id,g.id,'pending',u.id,?
      FROM users u JOIN bootstrap_grants g ON g.token_hash=?
      WHERE u.public_id=? AND g.consumed_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM chair_tenures WHERE ended_at IS NULL)`)
      .bind(now, tokenHash, publicId),
    db.prepare(`UPDATE chair_transfers SET status='completed',completed_at=?
      WHERE kind='bootstrap' AND status='pending' AND to_user_id=(SELECT id FROM users WHERE public_id=?)
        AND bootstrap_grant_id=(SELECT id FROM bootstrap_grants WHERE token_hash=? AND consumed_at IS NULL)`)
      .bind(now, publicId, tokenHash),
    db.prepare(`INSERT INTO chair_tenures(user_id,started_at,granted_by_transfer_id)
      SELECT to_user_id,completed_at,id FROM chair_transfers
      WHERE kind='bootstrap' AND status='completed' AND to_user_id=(SELECT id FROM users WHERE public_id=?)
        AND completed_at=?`)
      .bind(publicId, now)
  ]);
  if (!Array.isArray(results) || results.length !== 7 || results.some(x => !x?.meta?.changes)) {
    throw new Error('INITIAL_CHAIR_BOOTSTRAP_NOT_COMPLETED');
  }
  const user = await loadUserV2(db, (await db.prepare('SELECT id FROM users WHERE public_id=?').bind(publicId).first()).id, nowSeconds);
  return { user, completed: true };
}
