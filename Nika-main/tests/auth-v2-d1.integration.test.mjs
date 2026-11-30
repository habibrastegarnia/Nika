import test from 'node:test';
import assert from 'node:assert/strict';
import { createDB } from './d1-shim.mjs';
import {
  sha256Hex, provisionUnitMemberV2, loginV2, authenticateV2,
  completeChairBootstrapV2, transferChairV2, assignManagementRoleV2
} from '../src/auth-v2.js';

const nowSeconds = Math.floor(Date.now() / 1000);
const iso = new Date(nowSeconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

async function seededDB() {
  const db = createDB({ migrationsDir: 'migrations-v2' });
  await provisionUnitMemberV2(db, {
    unitCode: '101', relation: 'owner', fullName: 'مالک آزمون',
    mobile: '09120000001', validFrom: iso
  });
  await provisionUnitMemberV2(db, {
    unitCode: '101', relation: 'resident', fullName: 'ساکن آزمون',
    mobile: '09120000002', validFrom: iso
  });
  const owner = await db.prepare("SELECT id FROM users WHERE phone=?").bind('09120000001').first();
  const resident = await db.prepare("SELECT id FROM users WHERE phone=?").bind('09120000002').first();
  return { db, ownerId: owner.id, residentId: resident.id };
}

test('D1 integration: provisions both unit members, logs in by mobile, authenticates hashed session', async () => {
  const { db, ownerId, residentId } = await seededDB();
  try {
    const ownerLogin = await loginV2(db, '101', '09120000001', { nowSeconds });
    const residentLogin = await loginV2(db, '101', '09120000002', { nowSeconds });
    assert.equal(ownerLogin.user.id, ownerId);
    assert.equal(residentLogin.user.id, residentId);
    assert.equal(ownerLogin.user.must_change_password, false);

    const stored = await db.prepare('SELECT token_hash FROM sessions WHERE user_id=?')
      .bind(ownerId).first();
    assert.equal(stored.token_hash, await sha256Hex(ownerLogin.token));
    assert.notEqual(stored.token_hash, ownerLogin.token);

    const authenticated = await authenticateV2(db, ownerLogin.token, nowSeconds);
    assert.equal(authenticated.id, ownerId);
    assert.ok(authenticated.roles.includes('owner'));
    assert.equal(await authenticateV2(db, 'invalid-token', nowSeconds), null);
  } finally {
    db.raw.close();
  }
});

test('D1 integration: one-time bootstrap, real chair succession and chair-only role assignment', async () => {
  const { db, ownerId, residentId } = await seededDB();
  try {
    const token = 'nika-test-bootstrap-token-2026';
    const tokenHash = await sha256Hex(token);
    const createdAt = iso;
    const expiresAt = new Date((nowSeconds + 86400) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    await db.prepare('INSERT INTO bootstrap_grants(token_hash,created_at,expires_at) VALUES(?,?,?)')
      .bind(tokenHash, createdAt, expiresAt).run();

    const boot = await completeChairBootstrapV2(db, {
      bootstrapToken: token, userId: ownerId, nowSeconds
    });
    assert.equal(boot.completed, true);
    assert.equal((await db.prepare('SELECT user_id FROM chair_tenures WHERE ended_at IS NULL').first()).user_id, ownerId);
    await assert.rejects(() => completeChairBootstrapV2(db, {
      bootstrapToken: token, userId: ownerId, nowSeconds
    }));

    const transfer = await transferChairV2(db, {
      actorUserId: ownerId, successorUserId: residentId, nowSeconds: nowSeconds + 60
    });
    assert.equal(transfer.completed, true);
    const active = await db.prepare('SELECT user_id FROM chair_tenures WHERE ended_at IS NULL').all();
    assert.deepEqual(active.results.map(row => row.user_id), [residentId]);

    const assigned = await assignManagementRoleV2(db, {
      actorUserId: residentId, targetUserId: ownerId,
      roleCode: 'finance_manager', nowSeconds: nowSeconds + 120
    });
    assert.equal(assigned.assigned, true);
    const role = await db.prepare(`SELECT r.code FROM user_roles ur JOIN roles r ON r.id=ur.role_id
      WHERE ur.user_id=? AND ur.revoked_at IS NULL AND r.code='finance_manager'`)
      .bind(ownerId).first();
    assert.equal(role.code, 'finance_manager');
  } finally {
    db.raw.close();
  }
});
