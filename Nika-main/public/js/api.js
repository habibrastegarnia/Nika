import { S } from './state.js';
// حالت نمایشی فقط در مرورگر و با داده‌های ساختگی اجرا می‌شود؛ هیچ درخواست API به سرور ارسال نمی‌کند.
const DEMO_MODE = new URLSearchParams(location.search).get('demo') === '1';
const DEMO_PERIOD = (() => {
  try {
    const parts = new Intl.DateTimeFormat('en-u-ca-persian', { year: 'numeric', month: '2-digit', timeZone: 'Asia/Tehran' }).formatToParts(new Date());
    const year = parts.find(part => part.type === 'year')?.value;
    const month = parts.find(part => part.type === 'month')?.value;
    return year && month ? year + '-' + month.padStart(2, '0') : '1405-09';
  } catch { return '1405-09'; }
})();
const DEMO_DATA = {
  monthlyStatus: {
    fund: 'monthly', period: DEMO_PERIOD, monthlyAmount: 1500000,
    charges: { units: 32, registeredUnits: 32, total: 48000000, paid: 36000000, pending: 3000000, unpaid: 9000000,
      paidUnits: 23, pendingUnits: 2, unpaidUnits: 7,
      paidUnitNumbers: ['101','102','103','104','201','202','203','204','301','302','303','304','401','402','403','404','501','502','503','504','601','602','603'],
      pendingUnitNumbers: ['701','702'], unpaidUnitNumbers: ['604','703','704','801','802','803','804'] }
  },
  distribution: { monthly: { expenses: [
    { category: 'قبوض و خدمات', total: 4200000 }, { category: 'حقوق و دستمزد', total: 6800000 },
    { category: 'نظافت و نگهداری', total: 3100000 }, { category: 'تعمیرات و تأسیسات', total: 1900000 },
    { category: 'سایر هزینه‌ها', total: 900000 }
  ], total: 16900000, balance: 19100000 }, monthlyPeriods: [DEMO_PERIOD] },
  ownerFund: { fund: 'owner', year: '1405', carryover: 12000000, approvedShare: 320000000, receipts: 210000000,
    expenses: 45000000, actualResources: 222000000, actualBalance: 177000000,
    expectedResources: 332000000, expectedBalance: 287000000, uncollected: 110000000,
    debtors: [{ unitNumber: '103', balance: 10000000 }, { unitNumber: '204', balance: 10000000 }, { unitNumber: '503', balance: 10000000 }] },
  notices: [{ id: 'demo-notice-1', title: 'اطلاعیه نمونه مدیریت ساختمان', body: 'این پیام صرفاً برای نمایش نسخه آزمایشی نیکا تهیه شده است. اطلاعات و مبالغ نمایش‌داده‌شده واقعی نیستند.', created_at: new Date().toISOString() }],
  publicMessages: [{ id: 'demo-message-1', title: 'پیشنهاد نمونه برای بهبود ساختمان', body: 'پیشنهاد می‌شود برنامه نظافت مشاعات به‌صورت هفتگی اطلاع‌رسانی شود. این یک پیام ساختگی برای نمایش امکانات سامانه است.', author_name: 'کاربر نمونه', author_label: 'ساکن واحد', created_at: new Date().toISOString(), comment_count: 2, reaction_count: 5 }],
  events: { items: [] },
  summary: { unreadMessages: 2, pendingApprovals: 0, newRequests: 1 }
};
function demoResponse(path, method) {
  if (method !== 'GET') throw Object.assign(new Error('در حالت نمایشی امکان ثبت، ویرایش یا حذف اطلاعات وجود ندارد.'), { code: 'DEMO_READ_ONLY', status: 403 });
  const clean = path.split('?')[0];
  if (clean === '/finance/monthly-status') return DEMO_DATA.monthlyStatus;
  if (clean === '/finance/expense-distribution') return DEMO_DATA.distribution;
  if (clean === '/finance/owner-fund-status') return DEMO_DATA.ownerFund;
  if (clean === '/notices') return { notices: DEMO_DATA.notices };
  if (clean === '/public-messages') return { messages: DEMO_DATA.publicMessages };
  if (/^\/public-messages\/[^/]+\/discussion$/.test(clean)) return { message: DEMO_DATA.publicMessages[0], comments: [], reactions: [{ reaction: 'like', count: 5 }], myReaction: null };
  if (clean === '/events') return DEMO_DATA.events;
  if (clean === '/summary') return DEMO_DATA.summary;
  return {};
}

// ارتباط با API؛ نشست در کوکی HttpOnly نگه‌داری می‌شود (توکن هرگز در دسترس جاوااسکریپت نیست)
const hooks = { authLost: () => {}, forcePassword: () => {} };
export const setHooks = h => Object.assign(hooks, h);

export async function api(path, { method = 'GET', body } = {}) {
  if (DEMO_MODE) return demoResponse(path, method);
  let r;
  try {
    r = await fetch('/api' + path, {
      method, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Nika-Client': '1', 'X-Nika-Workspace': (S.workspace || 'resident') },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch { throw Object.assign(new Error('ارتباط با سرور برقرار نشد؛ اینترنت را بررسی کنید'), { code: 'NETWORK' }); }
  let d = {};
  try { d = await r.json(); } catch {}
  if (!r.ok) {
    const e = Object.assign(new Error(d.message || 'خطا در ارتباط با سرور'), { code: d.error, status: r.status });
    if (r.status === 401 && !['/login', '/me'].includes(path)) hooks.authLost();
    if (d.error === 'PASSWORD_CHANGE_REQUIRED') hooks.forcePassword();
    throw e;
  }
  return d;
}
