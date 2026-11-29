import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const root = new URL('../public/', import.meta.url);

test('تمام فایل‌های پوسته‌ی آفلاین واقعاً در پوشه‌ی public وجود دارند', async () => {
  const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
  const match = source.match(/const SHELL = \[(.*?)\];/s);
  assert.ok(match, 'فهرست SHELL باید تعریف شده باشد');
  const paths = [...match[1].matchAll(/'([^']+)'/g)].map(x => x[1]);
  for (const path of paths) {
    const file = path === '/' ? new URL('../public/index.html', import.meta.url) : new URL('../public' + path, import.meta.url);
    await access(file);
  }
});

test('کش آفلاین query version را هنگام بازیابی نادیده می‌گیرد و خطای ذخیره را مدیریت می‌کند', async () => {
  const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.match(source, /caches\.match\(r,\s*\{\s*ignoreSearch:\s*true\s*\}\)/);
  assert.match(source, /caches\.match\('\/',\s*\{\s*ignoreSearch:\s*true\s*\}\)/);
  assert.match(source, /caches\.open\(CACHE\)\.then\(c\s*=>\s*c\.put\(r,\s*copy\)\)\.catch/);
});


test('فایل پشتیبان همه جدول‌های افزوده‌شده و کلیدهای مرکب آفلاین را پوشش می‌دهد', async () => {
  const backup = await readFile(new URL('../src/backups.js', import.meta.url), 'utf8');
  const archive = await readFile(new URL('../public/offline-archive.html', import.meta.url), 'utf8');
  for (const table of [
    'public_user_submissions',
    'notice_comments',
    'notice_reactions',
    'event_occurrences',
    'official_calendar_cache'
  ]) {
    assert.match(backup, new RegExp("'" + table + "'"));
  }
  assert.match(archive, /table==='message_reads'\)return row\.message_id\+'\\|'\+row\.user_id/);
  assert.match(archive, /table==='official_calendar_cache'\)return String\(row\.year\)/);
});


test('فهرست پشتیبان با تمام جدول‌های نهایی مهاجرت‌ها تطبیق دارد', async () => {
  const backup = await readFile(new URL('../src/backups.js', import.meta.url), 'utf8');
  const migrationDir = new URL('../migrations/', import.meta.url);
  const files = (await readdir(migrationDir)).filter(name => name.endsWith('.sql'));
  const archiveMatch = backup.match(/const ARCHIVE_TABLES = \\[([\\s\\S]*?)\\];/);
  assert.ok(archiveMatch, 'فهرست ARCHIVE_TABLES باید وجود داشته باشد');
  const archived = new Set([...archiveMatch[1].matchAll(/'([a-z_]+)'/g)].map(match => match[1]));
  const schemaTables = new Set();
  for (const file of files) {
    const sql = await readFile(new URL(file, migrationDir), 'utf8');
    for (const match of sql.matchAll(/CREATE\\s+TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?\\s+([a-z_][a-z0-9_]*)/gi)) {
      schemaTables.add(match[1]);
    }
  }
  // جدول staging در مهاجرت 0004 پس از انتقال داده‌ها به user_roles تغییر نام می‌دهد.
  schemaTables.delete('user_roles_new');
  // نشست‌ها و شمارنده تلاش ورود، داده عملیاتی/امنیتی موقت‌اند و نباید بازیابی شوند.
  const intentionallyExcluded = new Set(['sessions', 'login_attempts']);
  const expectedArchive = new Set([...schemaTables].filter(name => !intentionallyExcluded.has(name)));
  assert.deepEqual([...archived].sort(), [...expectedArchive].sort(),
    'هر جدول پایدار باید در پشتیبان باشد و فقط جدول‌های موقت/امنیتی مستثنا شوند');
});
