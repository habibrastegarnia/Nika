import test from 'node:test';
import assert from 'node:assert/strict';
import { createDB } from './d1-shim.mjs';
import { handleAuthV2 } from '../src/auth-v2-http.js';

const now = Math.floor(Date.now() / 1000);
const iso = new Date(now * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

async function database() {
  const db = createDB({ migrationsDir: 'migrations-v2' });
  const { provisionUnitMemberV2 } = await import('../src/auth-v2.js');
  await provisionUnitMemberV2(db, {
    unitCode: '101', relation: 'resident', fullName: 'ساکن آزمایشی',
    mobile: '09120000001', validFrom: iso
  });
  return db;
}

function request(path, { method = 'GET', body, cookie, origin = 'https://preview.example' } = {}) {
  const headers = new Headers();
  if (method !== 'GET') headers.set('X-Nika-Client', '1');
  if (origin) headers.set('Origin', origin);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  if (cookie) headers.set('Cookie', cookie);
  return new Request('https://preview.example' + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body)
  });
}

test('v2 HTTP login sets HttpOnly cookie; me reads it; logout revokes it', async () => {
  const DB_V2 = await database();
  try {
    const env = { DB_V2 };
    const login = await handleAuthV2(request('/api/v2/auth/login', {
      method: 'POST', body: { username: '101', password: '09120000001' }
    }), env, new URL('https://preview.example/api/v2/auth/login'));
    assert.equal(login.status, 200);
    const setCookie = login.headers.get('Set-Cookie');
    assert.match(setCookie, /nika_v2_session=/);
    assert.match(setCookie, /HttpOnly/);
    const token = setCookie.match(/nika_v2_session=([^;]+)/)[1];

    const me = await handleAuthV2(request('/api/v2/auth/me', { cookie: `nika_v2_session=${token}` }),
      env, new URL('https://preview.example/api/v2/auth/me'));
    assert.equal(me.status, 200);
    assert.equal((await me.json()).user.username, '101');

    const logout = await handleAuthV2(request('/api/v2/auth/logout', {
      method: 'POST', cookie: `nika_v2_session=${token}`
    }), env, new URL('https://preview.example/api/v2/auth/logout'));
    assert.equal(logout.status, 200);

    await assert.rejects(() => handleAuthV2(request('/api/v2/auth/me', {
      cookie: `nika_v2_session=${token}`
    }), env, new URL('https://preview.example/api/v2/auth/me')), { code: 'UNAUTHENTICATED' });
  } finally { DB_V2.raw.close(); }
});

test('v2 auth routes fail closed when dedicated DB_V2 is not configured', async () => {
  await assert.rejects(() => handleAuthV2(request('/api/v2/auth/login', {
    method: 'POST', body: { username: '101', password: '09120000001' }
  }), { DB: {} }, new URL('https://preview.example/api/v2/auth/login')),
  { code: 'V2_DATABASE_NOT_CONFIGURED' });
});

test('v2 mutating auth route rejects missing client marker and foreign origin', async () => {
  const DB_V2 = await database();
  try {
    const noMarker = new Request('https://preview.example/api/v2/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '101', password: '09120000001' })
    });
    await assert.rejects(() => handleAuthV2(noMarker, { DB_V2 },
      new URL('https://preview.example/api/v2/auth/login')), { code: 'BAD_ORIGIN' });
    await assert.rejects(() => handleAuthV2(request('/api/v2/auth/login', {
      method: 'POST', body: { username: '101', password: '09120000001' },
      origin: 'https://attacker.example'
    }), { DB_V2 }, new URL('https://preview.example/api/v2/auth/login')), { code: 'BAD_ORIGIN' });
  } finally { DB_V2.raw.close(); }
});

test('v2 HTTP profile endpoint updates only the authenticated account', async () => {
  const DB_V2 = await database();
  try {
    const env = { DB_V2 };
    const login = await handleAuthV2(request('/api/v2/auth/login', {
      method: 'POST', body: { username: '101', password: '09120000001' }
    }), env, new URL('https://preview.example/api/v2/auth/login'));
    const token = login.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];
    const profile = await handleAuthV2(request('/api/v2/auth/profile', {
      method: 'PATCH', cookie: `nika_v2_session=${token}`,
      body: { fullName: 'نام ویرایش‌شده', phone: '۰۹۱۲۰۰۰۰۰۰۲', email: 'test@example.com' }
    }), env, new URL('https://preview.example/api/v2/auth/profile'));
    assert.equal(profile.status, 200);
    const row = await DB_V2.prepare('SELECT full_name,phone,email FROM users WHERE username=?').bind('101').first();
    assert.equal(row.full_name, 'نام ویرایش‌شده');
    assert.equal(row.phone, '09120000002');
    assert.equal(row.email, 'test@example.com');
  } finally { DB_V2.raw.close(); }
});


test('v2 HTTP password endpoint reports an incorrect current password as 401', async () => {
  const DB_V2 = await database();
  try {
    const env = { DB_V2 };
    const login = await handleAuthV2(request('/api/v2/auth/login', {
      method: 'POST', body: { username: '101', password: '09120000001' }
    }), env, new URL('https://preview.example/api/v2/auth/login'));
    const token = login.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];
    await assert.rejects(() => handleAuthV2(request('/api/v2/auth/password', {
      method: 'POST', cookie: `nika_v2_session=${token}`,
      body: { currentPassword: 'wrong-password', newPassword: 'new-password-123' }
    }), env, new URL('https://preview.example/api/v2/auth/password')),
    { status: 401, code: 'CURRENT_PASSWORD_INCORRECT' });
  } finally { DB_V2.raw.close(); }
});

