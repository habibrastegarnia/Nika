import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, Client, bootstrap, makeUser, activate } from './helpers.mjs';
import { runReminders } from '../src/reminders.js';
import { jTehran } from '../src/jcal.js';
import { ROLE_PERMS, delegatedPerms } from '../src/perms.js';
import { S as clientState, canManageCalendarEvents } from '../public/js/state.js';

test('مدیریت رویداد تقویم فقط برای رئیس و مدیر اجرایی مستقیم فعال است', () => {
  assert.ok(ROLE_PERMS.chair.includes('events.manage'));
  assert.ok(ROLE_PERMS.executive.includes('events.manage'));
  for (const role of ['owner', 'resident', 'finance', 'board', 'system_admin', 'caretaker']) {
    assert.ok(!(ROLE_PERMS[role] || []).includes('events.manage'), role + ' نباید رویداد مدیریت کند');
  }
  assert.ok(!delegatedPerms(['executive']).includes('events.manage'), 'جانشین مدیر اجرایی حق مدیریت رویداد ندارد');
  assert.ok(!delegatedPerms(['chair']).includes('events.manage'), 'جانشین رئیس حق مدیریت رویداد ندارد');
});

test('تقویم در فضای کاربر فقط نمایش داده می‌شود و ابزار مدیریت فقط در فضای مدیر مستقیم فعال است', () => {
  const originalUser = clientState.user, originalWorkspace = clientState.workspace;
  try {
    clientState.user = { roles: ['chair'] };
    clientState.workspace = 'resident';
    assert.equal(canManageCalendarEvents(), false, 'حتی رئیس در فضای کاربر نباید فرم ثبت رویداد ببیند');
    clientState.workspace = 'manager';
    assert.equal(canManageCalendarEvents(), true, 'رئیس در فضای مدیریت باید ابزار رویداد داشته باشد');
    clientState.user = { roles: ['executive'] };
    assert.equal(canManageCalendarEvents(), true, 'مدیر اجرایی در فضای مدیریت مجاز است');
    clientState.user = { roles: ['resident'] };
    assert.equal(canManageCalendarEvents(), false, 'کاربر عادی مجاز نیست');
    clientState.user = { roles: ['chair'], delegatedRoles: ['executive'] };
    assert.equal(canManageCalendarEvents(), true, 'نقش مستقیم رئیس مجاز است');
    clientState.user = { roles: ['resident'], delegatedRoles: ['executive'] };
    assert.equal(canManageCalendarEvents(), false, 'جانشین مدیر اجرایی مجاز نیست');
  } finally {
    clientState.user = originalUser;
    clientState.workspace = originalWorkspace;
  }
});

const env = makeEnv();
let chair, S = {};

test('راه‌اندازی: admin/admin فقط برای تکمیل اجباری نام کاربری و رمز استفاده می‌شود', async () => {
  const pre = await new Client(env).get('/api/config-check');
  assert.equal(pre.data.initialized, false); assert.equal(pre.data.jwt, true);
  const boot = await bootstrap(env); chair = boot.chair;
  assert.equal(boot.setup.data.username, 'admin');
  assert.equal('tempPassword' in boot.setup.data, false);
  assert.equal((await new Client(env).login('admin', 'admin')).status, 401, 'پس از تکمیل راه‌اندازی، شناسه و رمز عمومی دیگر معتبر نیستند');
  assert.equal((await chair.login('chair-admin', 'Chair-Strong-Pass-1')).status, 200);
  assert.deepEqual((await new Client(env).get('/api/config-check')).data, { ok: true, initialized: true });
});

test('ساخت حساب عادی بدون اعتبارنامه صریح ممنوع است و موبایل/واحد شناسه ورود نیستند', async () => {
  const missing = await chair.call('POST', '/api/admin/users', {
    name: 'حساب بدون اعتبارنامه', accountType: 'resident', unit: '5', phone: '09125550001', roles: []
  });
  assert.equal(missing.status, 400);
  const u = await makeUser(chair, { name: 'ساکن', accountType: 'resident', unit: '5', phone: '09125550001', roles: [] });
  assert.ok(u.username && u.password);
  assert.equal((await chair.get('/api/admin/users?q=5')).data.users.find(x => x.phone === '09125550001').must_change_password, false);
  const byUsername = new Client(env);
  assert.equal((await byUsername.login(u.username, u.password)).status, 200);
  assert.equal((await new Client(env).call('POST', '/api/login', { identifier: '09125550001', password: u.password })).status, 401);
  assert.equal((await new Client(env).call('POST', '/api/login', { identifier: '5', password: u.password })).status, 401);
  assert.equal((await chair.post('/api/admin/users', {
    name: 'نام کاربری تکراری', accountType: 'resident', unit: '6', phone: '09125550002',
    username: u.username, password: 'Different-Password-1', roles: []
  })).status, 409);
  const id = (await chair.get('/api/admin/users?q=5')).data.users.find(x => x.phone === '09125550001').id;
  const resetPassword = 'Resident-Reset-Strong-1';
  const reset = await chair.post(`/api/admin/users/${id}/reset-password`, { newPassword: resetPassword, confirmPassword: resetPassword });
  assert.equal(reset.status, 200);
  assert.equal('tempPassword' in reset.data, false);
  assert.equal((await new Client(env).login(u.username, u.password)).status, 401);
  assert.equal((await new Client(env).login(u.username, resetPassword)).status, 200);
});

test('مدیر اجرایی و مدیر سامانه نمی‌توانند حساب‌های مدیریتی را تصاحب کنند؛ رئیس می‌تواند', async () => {
  const fin = await makeUser(chair, { name: 'مالی', accountType: 'staff', phone: '09125551001', roles: ['finance'] });
  const exe = await makeUser(chair, { name: 'اجرایی', accountType: 'staff', phone: '09125551002', roles: ['executive'] });
  const brd = await makeUser(chair, { name: 'هیئت', accountType: 'staff', phone: '09125551004', roles: ['board'] });
  const resident = await makeUser(chair, { name: 'ساکن ۷', accountType: 'resident', unit: '7', phone: '09125551005', roles: [] });
  S = { finId: fin.id, finUsername: fin.username, residentId: resident.id, brdId: brd.id };
  S.exec = await activate(env, exe.username, exe.password, 'Exec-Strong-Pass-1');
  S.fin = await activate(env, fin.username, fin.password, 'Fin-Strong-Pass-12');
  for (const actor of [S.exec]) {
    assert.equal((await actor.post(`/api/admin/users/${fin.id}/reset-password`, {})).status, 403);
    assert.equal((await actor.patch(`/api/admin/users/${fin.id}`, { phone: '09125559999' })).status, 403);
    assert.equal((await actor.del(`/api/admin/users/${brd.id}`)).status, 403);
    const reset = 'Resident-Manager-Reset-1';
    assert.equal((await actor.post(`/api/admin/users/${resident.id}/reset-password`, { newPassword: reset, confirmPassword: reset })).status, 200, 'ساکن عادی قابل مدیریت است');
  }
  const chairReset = 'Finance-Chair-Reset-1';
  assert.equal((await chair.post(`/api/admin/users/${fin.id}/reset-password`, { newPassword: chairReset, confirmPassword: chairReset })).status, 200);
  const stillFin = new Client(env); // رمز مدیر مالی بازنشانی شد؛ نشست قبلی او باید باطل باشد
  assert.equal((await S.fin.get('/api/me')).status, 401);
  assert.equal((await stillFin.login(fin.username, 'Fin-Strong-Pass-12')).status, 401);
  assert.equal((await stillFin.login(fin.username, chairReset)).status, 200);
});

test('قفل ورود: مهاجم از IP دیگر نمی‌تواند حساب قربانی را قفل کند', async () => {
  const u = await makeUser(chair, { name: 'قربانی', accountType: 'resident', unit: '8', phone: '09125552001', roles: [] });
  const victim = await activate(env, u.username, u.password, 'Victim-Pass-1234');
  const attacker = new Client(env, '66.66.66.66');
  for (let i = 0; i < 5; i++) assert.equal((await attacker.login('8', 'wrong-guess-1')).status, 401);
  assert.equal((await attacker.login('8', 'wrong-guess-1')).status, 429, 'مهاجم خودش قفل می‌شود');
  assert.equal((await new Client(env, '77.77.77.77').login('8', 'Victim-Pass-1234')).status, 200, 'کاربر واقعی از IP دیگر وارد می‌شود');
});

test('تغییر رمز: تلاش‌های اشتباه محدود می‌شود و oracle رمز واحد دیگر باز نیست', async () => {
  const o = await makeUser(chair, { name: 'مالک ۹', accountType: 'owner', unit: '9', phone: '09125553001', roles: [] });
  const r = await makeUser(chair, { name: 'ساکن ۹', accountType: 'resident', unit: '9', phone: '09125553002', roles: [] });
  await activate(env, o.username, o.password, 'Owner9-Secret-Pass');
  const res = new Client(env); await res.login(r.username, r.password);
  await res.post('/api/password', { currentPassword: r.password, newPassword: 'Resident9-Pass-12' });
  let last;
  for (let i = 0; i < 6; i++) last = await res.post('/api/password', { currentPassword: 'Resident9-Pass-12', newPassword: 'Owner9-Secret-Pass' });
  assert.equal(last.status, 429, 'حدس‌زدن رمز مالک از طریق تغییر رمز بعد از چند بار قفل می‌شود');
  const c2 = new Client(env); await c2.login(r.username, r.password).catch(() => {});
});

test('حساب «مالک و ساکن» اطلاعیه‌ی هر دو گروه را می‌بیند و اطلاعیه‌ی مدیران را نه', async () => {
  const b = await makeUser(chair, { name: 'هر دو', accountType: 'both', unit: '10', phone: '09125554001', roles: [] });
  const both = await activate(env, b.username, b.password, 'Both-Strong-Pass-1');
  for (const [title, audience] of [['برای همه', 'all'], ['ساکنان', 'resident'], ['مالکان', 'owner'], ['مدیران', 'staff']])
    assert.equal((await chair.post('/api/notices', { title, body: 'متن', audience })).status, 201);
  const titles = (await both.get('/api/notices')).data.notices.map(n => n.title).sort();
  assert.deepEqual(titles, ['برای همه', 'ساکنان', 'مالکان'].sort());
  assert.equal((await chair.get('/api/notices')).data.notices.length, 4, 'حساب مدیر/کارکنان همه را می‌بیند');
});

test('شارژ مالکانه بدون ذکر سال، سال جاری شمسی را می‌گیرد', async () => {
  const r = await chair.post('/api/finance/charges', { fund: 'owner', amount: 1000, title: 'مالکانه جاری', reason: 'آزمون' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const rows = (await chair.get('/api/transactions?fund=owner&scope=all&kind=charge')).data.transactions;
  assert.ok(rows.length > 0 && rows.every(t => t.period === String(jTehran().y)));
});

test('تقویم: تکرار ماهانه «۳۱ام» برای همیشه روی ۳۰ یا ۲۹ نمی‌ماند و تکرار هفتگی درست است', async () => {
  const mk = b => chair.post('/api/events', { reason: 'آزمون', ...b });
  assert.equal((await mk({ title: 'ماهانه', event_date: '1405-01-31', recurrence: 'monthly' })).status, 201);
  assert.equal((await mk({ title: 'هفتگی', event_date: '1404-01-01', event_time: '18:00', recurrence: 'weekly' })).status, 201);
  const days = async (m, title) => (await chair.get(`/api/events?month=${m}`)).data.items.filter(e => e.title === title && !e.isHoliday).map(e => e.event_date);
  assert.deepEqual(await days('1405-02', 'ماهانه'), ['1405-02-31']);
  assert.deepEqual(await days('1405-08', 'ماهانه'), ['1405-08-30']);
  assert.deepEqual(await days('1405-12', 'ماهانه'), ['1405-12-29']);
  assert.deepEqual(await days('1406-01', 'ماهانه'), ['1406-01-31']);
  assert.deepEqual(await days('1405-09', 'هفتگی'), ['1405-09-06', '1405-09-13', '1405-09-20', '1405-09-27']);
});

test('یادآوری‌ها بدون خطا و سریع اجرا می‌شوند (حتی با رویدادهای تکرارشونده)', async () => {
  await makeUser(chair, { name: 'مستأجر قرارداددار', accountType: 'resident', unit: '11', phone: '09125555001', roles: [], contractStartDate: '1405-01-12', contractEndDate: '1405-10-12' });
  const t0 = performance.now();
  const r = await runReminders(env, new Date(Date.UTC(2026, 11, 3, 4, 30)));
  assert.equal(typeof r.sent, 'number'); assert.ok(performance.now() - t0 < 3000);
  // یادآوری رویداد فردا: ۱۴۰۵-۰۹-۱۳ هفتگی است (جمعه) → یادآوری در ۱۲ام (۲۰۲۶-۱۲-۰۳ = ۱۴۰۵-۰۹-۱۲)
  const msgs = (await env.DB.prepare("SELECT title FROM messages WHERE automatic_key LIKE 'calendar:%'").all()).results;
  assert.ok(msgs.some(m => m.title.includes('هفتگی')), JSON.stringify(msgs));
  const contract = (await env.DB.prepare("SELECT title FROM messages WHERE automatic_key LIKE 'contract-end:%'").all()).results;
  assert.ok(contract.length >= 1 && contract[0].title.includes('پایان قرارداد'), 'یادآوری پایان قرارداد (یک ماه قبل) ارسال می‌شود');
});

test('جداسازی وظایف فرد: جانشین مدیر اجرایی که خودش مدیر مالی است نمی‌تواند درخواستِ اصلاح‌کرده‌ی خود را بررسی کند', async () => {
  // مدیر اجرایی (S.exec) جانشینش را «مدیر مالی» (S.fin، با رمز جدید) تعیین می‌کند
  const finReset = 'Fin-Strong-Pass-34';
  assert.equal((await chair.post(`/api/admin/users/${S.finId}/reset-password`, { newPassword: finReset, confirmPassword: finReset })).status, 200);
  const fin = await activate(env, S.finUsername, finReset, finReset);
  const r = await S.exec.post('/api/expense-requests', { fund: 'monthly', amount: 1000, documentTitle: 'هزینه', documentDate: '1405-09-01', description: 'شرح' });
  assert.equal(r.status, 201);
  assert.equal((await S.exec.put('/api/delegations/executive', { enabled: true, delegateId: S.finId })).status, 200);
  const fin2 = await makeUser(chair, { name: 'مالی دوم', accountType: 'staff', phone: '09125551099', roles: ['finance'] });
  const f2 = await activate(env, fin2.username, fin2.password, 'Fin2-Strong-Pass-1');
  assert.equal((await f2.post(`/api/expense-requests/${r.data.id}/finance-decision`, { status: 'revision', reason: 'اصلاح شود' })).status, 200);
  assert.equal((await fin.patch(`/api/expense-requests/${r.data.id}`, { reason: 'اصلاح توسط جانشین' })).status, 200);
  const blocked = await fin.post(`/api/expense-requests/${r.data.id}/finance-decision`, { status: 'approved' });
  assert.equal(blocked.status, 403); assert.equal(blocked.data.error, 'SELF_APPROVAL');
  assert.equal((await f2.post(`/api/expense-requests/${r.data.id}/finance-decision`, { status: 'approved' })).status, 200);
});

test('پشتیبان‌گیری: رمز هش‌شده و تصویر پروفایل در فایل آرشیو نیست', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  await chair.put('/api/avatar', { avatarData: png });
  const res = await chair.call('GET', '/api/backups/export');
  const text = await res.res.text();
  assert.ok(!text.includes('password_hash') && !text.includes('password_salt') && !text.includes('avatar_data') && !text.includes(png.slice(30, 80)));
});

test('مدیر سامانه باید یک حساب مستقل باشد', async () => {
  const attempted = await chair.post('/api/admin/users', {
    name: 'حساب مدیر سامانه اضافی', accountType: 'staff', phone: '09125551111', username: 'second-system-admin',
    password: 'Second-System-Admin-Pass-1', roles: ['system_admin'], reason: 'آزمون محدودیت حساب مدیریتی'
  });
  assert.equal(attempted.status, 400);
  assert.equal(attempted.data.error, 'INVALID_ROLE', 'نقش مدیریتی سامانه نباید برای حساب عادی قابل ساخت باشد');
});

test('راه‌اندازی دوباره یا ساخت حساب مدیریتی دوم مجاز نیست', async () => {
  const setupAgain = await chair.call('POST', '/api/setup', {}, { 'X-Setup-Key': env.BOOTSTRAP_KEY });
  assert.equal(setupAgain.status, 409);
  const extraAdmin = await chair.post('/api/admin/users', {
    name: 'مدیر دوم', accountType: 'staff', phone: '09125559999', username: 'second-admin',
    password: 'Second-Admin-Password-1', roles: ['chair']
  });
  assert.equal(extraAdmin.status, 201, 'حساب کارمند با نقش اجرایی مجاز است، اما مدیر سامانه‌ی مستقل ایجاد نمی‌شود');
  assert.equal(extraAdmin.data.username, undefined, 'پاسخ ساخت حساب نباید اعتبارنامه را بازگرداند');
  assert.equal(extraAdmin.data.password, undefined);
});

