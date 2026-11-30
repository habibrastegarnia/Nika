import test from 'node:test';
import assert from 'node:assert/strict';
import { authenticateV2, loadUserV2, sha256Hex, derivePasswordHashV2, deriveInitialMobilePasswordHashV2, verifyPasswordV2 } from '../src/auth-v2.js';

const NOW = 1796000000;
const nowIso = new Date(NOW * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

function fakeDb({ user = null, session = null, assigned = [], chair = null, memberships = [], delegations = [], permissionRows = [] } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return { bind(...args) {
        return {
          async first() {
            calls.push({ sql, args, kind: 'first' });
            if (sql.includes('FROM users WHERE id=')) return user;
            if (sql.includes('FROM chair_tenures')) return chair;
            if (sql.includes('FROM sessions')) {
              if (!session || args[0] !== session.token_hash || args[1] !== nowIso) return null;
              return session;
            }
            return null;
          },
          async all() {
            calls.push({ sql, args, kind: 'all' });
            if (sql.includes('FROM user_roles ur')) return { results: assigned };
            if (sql.includes('FROM unit_memberships')) return { results: memberships };
            if (sql.includes('FROM manager_delegations')) return { results: delegations };
            if (sql.includes('FROM role_permissions')) return { results: permissionRows };
            return { results: [] };
          }
        };
      }};
    }
  };
}

const activeUser = { id: 7, public_id: 'p7', username: '101', full_name: 'کاربر آزمایشی',
  phone: null, email: null, must_change_password: 0, status: 'active' };

test('SHA-256 token hash is lowercase hex and never the raw token', async () => {
  const hash = await sha256Hex('A'.repeat(40));
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.notEqual(hash, 'A'.repeat(40));
});

test('loadUserV2 resolves role codes, chair tenure, permissions and current memberships', async () => {
  const db = fakeDb({ user: activeUser, assigned: [{ code: 'resident' }],
    chair: { id: 3 }, memberships: [{ unit_id: 1, unit_code: '101', relation: 'resident' }],
    delegations: [{ code: 'finance_manager' }],
    permissionRows: [{ code: 'finance.approve' }, { code: 'notices.read' }] });
  const user = await loadUserV2(db, 7, NOW);
  assert.deepEqual(user.roles, ['resident', 'chair']);
  assert.deepEqual(user.delegatedRoles, ['finance_manager']);
  assert.deepEqual(user.permissions, ['finance.approve', 'notices.read']);
  assert.equal(user.unit_memberships[0].unit_code, '101');
  assert.equal(user.must_change_password, false);
});

test('inactive or missing users are not loaded', async () => {
  assert.equal(await loadUserV2(fakeDb({ user: null }), 7, NOW), null);
});

test('authenticateV2 looks up only a token hash and returns no raw token', async () => {
  const token = 'T'.repeat(40), token_hash = await sha256Hex(token);
  const db = fakeDb({ user: activeUser, session: { id: 12, user_id: 7, token_hash, issued_at: nowIso, expires_at: '2027-01-01T00:00:00Z' } });
  const user = await authenticateV2(db, token, NOW);
  assert.equal(user.session_id, 12);
  assert.equal(user.username, '101');
  assert.equal(JSON.stringify(user).includes(token), false);
  assert.ok(db.calls.some(x => x.sql.includes('token_hash=?') && x.args[0] === token_hash));
});

test('malformed token is rejected before any database access', async () => {
  const db = fakeDb();
  assert.equal(await authenticateV2(db, 'short', NOW), null);
  assert.equal(db.calls.length, 0);
});

test('revoked, expired or unknown session cannot authenticate', async () => {
  const token = 'Z'.repeat(40);
  assert.equal(await authenticateV2(fakeDb({ session: null }), token, NOW), null);
});


test('v2 password derivation verifies the correct password and rejects a wrong one', async () => {
  const salt = '0123456789abcdef0123456789abcdef';
  const password_hash = await derivePasswordHashV2('Correct horse battery staple!', salt, 100000);
  const db = { prepare(sql) { return { bind(id) { return { async first() {
    assert.match(sql, /password_iterations/);
    assert.equal(id, 7);
    return { password_hash, password_salt: salt, password_iterations: 100000, status: 'active' };
  } }; } }; } };
  assert.equal(await verifyPasswordV2(db, 7, 'Correct horse battery staple!'), true);
  assert.equal(await verifyPasswordV2(db, 7, 'Wrong password'), false);
});

test('v2 password verifier refuses 600000 iterations before invoking WebCrypto', async () => {
  const db = { prepare() { return { bind() { return { async first() {
    return { password_hash: 'x'.repeat(43), password_salt: '0123456789abcdef',
      password_iterations: 600000, status: 'active' };
  } }; } }; } };
  await assert.rejects(() => verifyPasswordV2(db, 7, 'some password'),
    { name: 'RangeError', message: 'PASSWORD_ITERATIONS_UNSUPPORTED' });
});


test('initial v2 password is the registered mobile number and is hashed at the supported iteration count', async () => {
  const mobile = '09123456789';
  const salt = '0123456789abcdef0123456789abcdef';
  const password_hash = await deriveInitialMobilePasswordHashV2(mobile, salt);
  assert.equal(await derivePasswordHashV2(mobile, salt, 100000), password_hash);
  assert.notEqual(password_hash, mobile);
  await assert.rejects(() => deriveInitialMobilePasswordHashV2('not-a-mobile', salt),
    { name: 'TypeError', message: 'INVALID_INITIAL_MOBILE_PASSWORD' });
});

test('loginV2 authenticates unit number + registered mobile and stores only a token hash', async () => {
  const salt = '0123456789abcdef0123456789abcdef';
  const mobile = '09123456789';
  const password_hash = await derivePasswordHashV2(mobile, salt, 100000);
  const calls = [];
  const db = { prepare(sql) { return { bind(...args) { return {
    async first() {
      calls.push({ sql, args, kind: 'first' });
      if (sql.includes('SELECT DISTINCT u.id')) return { id: 7 };
      if (sql.includes('password_hash,password_salt,password_iterations')) {
        return { password_hash, password_salt: salt, password_iterations: 100000 };
      }
      if (sql.includes('SELECT id,public_id,username')) return { ...activeUser, phone: mobile };
      if (sql.includes('FROM chair_tenures')) return null;
      return null;
    },
    async all() {
      calls.push({ sql, args, kind: 'all' });
      if (sql.includes('SELECT DISTINCT u.id')) return { results: [{ id: 7 }] };
      return { results: [] };
    },
    async run() { calls.push({ sql, args, kind: 'run' }); return { success: true }; }
  }; } }; } };
  const result = await (await import('../src/auth-v2.js')).loginV2(db, '101', mobile, { nowSeconds: NOW });
  assert.ok(result);
  assert.equal(result.user.username, '101');
  assert.equal(result.user.must_change_password, false);
  assert.equal(typeof result.token, 'string');
  assert.ok(result.token.length >= 40);
  const insert = calls.find(x => x.kind === 'run');
  assert.match(insert.sql, /INSERT INTO sessions/);
  assert.match(insert.args[1], /^[0-9a-f]{64}$/);
  assert.notEqual(insert.args[1], result.token);
  assert.equal(insert.args[0], 7);
});

test('loginV2 rejects a wrong password and does not create a session', async () => {
  const salt = '0123456789abcdef0123456789abcdef';
  const password_hash = await derivePasswordHashV2('09123456789', salt, 100000);
  const calls = [];
  const db = { prepare(sql) { return { bind(...args) { return {
    async first() {
      if (sql.includes('SELECT DISTINCT u.id')) return { id: 7 };
      if (sql.includes('password_hash,password_salt,password_iterations')) return { password_hash, password_salt: salt, password_iterations: 100000 };
      return null;
    },
    async all() {
      if (sql.includes('SELECT DISTINCT u.id')) return { results: [{ id: 7 }] };
      return { results: [] };
    },
    async run() { calls.push(sql); return { success: true }; }
  }; } }; } };
  const { loginV2 } = await import('../src/auth-v2.js');
  assert.equal(await loginV2(db, '101', 'wrong-mobile', { nowSeconds: NOW }), null);
  assert.equal(calls.length, 0);
});

test('loginV2 rejects malformed usernames and never queries the database', async () => {
  let queries = 0;
  const db = { prepare() { queries++; throw new Error('unexpected database access'); } };
  const { loginV2 } = await import('../src/auth-v2.js');
  assert.equal(await loginV2(db, 'unit-101', '09123456789', { nowSeconds: NOW }), null);
  assert.equal(queries, 0);
});

test('provisionUnitMemberV2 creates an owner with unit username, mobile password and linked role/membership', async () => {
  const { provisionUnitMemberV2 } = await import('../src/auth-v2.js');
  const batches = [];
  const db = {
    prepare(sql) { return { sql, bind(...args) { return { sql, args, async first() {
      if (sql.includes('FROM units')) return { id: 4 };
      if (sql.includes('FROM roles')) return { id: 5 };
      if (sql.includes('FROM unit_memberships')) return null;
      return null;
    } }; } }; },
    async batch(statements) { batches.push(statements); return [{ success: true }, { success: true }, { success: true }]; }
  };
  const result = await provisionUnitMemberV2(db, {
    unitCode: '101', relation: 'owner', fullName: 'مالک آزمایشی', mobile: '09123456789',
    createdBy: 9, validFrom: '2026-11-30T00:00:00Z'
  });
  assert.equal(result.username, '101');
  assert.equal(result.relation, 'owner');
  assert.equal(result.must_change_password, false);
  assert.match(result.public_id, /^[0-9a-f]{32}$/);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 3);
  assert.match(batches[0][0].sql, /must_change_password,status/);
  assert.match(batches[0][1].sql, /INSERT INTO user_roles/);
  assert.match(batches[0][2].sql, /INSERT INTO unit_memberships/);
});

test('provisionUnitMemberV2 refuses a second current member for the same relation', async () => {
  const { provisionUnitMemberV2 } = await import('../src/auth-v2.js');
  const db = {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes('FROM units')) return { id: 4 };
              if (sql.includes('FROM roles')) return { id: 5 };
              if (sql.includes('FROM unit_memberships')) {
                assert.match(sql, /valid_from<=\? AND \(valid_to IS NULL OR valid_to>\?\)/);
                return { id: 88 };
              }
              return null;
            }
          };
        }
      };
    },
    async batch() { throw new Error('must not batch'); }
  };
  await assert.rejects(() => provisionUnitMemberV2(db, {
    unitCode: '101', relation: 'resident', fullName: 'ساکن آزمایشی', mobile: '09123456789'
  }), { message: 'CURRENT_UNIT_MEMBER_EXISTS' });
});

test('provisionUnitMemberV2 rejects invalid mobile before database access', async () => {
  const { provisionUnitMemberV2 } = await import('../src/auth-v2.js');
  let queries = 0;
  const db = { prepare() { queries++; throw new Error('unexpected query'); } };
  await assert.rejects(() => provisionUnitMemberV2(db, {
    unitCode: '101', relation: 'owner', fullName: 'کاربر', mobile: 'bad'
  }), { name: 'TypeError', message: 'INVALID_UNIT_MEMBER' });
  assert.equal(queries, 0);
});

test('loginV2 excludes accounts whose unit membership has ended', async () => {
  const { loginV2 } = await import('../src/auth-v2.js');
  const calls = [];
  const db = { prepare(sql) { return { bind(...args) { return {
    async all() { calls.push({ sql, args }); return { results: [] }; },
    async first() { return null; },
    async run() { throw new Error('must not create session'); }
  }; } }; } };
  assert.equal(await loginV2(db, '101', '09123456789', { nowSeconds: NOW }), null);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /m\.valid_to IS NULL OR m\.valid_to>\?/);
  assert.deepEqual(calls[0].args, ['101', '101', nowIso, nowIso]);
});


test('only the current chair can assign an allowed management role to an active unit member', async () => {
  const { assignManagementRoleV2 } = await import('../src/auth-v2.js');
  const calls = [];
  const db = { prepare(sql) { return { bind(...args) { return {
    async first() {
      calls.push({ sql, args, kind: 'first' });
      if (sql.includes('FROM chair_tenures')) return { id: 2 };
      if (sql.includes('FROM users WHERE id=')) return { id: 8 };
      if (sql.includes('FROM unit_memberships')) return { id: 14 };
      if (sql.includes('FROM roles')) return { id: 4 };
      if (sql.includes('FROM user_roles')) return null;
      return null;
    },
    async run() { calls.push({ sql, args, kind: 'run' }); return { meta: { changes: 1 } }; }
  }; } }; } };
  const result = await assignManagementRoleV2(db, {
    actorUserId: 7, targetUserId: 8, roleCode: 'finance_manager', nowSeconds: NOW
  });
  assert.deepEqual(result, { target_user_id: 8, role_code: 'finance_manager', assigned: true });
  const insert = calls.find(x => x.kind === 'run');
  assert.match(insert.sql, /INSERT INTO user_roles/);
  assert.deepEqual(insert.args, [8, 4, 7, nowIso]);
});

test('management role assignment rejects non-chair actors and never writes', async () => {
  const { assignManagementRoleV2 } = await import('../src/auth-v2.js');
  let writes = 0;
  const db = { prepare(sql) { return { bind() { return {
    async first() { if (sql.includes('FROM chair_tenures')) return null; return null; },
    async run() { writes++; return { meta: { changes: 1 } }; }
  }; } }; } };
  await assert.rejects(() => assignManagementRoleV2(db, {
    actorUserId: 99, targetUserId: 8, roleCode: 'board_member', nowSeconds: NOW
  }), { message: 'CHAIR_AUTH_REQUIRED' });
  assert.equal(writes, 0);
});

test('chair role can never be assigned through management role helper', async () => {
  const { assignManagementRoleV2 } = await import('../src/auth-v2.js');
  let queries = 0;
  const db = { prepare() { queries++; throw new Error('must reject before database access'); } };
  await assert.rejects(() => assignManagementRoleV2(db, {
    actorUserId: 7, targetUserId: 8, roleCode: 'chair', nowSeconds: NOW
  }), { name: 'TypeError', message: 'INVALID_MANAGEMENT_ROLE_CHANGE' });
  assert.equal(queries, 0);
});


test('chair succession closes the former tenure and opens the successor tenure in one batch', async () => {
  const { transferChairV2 } = await import('../src/auth-v2.js');
  let captured = [];
  const db = {
    prepare(sql) { return { bind(...args) { return { sql, args }; } }; },
    async batch(statements) {
      captured = statements;
      return statements.map(() => ({ meta: { changes: 1 } }));
    }
  };
  const result = await transferChairV2(db, {
    actorUserId: 7, successorUserId: 8, nowSeconds: NOW
  });
  assert.deepEqual(result, {
    from_user_id: 7, to_user_id: 8, started_at: nowIso, completed: true
  });
  assert.equal(captured.length, 3);
  assert.match(captured[0].sql, /INSERT INTO chair_transfers/);
  assert.match(captured[0].sql, /FROM chair_tenures t/);
  assert.match(captured[1].sql, /status='completed'/);
  assert.match(captured[2].sql, /INSERT INTO chair_tenures/);
});

test('chair succession rejects invalid or self transfer before database access', async () => {
  const { transferChairV2 } = await import('../src/auth-v2.js');
  let calls = 0;
  const db = { prepare() { calls++; throw new Error('unexpected database access'); } };
  await assert.rejects(() => transferChairV2(db, {
    actorUserId: 7, successorUserId: 7, nowSeconds: NOW
  }), { name: 'TypeError', message: 'INVALID_CHAIR_TRANSFER' });
  assert.equal(calls, 0);
});

test('chair succession reports a missing active chair tenure without claiming success', async () => {
  const { transferChairV2 } = await import('../src/auth-v2.js');
  const db = {
    prepare(sql) { return { bind(...args) { return { sql, args }; } }; },
    async batch() { return [{ meta: { changes: 0 } }, { meta: { changes: 0 } }, { meta: { changes: 0 } }]; }
  };
  await assert.rejects(() => transferChairV2(db, {
    actorUserId: 7, successorUserId: 8, nowSeconds: NOW
  }), { message: 'CHAIR_TRANSFER_NOT_COMPLETED' });
});


test('member replacement is chair-authorized, closes old membership and preserves old account', async () => {
  const { replaceUnitMemberV2 } = await import('../src/auth-v2.js');
  const calls = [];
  let chairChecks = 0;
  const db = {
    prepare(sql) { return { bind(...args) { return {
      sql, args,
      async first() {
        calls.push({ sql, args, kind: 'first' });
        if (sql.includes('FROM chair_tenures')) return ++chairChecks === 1 ? { id: 2 } : null;
        if (sql.includes('FROM units')) return { id: 3 };
        if (sql.includes('FROM unit_memberships')) return { id: 4, user_id: 9 };
        if (sql.includes('FROM roles')) return { id: 5 };
        return null;
      },
      async run() { return { meta: { changes: 1 } }; }
    }; } }; },
    async batch(statements) {
      calls.push(...statements.map(x => ({ sql: x.sql, args: x.args, kind: 'batch' })));
      return statements.map(() => ({ meta: { changes: 1 } }));
    }
  };
  const result = await replaceUnitMemberV2(db, {
    actorUserId: 7, unitCode: '301', relation: 'resident',
    fullName: 'Resident Two', mobile: '09123456789',
    effectiveAt: nowIso, nowSeconds: NOW
  });
  assert.equal(result.former_user_id, 9);
  assert.equal(result.former_account_preserved, true);
  assert.equal(calls.filter(x => x.kind === 'batch').length, 6);
  assert.match(calls.find(x => x.kind === 'batch').sql, /UPDATE unit_memberships SET valid_to/);
  assert.match(calls.find(x => x.kind === 'batch').sql, /valid_to IS NULL OR valid_to>\?/);
  assert.match(calls.find(x => x.kind === 'batch' && /INSERT INTO users/.test(x.sql)).sql, /INSERT INTO users/);
});

test('member replacement rejects a non-chair before any write', async () => {
  const { replaceUnitMemberV2 } = await import('../src/auth-v2.js');
  let batches = 0;
  const db = {
    prepare(sql) { return { bind() { return { async first() {
      if (sql.includes('FROM chair_tenures')) return null;
      return null;
    } }; } }; },
    async batch() { batches++; return []; }
  };
  await assert.rejects(() => replaceUnitMemberV2(db, {
    actorUserId: 99, unitCode: '301', relation: 'resident',
    fullName: 'Resident Two', mobile: '09123456789',
    effectiveAt: nowIso, nowSeconds: NOW
  }), { message: 'CHAIR_AUTH_REQUIRED' });
  assert.equal(batches, 0);
});

test('member replacement requires chair succession before replacing the current chair', async () => {
  const { replaceUnitMemberV2 } = await import('../src/auth-v2.js');
  let batches = 0;
  const db = { prepare(sql) { return { bind() { return { async first() {
    if (sql.includes('FROM chair_tenures')) return { id: 2 };
    if (sql.includes('FROM units')) return { id: 3 };
    if (sql.includes('FROM unit_memberships')) return { id: 4, user_id: 8 };
    return null;
  } }; } }; }, async batch() { batches++; return []; } };
  await assert.rejects(() => replaceUnitMemberV2(db, {
    actorUserId: 7, unitCode: '301', relation: 'owner',
    fullName: 'Owner Two', mobile: '09123456789',
    effectiveAt: nowIso, nowSeconds: NOW
  }), { message: 'CHAIR_SUCCESSION_REQUIRED' });
  assert.equal(batches, 0);
});


test('profile update changes only the signed-in account profile fields', async () => {
  const { updateMyProfileV2 } = await import('../src/auth-v2.js');
  let captured;
  const db = { prepare(sql) { return { bind(...args) { return { async run() {
    captured = { sql, args }; return { meta: { changes: 1 } };
  } }; } }; } };
  const result = await updateMyProfileV2(db, {
    userId: 7, fullName: 'نام جدید', phone: '09123456789',
    email: 'member@example.com', nowSeconds: NOW
  });
  assert.equal(result.updated, true);
  assert.match(captured.sql, /UPDATE users SET full_name=\?,phone=\?,email=\?,updated_at=\?/);
  assert.deepEqual(captured.args.slice(0, 3), ['نام جدید', '09123456789', 'member@example.com']);
  assert.equal(captured.args[4], 7);
});

test('profile update rejects invalid contact details before database access', async () => {
  const { updateMyProfileV2 } = await import('../src/auth-v2.js');
  let calls = 0;
  const db = { prepare() { calls++; throw new Error('unexpected database access'); } };
  await assert.rejects(() => updateMyProfileV2(db, {
    userId: 7, fullName: 'X', phone: 'not-a-mobile', nowSeconds: NOW
  }), { name: 'TypeError', message: 'INVALID_PROFILE_UPDATE' });
  assert.equal(calls, 0);
});

test('password change verifies the current password and revokes other sessions only', async () => {
  const { changeMyPasswordV2 } = await import('../src/auth-v2.js');
  const salt = '0123456789abcdef0123456789abcdef';
  const hash = await derivePasswordHashV2('old-password-123', salt, 100000);
  const captured = [];
  const db = { prepare(sql) { return { bind(...args) { return {
    sql, args,
    async first() {
      if (sql.includes('SELECT password_hash')) return {
        password_hash: hash, password_salt: salt, password_iterations: 100000
      };
      return null;
    },
    async run() { return { meta: { changes: 1 } }; }
  }; } }; },
  async batch(statements) {
    captured.push(...statements.map(x => ({ sql: x.sql, args: x.args })));
    return [{ meta: { changes: 1 } }, { meta: { changes: 2 } }];
  } };
  const result = await changeMyPasswordV2(db, {
    userId: 7, currentPassword: 'old-password-123',
    newPassword: 'new-password-456', currentSessionId: 55, nowSeconds: NOW
  });
  assert.equal(result.changed, true);
  assert.match(captured[0].sql, /password_hash=\?,password_salt=\?/);
  assert.match(captured[1].sql, /id<>\?/);
  assert.equal(captured[1].args[3], 55);
});

test('password change rejects a wrong current password without writing', async () => {
  const { changeMyPasswordV2 } = await import('../src/auth-v2.js');
  const salt = '0123456789abcdef0123456789abcdef';
  const hash = await derivePasswordHashV2('correct-password', salt, 100000);
  let writes = 0;
  const db = { prepare(sql) { return { bind() { return { async first() {
    return { password_hash: hash, password_salt: salt, password_iterations: 100000 };
  } }; } }; }, async batch() { writes++; return []; } };
  await assert.rejects(() => changeMyPasswordV2(db, {
    userId: 7, currentPassword: 'wrong-password',
    newPassword: 'new-password-456', nowSeconds: NOW
  }), { message: 'CURRENT_PASSWORD_INCORRECT' });
  assert.equal(writes, 0);
});

test('logout revokes only the selected active session', async () => {
  const { logoutV2 } = await import('../src/auth-v2.js');
  let captured;
  const db = { prepare(sql) { return { bind(...args) { return { async run() {
    captured = { sql, args }; return { meta: { changes: 1 } };
  } }; } }; } };
  const result = await logoutV2(db, { userId: 7, sessionId: 55, nowSeconds: NOW });
  assert.equal(result.logged_out, true);
  assert.match(captured.sql, /WHERE id=\? AND user_id=\? AND revoked_at IS NULL/);
  assert.deepEqual(captured.args.slice(1), [55, 7]);
});

test('logout all sessions revokes all active sessions for the account', async () => {
  const { logoutAllSessionsV2 } = await import('../src/auth-v2.js');
  let captured;
  const db = { prepare(sql) { return { bind(...args) { return { async run() {
    captured = { sql, args }; return { meta: { changes: 3 } };
  } }; } }; } };
  const result = await logoutAllSessionsV2(db, { userId: 7, nowSeconds: NOW });
  assert.equal(result.revoked_sessions, 3);
  assert.match(captured.sql, /WHERE user_id=\? AND revoked_at IS NULL/);
});


test('building enrollment is chair-only and provisions supplied owner/resident accounts as one batch', async () => {
  const { provisionBuildingMembersV2 } = await import('../src/auth-v2.js');
  const calls = [];
  let chairChecks = 0;
  const db = {
    prepare(sql) { return { bind(...args) { return {
      sql, args,
      async first() {
        calls.push({ sql, args, kind: 'first' });
        if (sql.includes('FROM chair_tenures')) return ++chairChecks === 1 ? { id: 1 } : null;
        return null;
      },
      async all() {
        calls.push({ sql, args, kind: 'all' });
        if (sql.includes('SELECT id,code FROM units')) return { results: [{ id: 11, code: '101' }] };
        if (sql.includes("SELECT id,code FROM roles")) return { results: [{ id: 1, code: 'owner' }, { id: 2, code: 'resident' }] };
        if (sql.includes('FROM unit_memberships m JOIN units')) return { results: [] };
        return { results: [] };
      }
    }; } }; },
    async batch(statements) {
      calls.push({ kind: 'batch', statements });
      return statements.map(() => ({ meta: { changes: 1 } }));
    }
  };
  const result = await provisionBuildingMembersV2(db, {
    actorUserId: 7, members: [
      { unitCode: '101', relation: 'owner', fullName: 'Owner One', mobile: '09123456789' },
      { unitCode: '101', relation: 'resident', fullName: 'Resident One', mobile: '09123456780' }
    ], nowSeconds: NOW
  });
  assert.equal(result.created, 2);
  assert.equal(result.owners, 1);
  assert.equal(result.residents, 1);
  assert.equal(calls.find(x => x.kind === 'batch').statements.length, 6);
});

test('building enrollment rejects duplicate unit relation before database writes', async () => {
  const { provisionBuildingMembersV2 } = await import('../src/auth-v2.js');
  let batches = 0;
  const db = { prepare(sql) { return { bind() { return { async first() {
    return sql.includes('FROM chair_tenures') ? { id: 1 } : null;
  } }; } }; }, async batch() { batches++; return []; } };
  await assert.rejects(() => provisionBuildingMembersV2(db, {
    actorUserId: 7, members: [
      { unitCode: '101', relation: 'owner', fullName: 'Owner One', mobile: '09123456789' },
      { unitCode: '101', relation: 'owner', fullName: 'Owner Two', mobile: '09123456780' }
    ], nowSeconds: NOW
  }), { message: 'DUPLICATE_UNIT_RELATION' });
  assert.equal(batches, 0);
});

test('building enrollment rejects non-chair actors before enrollment queries', async () => {
  const { provisionBuildingMembersV2 } = await import('../src/auth-v2.js');
  let queries = 0, batches = 0;
  const db = { prepare(sql) { return { bind() { return { async first() {
    queries++;
    return null;
  } }; } }; }, async batch() { batches++; return []; } };
  await assert.rejects(() => provisionBuildingMembersV2(db, {
    actorUserId: 8, members: [
      { unitCode: '101', relation: 'owner', fullName: 'Owner One', mobile: '09123456789' }
    ], nowSeconds: NOW
  }), { message: 'CHAIR_AUTH_REQUIRED' });
  assert.equal(queries, 1);
  assert.equal(batches, 0);
});


test('first chair bootstrap consumes one hashed grant and creates tenure in one batch', async () => {
  const { completeChairBootstrapV2 } = await import('../src/auth-v2.js');
  let captured;
  const db = { prepare(sql) { return { bind(...args) { return { sql, args }; } }; },
    async batch(statements) {
      captured = statements;
      return statements.map(() => ({ meta: { changes: 1 } }));
    }
  };
  const result = await completeChairBootstrapV2(db, {
    bootstrapToken: 'one-time-bootstrap-token-with-enough-entropy',
    userId: 7, nowSeconds: NOW
  });
  assert.equal(result.completed, true);
  assert.equal(result.role, 'chair');
  assert.equal(captured.length, 3);
  assert.match(captured[0].sql, /JOIN bootstrap_grants/);
  assert.match(captured[0].sql, /NOT EXISTS\(SELECT 1 FROM chair_tenures/);
  assert.match(captured[1].sql, /status='completed'/);
  assert.match(captured[2].sql, /INSERT INTO chair_tenures/);
  assert.equal(captured[0].args[1], await sha256Hex('one-time-bootstrap-token-with-enough-entropy'));
});

test('chair bootstrap rejects malformed one-time token before database access', async () => {
  const { completeChairBootstrapV2 } = await import('../src/auth-v2.js');
  let batches = 0;
  const db = { async batch() { batches++; return []; } };
  await assert.rejects(() => completeChairBootstrapV2(db, {
    bootstrapToken: 'short', userId: 7, nowSeconds: NOW
  }), { message: 'INVALID_CHAIR_BOOTSTRAP' });
  assert.equal(batches, 0);
});

test('chair bootstrap does not claim success when grant or eligible member is missing', async () => {
  const { completeChairBootstrapV2 } = await import('../src/auth-v2.js');
  const db = { prepare(sql) { return { bind(...args) { return { sql, args }; } }; },
    async batch() { return [{ meta: { changes: 0 } }, { meta: { changes: 0 } }, { meta: { changes: 0 } }]; }
  };
  await assert.rejects(() => completeChairBootstrapV2(db, {
    bootstrapToken: 'one-time-bootstrap-token-with-enough-entropy',
    userId: 7, nowSeconds: NOW
  }), { message: 'CHAIR_BOOTSTRAP_NOT_COMPLETED' });
});
