// دریافت و نگهداری آفلاین مناسبت‌ها و تعطیلات تقویم رسمی ایران
// منبع داده: مجموعه FarsiUI که منبع آن مرکز تقویم دانشگاه تهران اعلام شده است.
const CALENDAR_BASE = 'https://raw.githubusercontent.com/MiladJoodi/FarsiUI/main/calendar';
const SOURCE_HOME = 'https://github.com/MiladJoodi/FarsiUI';

async function fetchJson(url, fetcher) {
  const response = await fetcher(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('calendar source HTTP ' + response.status);
  return response.json();
}

function normalizeItems(year, holidays, observances) {
  const items = [];
  const add = (item, official, index) => {
    const date = String(item?.date || '');
    const title = typeof item?.title === 'string' ? item.title : item?.title?.fa;
    if (!new RegExp('^' + year + '-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$').test(date) || typeof title !== 'string' || !title.trim()) {
      throw new Error('invalid calendar item for ' + year);
    }
    items.push({
      id: 'holiday:' + String(item.id || (date + '-' + index)),
      title: title.trim(),
      event_date: date,
      event_time: null,
      body: official ? 'تعطیل رسمی' : 'مناسبت تقویم رسمی',
      recurrence: 'none',
      recurrence_date: date,
      isHoliday: official,
      isOfficialHoliday: official,
      isOccasion: !official,
      calendarType: official ? 'holiday' : 'occasion'
    });
  };
  holidays.items.forEach((item, index) => add(item, true, 'h' + index));
  observances.items.forEach((item, index) => add(item, false, 'e' + index));
  if (items.length < 5) throw new Error('calendar source returned incomplete data for ' + year);
  items.sort((a, b) => a.event_date.localeCompare(b.event_date) || a.title.localeCompare(b.title, 'fa'));
  return items;
}

async function readPublishedYears(fetcher) {
  const meta = await fetchJson(CALENDAR_BASE + '/meta.json', fetcher);
  if (!Array.isArray(meta.years)) throw new Error('invalid calendar metadata');
  return meta;
}

async function syncYear(db, year, meta, fetcher) {
  const base = CALENDAR_BASE + '/years/' + year;
  const [holidays, observances] = await Promise.all([
    fetchJson(base + '/holidays.json', fetcher),
    fetchJson(base + '/events.json', fetcher)
  ]);
  if (Number(holidays.year) !== year || Number(observances.year) !== year ||
      !Array.isArray(holidays.items) || !Array.isArray(observances.items)) {
    throw new Error('calendar year payload mismatch: ' + year);
  }
  const items = normalizeItems(year, holidays, observances);
  const version = [holidays.dataVersion, observances.dataVersion].filter(Boolean).join('+') || String(meta.dataVersion || 'unknown');
  await db.prepare(`INSERT INTO official_calendar_cache(year,items_json,data_version,source_url,updated_at)
    VALUES(?,?,?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(year) DO UPDATE SET items_json=excluded.items_json,data_version=excluded.data_version,
      source_url=excluded.source_url,updated_at=CURRENT_TIMESTAMP`)
    .bind(year, JSON.stringify(items), version, SOURCE_HOME).run();
  return { year, count: items.length, version };
}

// روزانه اجرا می‌شود؛ سال جاری و سال بعد فقط وقتی منبع آن‌ها را منتشر کرده باشد دریافت می‌شوند.
export async function syncOfficialCalendar(db, now = new Date(), fetcher = fetch) {
  const meta = await readPublishedYears(fetcher);
  const currentYear = Number(new Intl.DateTimeFormat('en-US-u-ca-persian', {
    timeZone: 'Asia/Tehran', year: 'numeric'
  }).formatToParts(now).find(part => part.type === 'year')?.value);
  const published = new Set(meta.years.map(Number));
  const results = [];
  for (const year of [currentYear, currentYear + 1]) {
    if (!published.has(year)) continue;
    try {
      results.push(await syncYear(db, year, meta, fetcher));
    } catch (error) {
      // نسخه قبلی در D1 دست‌نخورده می‌ماند تا هنگام قطعی منبع، تقویم خالی نشود.
      console.error('official calendar sync failed for ' + year, error);
    }
  }
  return results;
}

export async function readOfficialCalendar(db, year) {
  const row = await db.prepare('SELECT items_json FROM official_calendar_cache WHERE year=?').bind(year).first();
  if (!row?.items_json) return null;
  try {
    const items = JSON.parse(row.items_json);
    return Array.isArray(items) ? items : null;
  } catch {
    return null;
  }
}


// اولین بازدید در سال جاری، پیش از اجرای کران روزانه نیز کش را پر می‌کند.
// Promise مشترک، درخواست‌های هم‌زمان ماه‌های تقویم را تا حد امکان یکی می‌کند.
let bootstrapSyncPromise = null;
export async function loadOfficialCalendar(db, year, now = new Date(), fetcher = fetch) {
  const cached = await readOfficialCalendar(db, year);
  if (cached) return cached;
  const currentYear = Number(new Intl.DateTimeFormat('en-US-u-ca-persian', {
    timeZone: 'Asia/Tehran', year: 'numeric'
  }).formatToParts(now).find(part => part.type === 'year')?.value);
  if (Number(year) !== currentYear) return null;
  if (!bootstrapSyncPromise) {
    bootstrapSyncPromise = syncOfficialCalendar(db, now, fetcher)
      .catch(error => { console.error('official calendar initial sync failed', error); return []; })
      .finally(() => { bootstrapSyncPromise = null; });
  }
  await bootstrapSyncPromise;
  return readOfficialCalendar(db, year);
}

export const OFFICIAL_CALENDAR_SOURCE = SOURCE_HOME;
