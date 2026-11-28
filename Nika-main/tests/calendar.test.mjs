import test from 'node:test';
import assert from 'node:assert/strict';
import { syncOfficialCalendar, readOfficialCalendar, loadOfficialCalendar } from '../src/calendar.js';

function fakeDb() {
  const rows = new Map();
  return {
    rows,
    prepare(sql) {
      return {
        args: [],
        bind(...args) { this.args = args; return this; },
        async run() {
          const [year, items_json, data_version, source_url] = this.args;
          rows.set(year, { items_json, data_version, source_url });
          return { meta: { changes: 1 } };
        },
        async first() { return rows.get(this.args[0]) || null; }
      };
    }
  };
}

test('تقویم رسمی از منبع سال منتشرشده دریافت و برای استفاده آفلاین ذخیره می‌شود', async () => {
  const db = fakeDb();
  const responses = {
    '/meta.json': { years: [1405], dataVersion: '1405.2.3' },
    '/1405/holidays.json': {
      year: 1405, dataVersion: 'h1',
      items: [{ id: 'h1', date: '1405-01-01', title: { fa: 'نوروز' }, isHoliday: true }]
    },
    '/1405/events.json': {
      year: 1405, dataVersion: 'e1',
      items: [
        { id: 'e1', date: '1405-01-06', title: { fa: 'روز امید' }, isHoliday: false },
        { id: 'e2', date: '1405-01-07', title: { fa: 'روز دوم' }, isHoliday: false },
        { id: 'e3', date: '1405-01-08', title: { fa: 'روز سوم' }, isHoliday: false },
        { id: 'e4', date: '1405-01-09', title: { fa: 'روز چهارم' }, isHoliday: false }
      ]
    }
  };
  const fetcher = async url => {
    const key = url.includes('/meta.json') ? '/meta.json'
      : url.includes('/holidays.json') ? '/1405/holidays.json' : '/1405/events.json';
    return new Response(JSON.stringify(responses[key]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const result = await syncOfficialCalendar(db, new Date('2026-11-28T12:00:00Z'), fetcher);
  assert.equal(result.length, 1);
  const cached = await readOfficialCalendar(db, 1405);
  assert.equal(cached.length, 5);
  assert.equal(cached[0].id.startsWith('holiday:'), true);
  assert.equal(cached.find(x => x.isOfficialHoliday).title, 'نوروز');
  assert.equal(cached.find(x => x.isOccasion).title, 'روز امید');
});

test('اولین بازدید تقویم سال جاری، کش را بدون انتظار برای کران روزانه پر می‌کند', async () => {
  const db = fakeDb();
  const fetcher = async url => {
    const payload = url.endsWith('/meta.json') ? { years: [1405] }
      : url.endsWith('/holidays.json') ? { year: 1405, items: [{ date: '1405-01-01', title: { fa: 'نوروز' } }] }
      : { year: 1405, items: [
          { date: '1405-01-02', title: { fa: 'مناسبت یک' } },
          { date: '1405-01-03', title: { fa: 'مناسبت دو' } },
          { date: '1405-01-04', title: { fa: 'مناسبت سه' } },
          { date: '1405-01-05', title: { fa: 'مناسبت چهار' } }
        ] };
    return new Response(JSON.stringify(payload), { status: 200 });
  };
  const items = await loadOfficialCalendar(db, 1405, new Date('2026-11-28T12:00:00Z'), fetcher);
  assert.equal(items.length, 5);
  assert.equal((await readOfficialCalendar(db, 1405)).length, 5);
});

test('اگر سال بعد هنوز منتشر نشده باشد، داده‌ای برای آن ساخته نمی‌شود', async () => {
  const db = fakeDb();
  const fetcher = async url => {
    const payload = url.endsWith('/meta.json') ? { years: [1405] }
      : url.endsWith('/holidays.json') ? { year: 1405, items: [{ date: '1405-01-01', title: { fa: 'نوروز' } }] }
      : { year: 1405, items: [
          { date: '1405-01-02', title: { fa: 'مناسبت یک' } },
          { date: '1405-01-03', title: { fa: 'مناسبت دو' } },
          { date: '1405-01-04', title: { fa: 'مناسبت سه' } },
          { date: '1405-01-05', title: { fa: 'مناسبت چهار' } }
        ] };
    return new Response(JSON.stringify(payload), { status: 200 });
  };
  const result = await syncOfficialCalendar(db, new Date('2026-11-28T12:00:00Z'), fetcher);
  assert.equal(result.length, 1);
  assert.equal(await readOfficialCalendar(db, 1406), null);
});

test('در صورت خطای منبع، نسخه ذخیره‌شده پاک نمی‌شود', async () => {
  const db = fakeDb();
  db.rows.set(1405, { items_json: JSON.stringify([{ title: 'نسخه قبلی' }]) });
  const fetcher = async () => new Response('{}', { status: 503 });
  await assert.rejects(syncOfficialCalendar(db, new Date('2026-11-28T12:00:00Z'), fetcher));
  assert.equal((await readOfficialCalendar(db, 1405))[0].title, 'نسخه قبلی');
});
