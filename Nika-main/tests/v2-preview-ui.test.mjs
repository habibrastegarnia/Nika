import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../public/v2-preview.html', import.meta.url), 'utf8');
const js = await readFile(new URL('../public/js/v2-preview.js', import.meta.url), 'utf8');

test('v2 preview page is separate and loads its dedicated client', () => {
  assert.match(html, /ورود آزمایشی نسخه ۲/);
  assert.match(html, /\/js\/v2-preview\.js/);
  assert.doesNotMatch(html, /src="\/js\/main\.js/);
});

test('v2 preview client uses only isolated v2 auth endpoints', () => {
  assert.match(js, /\/api\/v2\/auth/);
  assert.match(js, /\/login/);
  assert.match(js, /\/me/);
  assert.match(js, /\/logout/);
  assert.doesNotMatch(js, /fetch\('\/api\/(login|me|logout)/);
  assert.match(js, /V2_DATABASE_NOT_CONFIGURED/);
  assert.match(js, /X-Nika-Client/);
});
