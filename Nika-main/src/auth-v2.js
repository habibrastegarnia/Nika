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
      WHERE ur.user_id=? AND ur.revoked_at IS NULL ORDER BY r.code`).bind(userId).all(),
    db.prepare('SELECT id FROM chair_tenures WHERE user_id=? AND ended_at IS NULL AND started_at<=?')
      .bind(userId, now).first(),
    db.prepare(`SELECT u.id AS unit_id,u.code AS unit_code,m.relation,m.valid_from,m.valid_to
      FROM unit_memberships m JOIN units u ON u.id=m.unit_id
      WHERE m.user_id=? AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?)
      ORDER BY m.valid_from DESC`).bind(userId, now, now).all(),
    db.prepare(`SELECT r.code FROM manager_delegations d
      JOIN roles r ON r.id=d.delegator_role_id
      JOIN users owner ON owner.id=d.delegator_user_id AND owner.status='active'
      JOIN user_roles ur ON ur.user_id=owner.id AND ur.role_id=r.id AND ur.revoked_at IS NULL
      WHERE d.delegate_user_id=? AND d.enabled=1
        AND r.code IN ('board_member','exec_manager','finance_manager')
      ORDER BY r.code`).bind(userId).all()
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
