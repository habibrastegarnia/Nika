const base = (process.env.NIKA_BASE_URL || '').replace(/\/$/, '');
const username = process.env.NIKA_USERNAME;
const password = process.env.NIKA_PASSWORD;
if (!base || !username || !password) throw new Error('Missing NIKA_BASE_URL / NIKA_USERNAME / NIKA_PASSWORD');

const headers = { 'Content-Type': 'application/json', 'X-Nika-Client': '1', 'X-Nika-Workspace': 'resident', 'Origin': base };
const call = async (path, method = 'GET', body, cookie) => {
  const h = { ...headers };
  if (cookie) h.Cookie = cookie;
  const response = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const data = await response.json().catch(() => ({}));
  return { response, data, cookie: response.headers.get('set-cookie')?.split(';')[0] || cookie };
};

const login = await call('/api/login', 'POST', { identifier: username, password });
if (!login.response.ok || !login.cookie) throw new Error(`Login failed (${login.response.status}): ${login.data.message || login.data.error || 'no session cookie'}`);
const cookie = login.cookie;

const samples = [
  ['آزمایشی | یادآوری نظافت مشاعات', 'این پیام صرفاً برای آزمایش بخش پیام‌های عمومی سامانه نیکا ثبت شده است. لطفاً در استفاده از فضاهای مشترک، نظافت راهروها و آسانسور را رعایت کنیم.'],
  ['آزمایشی | سرویس آسانسور', 'این پیام آزمایشی است: برای حفظ ایمنی، در صورت مشاهده صدای غیرعادی یا اختلال در عملکرد آسانسور، موضوع را از طریق سامانه به مدیریت اطلاع دهید.'],
  ['آزمایشی | صرفه‌جویی در مصرف آب', 'این پیام صرفاً جهت تست است. با کنترل شیرآلات و گزارش نشتی‌ها می‌توانیم از هدررفت آب در ساختمان جلوگیری کنیم.'],
  ['آزمایشی | جلسه ساختمان', 'اطلاعیه آزمایشی: زمان و دستور جلسه نشست بعدی ساختمان پس از هماهنگی، از طریق همین بخش اعلام خواهد شد.'],
  ['آزمایشی | ایمنی ساختمان', 'این پیام برای آزمایش سامانه است. لطفاً از مسدود کردن راه‌پله‌ها و مسیرهای خروج اضطراری خودداری کنیم.'],
  ['آزمایشی | پارکینگ', 'پیام آزمایشی: هنگام ورود و خروج از پارکینگ، سرعت را کاهش دهید و مسیر عبور سایر خودروها را باز نگه دارید.'],
  ['آزمایشی | ارتباط با مدیریت', 'این پیام صرفاً جهت بررسی ثبت و نمایش پیام‌های عمومی است. پیشنهادها و موارد قابل پیگیری را می‌توانید از بخش مربوط در سامانه ارسال کنید.']
];

const created = [];
for (const [title, body] of samples) {
  const result = await call('/api/public-messages', 'POST', { title, body }, cookie);
  if (result.response.status !== 201 || !result.data.id) {
    throw new Error(`Message creation failed (${result.response.status}) for "${title}": ${result.data.message || result.data.error || 'unknown error'}; created so far: ${created.length}`);
  }
  created.push({ id: result.data.id, title });
}

const verify = await call('/api/public-messages?limit=50', 'GET', undefined, cookie);
if (!verify.response.ok) throw new Error(`Verification failed (${verify.response.status}) after creating ${created.length} messages`);
const visible = new Set((verify.data.messages || []).map(m => m.id));
const missing = created.filter(m => !visible.has(m.id));
if (missing.length) throw new Error(`Created ${created.length}, but verification could not find: ${missing.map(m => m.title).join(', ')}`);

console.log(JSON.stringify({ success: true, created: created.length, messages: created.map(m => m.title), verifiedVisible: created.length }, null, 2));
