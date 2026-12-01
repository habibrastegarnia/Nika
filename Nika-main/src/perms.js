// نقش‌ها و مجوزها. کنترل دسترسی همیشه سمت سرور انجام می‌شود.
export const ROLES = ['owner', 'resident', 'chair', 'finance', 'board', 'executive', 'system_admin', 'caretaker'];
export const EXTRA_ROLES = ['chair', 'finance', 'board', 'executive', 'caretaker'];

const BASE = ['notices.read', 'requests.create', 'messages.use', 'profile.write'];
export const ROLE_PERMS = {
  owner: ['finance.owner.read', 'finance.owner.pay'],
  resident: ['finance.monthly.read', 'finance.monthly.pay'],

  // مدیر اجرایی: مدیریت کاربران عادی، مشاهده و ثبت امور مالی، تأیید پرداخت‌ها و مدیریت پیام‌ها و تابلو.
  // تعیین نقش‌های مدیریتی و مدیریت حساب مدیران همچنان فقط در اختیار رئیس هیئت‌مدیره است.
  executive: ['users.read', 'users.manage', 'units.read', 'finance.owner.read', 'finance.monthly.read', 'finance.reports', 'finance.approve', 'expenses.create', 'messages.manage', 'notices.manage'],

  // مدیر مالی: مشاهده و ثبت امور مالی و رسیدگی به تأییدهای مالی؛ بدون دسترسی به تنظیمات ساختمان یا مدیریت کاربران.
  finance: ['users.read', 'units.read', 'finance.owner.read', 'finance.monthly.read', 'finance.approve', 'expenses.approve', 'expenses.create', 'finance.reports'],

  // عضو هیئت‌مدیره فقط امکان مشاهده امور مالی را دارد.
  board: ['users.read', 'finance.owner.read', 'finance.monthly.read', 'finance.reports'],

  // مدیر سامانه فقط اختیارات فنی و مدیریت حساب‌ها را دارد؛ نه عملیات ساختمان و نه تعیین نقش.
  system_admin: ['users.read', 'system.settings', 'system.data.manage', 'backup.manage'],

  caretaker: [],

  // اختیارات مدیریتی رئیس به‌صورت صریح تعریف شده‌اند تا مجوزهای فنی مدیر سامانه منتقل نشوند.
  chair: [
    'users.read', 'users.manage', 'users.delete', 'roles.assign',
    'units.read', 'units.manage',
    'finance.settings.read', 'finance.settings', 'finance.charge', 'finance.approve', 'expenses.create', 'expenses.approve', 'expenses.finalize',
    'finance.owner.read', 'finance.monthly.read', 'finance.reports',
    'requests.manage', 'messages.manage', 'notices.manage', 'public.messages.delete',
    'rules.manage', 'resolutions.manage', 'events.manage', 'documents.manage',
    'reports.read', 'audit.read', 'backup.manage', 'system.settings', 'system.data.manage'
  ]
};

// اختیاراتی که با جانشینی واگذار می‌شوند. جانشین رئیس فقط مشاهده و تأیید دارد.
export const DELEGATE_PERMS = {
  chair: [
    'users.read', 'units.read', 'finance.owner.read', 'finance.monthly.read',
    'finance.reports', 'finance.settings.read', 'finance.approve', 'expenses.approve', 'expenses.finalize',
    'reports.read', 'audit.read', 'rules.read', 'resolutions.read', 'events.read'
  ],
  finance: ROLE_PERMS.finance,
  // جانشین مدیر اجرایی اجازه ثبت یا مدیریت رویدادهای تقویم را ندارد.
  executive: ROLE_PERMS.executive.filter(permission => permission !== 'events.manage'),
  board: ROLE_PERMS.board
};
export function delegatedPerms(roles) {
  return [...new Set(roles.flatMap(role => DELEGATE_PERMS[role] || []))];
}

// مسئول اصلی هر عملیات برای الزام ثبت دلیل در زمان اقدام خارج از مسئولیت
export const PERMISSION_OWNER = {
  'users.manage': ['chair', 'executive'],
  'users.delete': 'chair',
  'finance.approve': ['chair', 'finance', 'executive'],
  'expenses.approve': ['chair', 'finance'],
  'expenses.create': ['chair', 'finance', 'executive'],
  'expenses.finalize': 'chair',
  'events.manage': 'chair',
  'requests.manage': 'chair',
  'messages.manage': ['chair', 'executive'],
  'notices.manage': ['chair', 'executive'],
  'public.messages.delete': 'chair',
  'units.manage': 'chair',
  'finance.charge': 'chair',
  'finance.settings': 'chair',
  'roles.assign': 'chair',
  'rules.manage': 'chair',
  'resolutions.manage': 'chair',
  'documents.manage': 'chair'
};

export function userPerms(roles) {
  const s = new Set(BASE);
  // مدیر سامانه‌ای که نقش ساکن/مالک ندارد، مجوزهای عمومی ساختمان را نمی‌گیرد.
  if (roles.includes('system_admin') && !roles.some(r => ['owner', 'resident'].includes(r))) {
    for (const p of ['notices.read', 'requests.create', 'messages.use']) s.delete(p);
  }
  for (const r of roles) for (const p of ROLE_PERMS[r] || []) s.add(p);
  return [...s];
}

export const can = (user, perm) => !!user && user.perms.includes(perm);
export const canAny = (user, perms) => perms.some(p => can(user, p));

// فقط رئیس هیئت‌مدیره می‌تواند نقش‌ها و مسئولیت‌های مدیریتی را واگذار کند.
export function assignableExtraRoles(user) {
  return can(user, 'roles.assign') ? EXTRA_ROLES : [];
}

// نقش‌های مدیریتی؛ حساب‌های دارای این نقش‌ها فقط توسط رئیس هیئت‌مدیره قابل مدیریت‌اند.
// (در غیر این صورت مدیر اجرایی یا مدیر سامانه می‌توانست رمز مدیر مالی را بازنشانی کند و با حساب او وارد شود
//  و جداسازی وظایف «ثبت‌کننده / تأییدکننده» را دور بزند.)
export const PRIVILEGED_ROLES = ['chair', 'finance', 'board', 'executive', 'system_admin'];
export function canManageTarget(actor, targetRoles) {
  if (!can(actor, 'users.manage')) return false;
  if (can(actor, 'roles.assign')) return true;
  return !targetRoles.some(r => PRIVILEGED_ROLES.includes(r));
}
