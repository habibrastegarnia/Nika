import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('ماژول‌های مشترک در تمام workspaceها از URL یکسان استفاده می‌کنند', async () => {
  const [main, admin, pages, ui] = await Promise.all([
    readFile(new URL('../public/js/main.js', import.meta.url), 'utf8'),
    readFile(new URL('../public/js/admin.js', import.meta.url), 'utf8'),
    readFile(new URL('../public/js/pages.js', import.meta.url), 'utf8'),
    readFile(new URL('../public/js/ui.js', import.meta.url), 'utf8')
  ]);
  const modules = { main, admin, pages, ui };
  const importUrl = (source, name) => {
    const escapedName = name.replace('.', '\\.');
    const match = source.match(new RegExp("from '\\./" + escapedName + "\\?([^']+)'"));
    return match ? name + '?' + match[1] : null;
  };
  for (const name of ['util.js', 'ui.js', 'icons.js']) {
    const users = Object.entries(modules).filter(([key]) =>
      name !== 'ui.js' || key !== 'ui'
    );
    const urls = users.map(([key, source]) => [key, importUrl(source, name)]);
    assert.equal(urls.length, users.length, name + ' باید در همه مصرف‌کننده‌ها با نسخه مشخص وارد شود');
    assert.ok(urls.length >= 2, name + ' باید در چند ماژول استفاده شود');
    assert.equal(new Set(urls.map(([, url]) => url)).size, 1,
      name + ' باید در همه مصرف‌کننده‌ها URL یکسان داشته باشد: ' + JSON.stringify(urls));
  }
  const pageUrls = [importUrl(main, 'pages.js'), importUrl(admin, 'pages.js')];
  assert.equal(pageUrls[0], pageUrls[1], 'admin و main باید یک نسخه از pages را وارد کنند');
});

test('تشخیص HTML امن بین نسخه‌های تکراری util نیز پایدار می‌ماند', async () => {
  const source = await readFile(new URL('../public/js/util.js', import.meta.url), 'utf8');
  assert.match(source, /Symbol\.for\(['"]nika\.safe-html['"]\)/);
  assert.match(source, /v\[SAFE_HTML\]\s*===\s*true/);
});

test('onSubmit مجموعه ورودی‌های مبلغ را با querySelectorAll می‌گیرد', async () => {
  const source = await readFile(new URL('../public/js/ui.js', import.meta.url), 'utf8');
  const start = source.indexOf('export function onSubmit(');
  const end = source.indexOf('\nexport const num', start);
  assert.ok(start >= 0 && end > start, 'تابع onSubmit باید وجود داشته باشد');
  const body = source.slice(start, end);
  assert.match(body, /\$\$\(['"]input\[name="amount"\], input\[data-money="true"\]['"],\s*form\)/);
  assert.equal(body.split('\n').some(line => line.startsWith("  $('input[name")), false);
});

test('میانبرهای مالی فرم مربوط را در پنجره شناور باز می‌کنند، نه داخل داشبورد', async () => {
  const source = await readFile(new URL('../public/js/admin.js', import.meta.url), 'utf8');
  const start = source.indexOf('async function financeTab()');
  const end = source.indexOf('\nasync function registerUnitPaymentTab()', start);
  assert.ok(start >= 0 && end > start, 'تابع financeTab باید وجود داشته باشد');
  const body = source.slice(start, end);
  assert.match(body, /\$\{raw\(join\(shortcuts\)\)\}/);
  assert.match(body, /class="categories is-manager nika-finance-shortcuts"/);
  assert.match(body, /class="category nika-finance-shortcut"/);
  assert.match(body, /raw\(iconMarkup\(iconName\)\)/);
  assert.match(body, /addShortcut\('unit-payment', 'ثبت شارژ واحدها', 'wallet'\)/);
  assert.match(body, /addShortcut\('payment-approvals', 'تأیید پرداخت‌ها', 'badge-check'\)/);
  assert.match(body, /addShortcut\('expense-create', 'ثبت هزینه', 'receipt-text'\)/);
  assert.match(body, /addShortcut\('expense-review', 'بررسی درخواست‌های هزینه', 'clipboard-list'\)/);
  assert.match(body, /addShortcut\('expense-finalize', 'تأیید نهایی هزینه‌ها', 'shield-check'\)/);
  assert.match(body, /openModal\(action\.title, action\.view\.html\)/);
  assert.match(body, /action\.view\.bind\?\.\(modal\)/);
  assert.doesNotMatch(body, /\$\{raw\(join\(panels\)\)\}/);
  assert.doesNotMatch(body, /financeSection\(/);
  const reload = source.match(/const reload = \(\) => \{ closeChildModal\(\); return loadTab\(\); \};/);
  assert.ok(reload, 'پس از عملیات موفق، فقط پنجره فرعی بسته و پنجره مدیریت تازه‌سازی شود');
});

test('تمام آیکون‌های پنجره پیام و انتخاب مخاطب در رجیستری موجودند', async () => {
  const [icons, pages] = await Promise.all([
    readFile(new URL('../public/js/icons.js', import.meta.url), 'utf8'),
    readFile(new URL('../public/js/pages.js', import.meta.url), 'utf8')
  ]);
  const required = ['inbox', 'send', 'pencil', 'megaphone', 'nika-board', 'user-round-check'];
  for (const name of required) {
    assert.ok(icons.includes("'" + name + "':") || icons.includes(name + ":"), 'آیکون ' + name + ' باید ثبت شده باشد');
  }
  assert.match(pages, /function openMessageRecipientPicker\(/);
  assert.match(pages, /iconMarkup\('user-round-check'\)/);
});



test('میانبرهای مدیریتی نیز در پنجره شناور مشترک باز می‌شوند', async () => {
  const [admin, ui] = await Promise.all([
    readFile(new URL('../public/js/admin.js', import.meta.url), 'utf8'),
    readFile(new URL('../public/js/ui.js', import.meta.url), 'utf8')
  ]);
  assert.match(admin, /route\('خانه', title, '', html/);
  assert.match(admin, /id="managerPageContent"/);
  const start = admin.indexOf('async function loadTab()');
  const end = admin.indexOf('const reload =', start);
  const body = admin.slice(start, end);
  assert.match(body, /\$\('#managerPageContent'\)/);
  assert.doesNotMatch(body, /\.page-view|data-page-close/);
  assert.match(ui, /export function closeChildModal\(\)/);
});

test('تمام صفحات داخلی از همان پنجره شناور مشترک صندوق پیام استفاده می‌کنند', async () => {
  const source = await readFile(new URL('../public/js/ui.js', import.meta.url), 'utf8');
  const start = source.indexOf('export function route(');
  const end = source.indexOf('\nasync function run(', start);
  assert.ok(start >= 0 && end > start, 'تابع route باید وجود داشته باشد');
  const body = source.slice(start, end);
  assert.match(body, /replaceRouteModal\(title, body\)/);
  assert.doesNotMatch(body, /#pageView|page-close/);
  assert.match(source, /const modalStack = \[\]/);
  assert.match(source, /modalStack\.push\(/);
  assert.match(source, /modalStack\.pop\(/);
  assert.match(source, /handlers\[name\] = host\[name\]/);
  assert.match(source, /host\[name\] = previous\.handlers\[name\]/);
  assert.match(source, /page-modal-sub/);
});


test('تقویم خانه ماهانه و تقویم اصلی روزهای رویداد را انتخاب‌پذیر نشان می‌دهند', async () => {
  const source = await readFile(new URL('../public/js/pages.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/app.css', import.meta.url), 'utf8');
  assert.match(html, /aria-label="تقویم ماهانه ساختمان"/);
  assert.match(source, /export async function loadMonthlyDashboardCalendar\(\)/);
  assert.match(source, /for \(let d = 1; d <= len; d\+\+\)/);
  assert.match(source, /data-month-day=/);
  assert.match(source, /host\.onclick = event =>/);
  assert.match(source, /const holidayDays = new Set\(items\.filter\(event => event\.isOfficialHoliday\)/);
  assert.match(source, /data-day=/);
  assert.match(source, /dayCalendarHost\.onclick = event =>/);
  assert.match(css, /\.weekly \.weekly-calendar span\.day-cell\.selected/);
  assert.match(css, /\.weekly \.weekly-calendar span\.day-cell\.holiday \.day-number/);
  assert.match(css, /\.weekly \.weekly-calendar span\.day-cell\.next-event \.day-number/);
  assert.doesNotMatch(html, /تقویم هفتگی ساختمان/);
});

test('اسلاید وضعیت مالی فشرده است و سه وضعیت پرداخت را در یک ردیف نشان می‌دهد', async () => {
  const [html, pages, css] = await Promise.all([
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/js/pages.js', import.meta.url), 'utf8'),
    readFile(new URL('../public/app.css', import.meta.url), 'utf8')
  ]);
  const start = html.indexOf('<article class="slide financial"');
  const slide = html.slice(start, html.indexOf('</article>', start));
  assert.doesNotMatch(slide, /شارژ قابل وصول|chargeTotal/, 'مبلغ قابل وصول از سربرگ حذف شده باشد');
  for (const id of ['paidPct', 'pendingPct', 'unpaidPct']) assert.ok(slide.includes('id="' + id + '"'));
  assert.match(css, /#carousel \.slide\.financial \.legend\{[\s\S]*?grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(pages, /count\.textContent = c \? fa\(Number\.isFinite\(Number\(c\.unpaidUnits\)\) \? Number\(c\.unpaidUnits\) : units\.length\) : '—'/);
  assert.match(pages, /button\.onclick = \(\) =>/);
  assert.match(pages, /Array\.isArray\(c\?\.unpaidUnitNumbers\) \? c\.unpaidUnitNumbers : \[\]/);
  assert.match(pages, /openModal\(.*واحدهای بدون پرداخت/);
});


test('انتخابگر ماه در سربرگ اسلاید وضعیت مالی باقی می‌ماند', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/app.css', import.meta.url), 'utf8');
  const start = html.indexOf('<article class="slide financial"');
  const slide = html.slice(start, html.indexOf('</article>', start));
  assert.match(slide, /<select class="month"[^>]*id="finMonth"/, 'انتخابگر ماه در سربرگ اسلاید وجود داشته باشد');
  assert.match(css, /#carousel \.slide\.financial \.slide-head>\.month\{[\s\S]*?display:block;[\s\S]*?visibility:visible/);
  assert.match(css, /#carousel \.slide\.financial \.slide-head>\.month\{[\s\S]*?flex:0 0 auto/);
});


test('اسلاید خانه تقویم ماهانه و انتخاب‌پذیر دارد و میانبر مناسبت‌های رسمی را جدا نشان می‌دهد', async () => {
  const [html, pages, css] = await Promise.all([
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/js/pages.js', import.meta.url), 'utf8'),
    readFile(new URL('../public/app.css', import.meta.url), 'utf8')
  ]);
  assert.match(html, /aria-label="تقویم ماهانه ساختمان"/);
  assert.match(html, /id="weeklyCalendarDays"/);
  assert.match(pages, /export async function loadMonthlyDashboardCalendar\(\)/);
  assert.match(pages, /for \(let d = 1; d <= len; d\+\+\)/);
  assert.match(pages, /data-month-day=/);
  assert.match(pages, /host\.onclick = event =>/);
  assert.match(pages, /const officialItems = items\.filter\(e => String\(e\.id\)\.startsWith\('holiday:'\)\)/);
  assert.match(pages, /مناسبت‌های تقویم رسمی/);
  assert.match(pages, /data-day=/);
  assert.match(pages, /dayCalendarHost\.onclick = event =>/);
  assert.match(css, /\.weekly \.weekly-calendar span\.day-cell\.selected/);
});
