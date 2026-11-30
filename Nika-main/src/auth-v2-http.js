// Isolated v2 authentication HTTP endpoints. These routes use only DB_V2;
// they never fall back to the legacy DB binding.
import { authenticateV2, loginV2, changeMyPasswordV2, logoutV2, updateMyProfileV2 } from './auth-v2.js';
import { err, normDigits, normPhone, readJson, reply } from './lib.js';

const COOKIE = 'nika_v2_session';
const SESSION_TTL = 30 * 24 * 60 * 60;

function cookieValue(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return '';
}

function sessionCookie(token, secure, maxAge = SESSION_TTL) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

function publicUser(user) {
  return {
    id: user.id, public_id: user.public_id, username: user.username,
    full_name: user.full_name, phone: user.phone, email: user.email,
    must_change_password: user.must_change_password,
    roles: user.roles, delegatedRoles: user.delegatedRoles,
    permissions: user.permissions, unit_memberships: user.unit_memberships
  };
}

export async function handleAuthV2(request, env, url) {
  if (!url.pathname.startsWith('/api/v2/auth/')) return null;
  if (!env.DB_V2) throw err(503, 'V2_DATABASE_NOT_CONFIGURED', 'پایگاه داده مستقل نسخه آزمایشی هنوز متصل نشده است');

  const mutating = !['GET', 'HEAD'].includes(request.method);
  if (mutating) {
    const origin = request.headers.get('Origin');
    if (origin !== url.origin || request.headers.get('X-Nika-Client') !== '1') {
      throw err(403, 'BAD_ORIGIN', 'درخواست نامعتبر است');
    }
  }

  const secure = url.protocol === 'https:';
  if (request.method === 'POST' && url.pathname === '/api/v2/auth/login') {
    const body = await readJson(request, 4096);
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const result = await loginV2(env.DB_V2, username, password, { sessionTtlSeconds: SESSION_TTL });
    if (!result) throw err(401, 'INVALID_CREDENTIALS', 'شماره واحد یا رمز عبور صحیح نیست');
    return reply({ ok: true, user: publicUser(result.user), session_expires_at: result.session_expires_at },
      200, [sessionCookie(result.token, secure)]);
  }

  const token = cookieValue(request, COOKIE);
  const user = await authenticateV2(env.DB_V2, token);
  if (!user) throw err(401, 'UNAUTHENTICATED', 'لطفاً وارد شوید');

  if (request.method === 'GET' && url.pathname === '/api/v2/auth/me') {
    return reply({ ok: true, user: publicUser(user) });
  }

  if (request.method === 'POST' && url.pathname === '/api/v2/auth/logout') {
    await logoutV2(env.DB_V2, { userId: user.id, sessionId: user.session_id });
    return reply({ ok: true }, 200, [sessionCookie('', secure, 0)]);
  }

  if (request.method === 'POST' && url.pathname === '/api/v2/auth/password') {
    const body = await readJson(request, 4096);
    try {
      await changeMyPasswordV2(env.DB_V2, {
        userId: user.id,
        currentPassword: typeof body.currentPassword === 'string' ? body.currentPassword : '',
        newPassword: typeof body.newPassword === 'string' ? body.newPassword : '',
        currentSessionId: user.session_id
      });
    } catch (error) {
      if (error?.message === 'CURRENT_PASSWORD_INCORRECT') throw err(401, 'CURRENT_PASSWORD_INCORRECT', 'رمز فعلی صحیح نیست');
      if (error?.message === 'INVALID_PASSWORD_CHANGE') throw err(400, 'INVALID_PASSWORD_CHANGE', 'رمز جدید باید حداقل ۸ نویسه باشد و با رمز فعلی تفاوت داشته باشد');
      throw error;
    }
    return reply({ ok: true, message: 'رمز عبور تغییر کرد' });
  }

  if (request.method === 'PATCH' && url.pathname === '/api/v2/auth/profile') {
    const body = await readJson(request, 4096);
    const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
    const rawPhone = body.phone == null || body.phone === '' ? null : normDigits(body.phone);
    const phone = rawPhone === null ? null : normPhone(rawPhone);
    const email = body.email == null || body.email === '' ? null : String(body.email).trim();
    if (rawPhone !== null && !phone) throw err(400, 'INVALID_PHONE', 'شماره موبایل معتبر نیست');
    if (email !== null && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      throw err(400, 'INVALID_EMAIL', 'نشانی ایمیل معتبر نیست');
    }
    try {
      const updated = await updateMyProfileV2(env.DB_V2, { userId: user.id, fullName, phone, email });
      return reply({ ok: true, profile: updated });
    } catch (error) {
      if (error?.message === 'INVALID_PROFILE_UPDATE') throw err(400, 'INVALID_PROFILE', 'اطلاعات پروفایل معتبر نیست');
      throw error;
    }
  }

  throw err(404, 'NOT_FOUND', 'مسیر پیدا نشد');
}
