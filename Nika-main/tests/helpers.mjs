import worker from '../src/index.js';
import { createDB } from './d1-shim.mjs';

export const makeEnv = (extra = {}) => ({ DB: createDB(), JWT_SECRET: 'y'.repeat(40), BOOTSTRAP_KEY: 'sec-setup-key', ALLOW_SELF_APPROVAL: 'false', ASSETS: { fetch: () => new Response('asset') }, ...extra });

let ipCounter = 10;
export class Client {
  constructor(env, ip) { this.env = env; this.cookie = ''; this.ip = ip || `10.0.0.${ipCounter++}`; }
  async call(method, path, body, extra = {}) {
    const headers = { 'Content-Type': 'application/json', 'X-Nika-Client': '1', 'CF-Connecting-IP': this.ip, ...extra };
    if (this.cookie) headers.Cookie = this.cookie;
    const res = await worker.fetch(new Request('https://nika.test' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), this.env);
    const sc = res.headers.get('Set-Cookie');
    if (sc) this.cookie = sc.startsWith('nika_session=;') ? '' : sc.split(';')[0];
    let data = null; try { data = await res.clone().json(); } catch {}
    return { status: res.status, data, res };
  }
  get(p) { return this.call('GET', p); }
  post(p, b = {}) { return this.call('POST', p, b); }
  patch(p, b = {}) { return this.call('PATCH', p, b); }
  put(p, b = {}) { return this.call('PUT', p, b); }
  del(p) { return this.call('DELETE', p); }
  async login(identifier, password) {
    const username = await resolveTestUsername(this.env, identifier);
    return this.post('/api/login', { identifier: username || identifier, password });
  }
}

// داده‌های آزمایشی همیشه با اعتبارنامه‌ای صریح ساخته می‌شوند؛ برنامه هیچ مقداری تولید نمی‌کند.
let fixtureCounter = 0;
async function resolveTestUsername(env, identifier) {
  const exact = await env.DB.prepare('SELECT username FROM users WHERE lower(username)=lower(?) AND active=1').bind(String(identifier)).first();
  if (exact?.username) return exact.username;
  const byPhone = await env.DB.prepare('SELECT username FROM users WHERE phone=? AND active=1 ORDER BY created_at DESC LIMIT 1').bind(String(identifier)).first();
  if (byPhone?.username) return byPhone.username;
  const alias = env.__testLoginAliases?.[String(identifier)];
  if (alias) return alias;
  const byUnit = await env.DB.prepare('SELECT u.username FROM users u JOIN units n ON n.id=u.unit_id WHERE n.unit_number=? AND u.active=1 ORDER BY u.created_at DESC LIMIT 1').bind(String(identifier)).first();
  return byUnit?.username || null;
}

// ساخت حساب اولیه‌ی ثابت و تکمیل اجباری نام کاربری/رمز در اولین ورود.
export async function bootstrap(env) {
  const chair = new Client(env);
  const s = await chair.call('POST', '/api/setup', {}, { 'X-Setup-Key': env.BOOTSTRAP_KEY });
  if (s.status !== 201 || s.data.username !== 'admin' || 'tempPassword' in s.data) throw new Error('bootstrap policy mismatch ' + JSON.stringify(s.data));
  const login = await chair.login('admin', 'admin');
  if (login.status !== 200 || !login.data.user.must_change_password) throw new Error('bootstrap login failed ' + JSON.stringify(login.data));
  const completed = await chair.post('/api/initial-credentials', { username: 'chair-admin', newPassword: 'Chair-Strong-Pass-1' });
  if (completed.status !== 200) throw new Error('bootstrap credentials failed ' + JSON.stringify(completed.data));
  return { chair, setup: s };
}
export async function makeUser(chair, body) {
  fixtureCounter++;
  const username = body.username || 'fixture-user-' + fixtureCounter;
  const password = body.password || 'Fixture-Pass-' + fixtureCounter + '-Z';
  const payload = { username, password, reason: 'آزمون', ...body };
  const r = await chair.post('/api/admin/users', payload);
  if (r.status !== 201) throw new Error('makeUser failed ' + JSON.stringify(r.data));
  const env = chair.env;
  env.__testLoginAliases ||= {};
  if (body.unit) env.__testLoginAliases[String(body.unit)] = username;
  if (body.phone) env.__testLoginAliases[String(body.phone)] = username;
  return { ...r.data, username, password, tempPassword: password };
}
export async function activate(env, identifier, initialPassword, newPassword) {
  const username = await resolveTestUsername(env, identifier);
  const c = new Client(env);
  const l = await c.login(username || identifier, initialPassword);
  if (l.status !== 200) throw new Error('activate login failed ' + JSON.stringify(l.data));
  if (newPassword && newPassword !== initialPassword) {
    const p = await c.post('/api/password', { newPassword });
    if (p.status !== 200) throw new Error('activate password failed ' + JSON.stringify(p.data));
  }
  return c;
}
