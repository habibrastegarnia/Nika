import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';

const baseURL = (process.env.NIKA_BASE_URL || 'https://nika-homepage.habib-rastegarnia.workers.dev').replace(/\/$/, '');
const username = process.env.NIKA_USERNAME;
const password = process.env.NIKA_PASSWORD;
if (!username || !password) throw new Error('NIKA_USERNAME و NIKA_PASSWORD باید در GitHub Actions Secrets تعریف شوند.');

const outDir = path.resolve('brochure-capture');
await fs.rm(outDir, { recursive: true, force: true });
await fs.mkdir(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 1100 },
  deviceScaleFactor: 1,
  locale: 'fa-IR',
  timezoneId: 'Asia/Tehran'
});
const page = await context.newPage();
// Capture the application's actual built-in light theme (the app reads this key on startup).
await context.addInitScript(() => localStorage.setItem('nika-theme', 'light'));
const results = [];
const diagnostics = { console: [], pageErrors: [], failedRequests: [], responses: [] };
page.on('console', msg => { if (msg.type() === 'error') diagnostics.console.push(msg.text()); });
page.on('pageerror', err => diagnostics.pageErrors.push(String(err)));
page.on('requestfailed', req => diagnostics.failedRequests.push({ url: req.url(), error: req.failure()?.errorText }));
page.on('response', res => { if (res.status() >= 400) diagnostics.responses.push({ url: res.url(), status: res.status() }); });
const waitForApp = async () => {
  await page.locator('.phone').waitFor({ state: 'visible', timeout: 20000 });
  await page.waitForTimeout(1400);
};

try {
  await page.goto(baseURL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(5000);
  if (!(await page.locator('#nikaIdentifier').isVisible().catch(() => false))) {
    await page.screenshot({ path: path.join(outDir, 'diagnostic-initial-page.png'), fullPage: true });
    await fs.writeFile(path.join(outDir, 'diagnostic-initial-page.html'), await page.content(), 'utf8');
    await fs.writeFile(path.join(outDir, 'diagnostic-initial-page.json'), JSON.stringify({
      url: page.url(), title: await page.title(), bodyText: (await page.locator('body').innerText().catch(() => '')).slice(0, 12000), diagnostics
    }, null, 2), 'utf8');
    throw new Error('فرم ورود در صفحه اولیه نمایش داده نشد؛ تصویر، HTML و گزارش خطا برای بررسی ذخیره شد.');
  }
  await page.locator('#nikaIdentifier').waitFor({ state: 'visible', timeout: 20000 });
  await page.locator('#nikaIdentifier').fill(username);
  await page.locator('#nikaPassword').fill(password);
  await page.locator('#nikaLogin').click();
  await page.waitForTimeout(1800);

  if (await page.locator('#nikaForce').isVisible().catch(() => false)) {
    throw new Error('این حساب به تغییر اجباری رمز نیاز دارد؛ اسکریپت عمداً رمز را تغییر نمی‌دهد.');
  }
  const loginError = (await page.locator('#loginError').textContent().catch(() => ''))?.trim();
  if (loginError) throw new Error('ورود انجام نشد: ' + loginError);
  await waitForApp();

  const targets = [
    { label: 'خانه', selector: null, file: '01-home.png' },
    { label: 'حساب من', selector: '.nav-item[data-nav="حساب من"]', file: '02-account.png' },
    { label: 'مالی', selector: '.nav-item[data-nav="مالی"]', file: '03-finance.png' },
    { label: 'پیام‌ها', selector: '.nav-item[data-nav="پیام‌ها"]', file: '04-messages.png' },
    { label: 'مقررات', selector: '.category[data-menu="rules"]', file: '05-rules.png' },
    { label: 'درخواست‌ها', selector: '.category[data-menu="requests"]', file: '06-requests.png' },
    { label: 'تقویم', selector: '.category[data-menu="calendar"]', file: '07-calendar.png' },
    { label: 'تابلوی ساختمان', selector: '#boardAll', file: '08-board.png' },
    { label: 'پیام‌های عمومی', selector: '#noticeAll', file: '09-public-messages.png' }
  ];

  for (const target of targets) {
    if (target.selector) {
      await page.goto(baseURL, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await waitForApp();
      const control = page.locator(target.selector).first();
      if (!(await control.isVisible().catch(() => false))) {
        results.push({ page: target.label, status: 'not-visible-or-not-permitted' });
        continue;
      }
      try {
        await control.scrollIntoViewIfNeeded({ timeout: 5000 });
        await control.click({ timeout: 8000, force: target.label === 'تابلوی ساختمان' });
        await page.waitForTimeout(1300);
      } catch (err) {
        results.push({ page: target.label, status: 'navigation-failed', error: String(err).slice(0, 500) });
        continue;
      }
    }
    const theme = await page.locator('html').getAttribute('data-theme');
    if (theme !== 'light') throw new Error(`Light theme did not apply on ${target.label}; actual theme=${theme}`);
    await page.screenshot({
      path: path.join(outDir, target.file),
      fullPage: true,
      animations: 'disabled'
    });
    results.push({ page: target.label, status: 'captured', file: target.file, path: new URL(page.url()).pathname });
  }

  await fs.writeFile(path.join(outDir, 'capture-report.json'), JSON.stringify({
    capturedAt: new Date().toISOString(),
    baseURL,
    theme: 'light',
    note: 'Screenshots use the application's native light theme. Review for personal or financial information before brochure publication.',
    results
  }, null, 2), 'utf8');
  console.log(JSON.stringify(results, null, 2));
} finally {
  await context.close();
  await browser.close();
}
