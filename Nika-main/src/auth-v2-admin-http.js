// Isolated v2 building administration endpoints. All operations use DB_V2 only.
import {
  authenticateV2, bootstrapInitialChairV2, provisionBuildingMembersV2,
  assignManagementRoleV2, revokeManagementRoleV2, transferChairV2,
  replaceUnitMemberV2
} from './auth-v2.js';
import { err, normDigits, normPhone, readJson, reply } from './lib.js';

const COOKIE = 'nika_v2_session';
function cookieValue(request) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index >= 0 && part.slice(0, index).trim() === COOKIE) return part.slice(index + 1).trim();
  }
  return '';
}
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function mapError(error) {
  const code = error?.message || '';
  const map = {
    INVALID_INITIAL_CHAIR: [400, 'INVALID_INPUT', 'اطلاعات رئیس اولیه معتبر نیست'],
    INITIAL_CHAIR_BOOTSTRAP_NOT_COMPLETED: [409, 'BOOTSTRAP_NOT_COMPLETED', 'راه‌اندازی اولیه انجام نشد؛ وضعیت ثبت اطلاعات را بررسی کنید'],
    UNIT_NOT_FOUND: [404, 'UNIT_NOT_FOUND', 'واحد انتخاب‌شده پیدا نشد'],
    INVALID_BUILDING_ENROLLMENT: [400, 'INVALID_INPUT', 'فهرست کاربران معتبر نیست'],
    INVALID_BUILDING_MEMBER: [400, 'INVALID_MEMBER', 'اطلاعات یکی از کاربران معتبر نیست'],
    DUPLICATE_UNIT_RELATION: [400, 'DUPLICATE_MEMBER', 'برای یک واحد، نوع عضویت تکراری ارسال شده است'],
    CURRENT_UNIT_MEMBER_EXISTS: [409, 'MEMBER_EXISTS', 'برای این واحد و نوع عضویت، کاربر فعال وجود دارد'],
    BUILDING_ENROLLMENT_NOT_COMPLETED: [409, 'ENROLLMENT_NOT_COMPLETED', 'ثبت گروهی کامل نشد'],
    CHAIR_AUTH_REQUIRED: [403, 'CHAIR_REQUIRED', 'فقط رئیس فعلی هیئت‌مدیره مجاز است'],
    INVALID_MANAGEMENT_ROLE_CHANGE: [400, 'INVALID_ROLE', 'نقش انتخاب‌شده معتبر نیست'],
    TARGET_USER_NOT_ACTIVE: [404, 'USER_NOT_FOUND', 'کاربر فعال پیدا نشد'],
    TARGET_HAS_NO_CURRENT_UNIT: [400, 'MEMBER_REQUIRED', 'کاربر باید مالک یا ساکن فعلی یک واحد باشد'],
    MANAGEMENT_ROLE_NOT_ASSIGNABLE: [400, 'ROLE_NOT_ASSIGNABLE', 'این نقش قابل واگذاری نیست'],
    ROLE_ALREADY_ASSIGNED: [409, 'ROLE_ALREADY_ASSIGNED', 'این نقش قبلاً به کاربر واگذار شده است'],
    ACTIVE_ROLE_NOT_FOUND: [404, 'ACTIVE_ROLE_NOT_FOUND', 'نقش فعال موردنظر پیدا نشد'],
    INVALID_CHAIR_TRANSFER: [400, 'INVALID_TRANSFER', 'اطلاعات انتقال ریاست معتبر نیست'],
    CHAIR_TRANSFER_NOT_COMPLETED: [409, 'TRANSFER_NOT_COMPLETED', 'انتقال ریاست انجام نشد؛ شرایط انتقال را بررسی کنید'],
    INVALID_UNIT_MEMBER_REPLACEMENT: [400, 'INVALID_REPLACEMENT', 'اطلاعات جایگزینی کاربر معتبر نیست'],
    CURRENT_UNIT_MEMBER_NOT_FOUND: [404, 'MEMBER_NOT_FOUND', 'عضویت فعلی پیدا نشد'],
    CHAIR_SUCCESSION_REQUIRED: [409, 'CHAIR_SUCCESSION_REQUIRED', 'ابتدا باید ریاست به فرد دیگری منتقل شود'],
    UNIT_MEMBER_REPLACEMENT_NOT_COMPLETED: [409, 'REPLACEMENT_NOT_COMPLETED', 'جایگزینی کاربر کامل نشد']
  };
  const entry = map[code];
  if (entry) throw err(entry[0], entry[1], entry[2]);
  throw error;
}
function normalizeMember(member) {
  if (!member || typeof member !== 'object') throw err(400, 'INVALID_MEMBER', 'اطلاعات کاربر معتبر نیست');
  const rawMobile = typeof member.mobile === 'string' ? normDigits(member.mobile) : '';
  const mobile = normPhone(rawMobile);
  if (!mobile) throw err(400, 'INVALID_PHONE', 'شماره موبایل معتبر نیست');
  return {
    unitCode: typeof member.unitCode === 'string' ? normDigits(member.unitCode) : '',
    relation: member.relation,
    fullName: typeof member.fullName === 'string' ? member.fullName.trim() : '',
    mobile
  };
}

export async function handleAdminV2(request, env, url) {
  if (!url.pathname.startsWith('/api/v2/admin/') && !['/api/v2/payments','/api/v2/payments/me'].includes(url.pathname)) return null;
  if (!env.DB_V2) throw err(503, 'V2_DATABASE_NOT_CONFIGURED', 'پایگاه داده مستقل نسخه آزمایشی هنوز متصل نشده است');
  if (!['GET', 'HEAD'].includes(request.method)) {
    if (request.headers.get('Origin') !== url.origin || request.headers.get('X-Nika-Client') !== '1') {
      throw err(403, 'BAD_ORIGIN', 'درخواست نامعتبر است');
    }
  }

  if (request.method === 'POST' && url.pathname === '/api/v2/admin/bootstrap') {
    const secret = request.headers.get('X-Nika-Bootstrap') || '';
    if (!env.V2_BOOTSTRAP_TOKEN || !safeEqual(secret, env.V2_BOOTSTRAP_TOKEN)) {
      throw err(403, 'BOOTSTRAP_FORBIDDEN', 'کلید راه‌اندازی اولیه معتبر نیست');
    }
    const body = await readJson(request, 8192);
    try {
      const result = await bootstrapInitialChairV2(env.DB_V2, {
        bootstrapToken: secret,
        unitCode: typeof body.unitCode === 'string' ? normDigits(body.unitCode) : '',
        relation: body.relation,
        fullName: body.fullName,
        mobile: typeof body.mobile === 'string' ? normPhone(normDigits(body.mobile)) : null
      });
      return reply({ ok: true, completed: true, user: result.user });
    } catch (error) { mapError(error); }
  }

  const user = await authenticateV2(env.DB_V2, cookieValue(request));
  if (!user) throw err(401, 'UNAUTHENTICATED', 'لطفاً وارد شوید');


  if (request.method==='POST' && url.pathname==='/api/v2/payments') {
    const body=await readJson(request,4096), fundCode=body.fundCode, amount=Number(body.amount), method=body.method;
    const paidAt=typeof body.paidAt==='string'&&body.paidAt?body.paidAt:new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
    if(!['monthly','owner'].includes(fundCode)||!Number.isSafeInteger(amount)||amount<=0||amount>100000000000||!['cash','card','transfer','other'].includes(method)||!Number.isFinite(Date.parse(paidAt))) throw err(400,'INVALID_PAYMENT','مبلغ یا مشخصات پرداخت معتبر نیست');
    const fund=await env.DB_V2.prepare("SELECT id,liable_relation FROM funds WHERE code=? AND is_active=1").bind(fundCode).first();
    if(!fund) throw err(404,'FUND_NOT_FOUND','صندوق پیدا نشد');
    const member=await env.DB_V2.prepare("SELECT 1 AS ok FROM unit_memberships WHERE user_id=? AND relation=? AND valid_to IS NULL LIMIT 1").bind(user.id,fund.liable_relation).first();
    if(!member) throw err(403,'PAYMENT_RELATION_REQUIRED','عضویت فعال متناسب با نوع پرداخت لازم است');
    const now=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
    const result=await env.DB_V2.prepare("INSERT INTO payments(fund_id,payer_user_id,amount,method,paid_at,status,recorded_by,created_at) VALUES(?,?,?,?,?,'recorded',?,?)").bind(fund.id,user.id,amount,method,paidAt,user.id,now).run();
    return reply({ok:true,payment:{id:result.meta.last_row_id,fundCode,amount,method,paidAt,status:'recorded'}},201);
  }
  if(request.method==='GET' && url.pathname==='/api/v2/payments/me'){
    const rows=await env.DB_V2.prepare("SELECT p.id,f.code AS fund_code,p.amount,p.method,p.paid_at,p.status,p.created_at,COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.payment_id=p.id),0) AS allocated_amount FROM payments p JOIN funds f ON f.id=p.fund_id WHERE p.payer_user_id=? ORDER BY p.id DESC LIMIT 100").bind(user.id).all();
    const balances=await env.DB_V2.prepare("SELECT f.code AS fund_code,COALESCE((SELECT SUM(l.amount) FROM charge_liabilities l JOIN charges c ON c.id=l.charge_id WHERE l.user_id=? AND c.fund_id=f.id),0) AS billed,COALESCE((SELECT SUM(a.amount) FROM payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE p.payer_user_id=? AND p.fund_id=f.id AND p.status='verified'),0) AS allocated FROM funds f WHERE f.code IN ('monthly','owner') ORDER BY f.code").bind(user.id,user.id).all();
    return reply({ok:true,payments:rows.results||[],balances:balances.results||[]});
  }
  if(request.method==='GET' && url.pathname==='/api/v2/admin/payments'){
    if(!(user.roles||[]).some(x=>['chair','finance_manager'].includes(x))) throw err(403,'FINANCE_ROLE_REQUIRED','دسترسی مدیر مالی یا رئیس لازم است');
    const state=url.searchParams.get('status')||'recorded';
    if(!['recorded','verified','rejected'].includes(state)) throw err(400,'INVALID_PAYMENT_STATUS','وضعیت پرداخت معتبر نیست');
    const rows=await env.DB_V2.prepare("SELECT p.id,p.amount,p.method,p.paid_at,p.status,u.full_name AS payer_name,u.username,f.code AS fund_code FROM payments p JOIN users u ON u.id=p.payer_user_id JOIN funds f ON f.id=p.fund_id WHERE p.status=? ORDER BY p.created_at,p.id LIMIT 200").bind(state).all();
    return reply({ok:true,payments:rows.results||[]});
  }
  const verify=url.pathname.match(/^\/api\/v2\/admin\/payments\/(\d+)\/verify$/);
  if(request.method==='POST'&&verify){
    if(!(user.roles||[]).some(x=>['chair','finance_manager'].includes(x))) throw err(403,'FINANCE_ROLE_REQUIRED','دسترسی مدیر مالی یا رئیس لازم است');
    const id=Number(verify[1]), payment=await env.DB_V2.prepare("SELECT id,fund_id,payer_user_id,amount,status,recorded_by FROM payments WHERE id=?").bind(id).first();
    if(!payment) throw err(404,'PAYMENT_NOT_FOUND','پرداخت پیدا نشد');
    if(payment.status!=='recorded') throw err(409,'PAYMENT_ALREADY_REVIEWED','پرداخت قبلاً بررسی شده است');
    if(payment.recorded_by===user.id) throw err(403,'SELF_APPROVAL_FORBIDDEN','ثبت‌کننده نمی‌تواند پرداخت خودش را تأیید کند');
    const liabilities=await env.DB_V2.prepare("SELECT l.id,l.amount-COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.liability_id=l.id),0) AS outstanding FROM charge_liabilities l JOIN charges c ON c.id=l.charge_id WHERE l.user_id=? AND c.fund_id=? AND l.amount>COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.liability_id=l.id),0) ORDER BY c.period,l.id").bind(payment.payer_user_id,payment.fund_id).all();
    let remaining=payment.amount;const allocations=[];
    for(const l of liabilities.results||[]){if(remaining<=0)break;const amount=Math.min(remaining,l.outstanding);if(amount>0){allocations.push({id:l.id,amount});remaining-=amount;}}
    const now=new Date().toISOString().replace(/\.\d{3}Z$/,'Z'), statements=[];
    for(const x of allocations) statements.push(env.DB_V2.prepare("INSERT INTO payment_allocations(payment_id,liability_id,amount,created_at) VALUES(?,?,?,?)").bind(id,x.id,x.amount,now));
    statements.push(env.DB_V2.prepare("UPDATE payments SET status='verified',verified_by=?,verified_at=? WHERE id=? AND status='recorded'").bind(user.id,now,id));
    statements.push(env.DB_V2.prepare("INSERT INTO ledger_entries(fund_id,subject_type,subject_id,entry_type,amount,ref_type,ref_id,memo,created_by,created_at) VALUES(?,'user',?,'credit',?,'payment',?,?,?,?)").bind(payment.fund_id,payment.payer_user_id,payment.amount,id,'تأیید پرداخت شماره '+id,user.id,now));
    await env.DB_V2.batch(statements);
    return reply({ok:true,paymentId:id,status:'verified',allocatedAmount:payment.amount-remaining,remainingCredit:remaining,allocations:allocations.length});
  }
  if(request.method==='POST'&&/^\/api\/v2\/admin\/payments\/\d+\/reject$/.test(url.pathname)){
    if(!(user.roles||[]).some(x=>['chair','finance_manager'].includes(x))) throw err(403,'FINANCE_ROLE_REQUIRED','دسترسی مدیر مالی یا رئیس لازم است');
    const id=Number(url.pathname.split('/')[5]),body=await readJson(request,2048),reason=typeof body.reason==='string'?body.reason.trim():'';
    if(reason.length<3||reason.length>500) throw err(400,'REJECTION_REASON_REQUIRED','دلیل رد پرداخت لازم است');
    const payment=await env.DB_V2.prepare("SELECT id,status,recorded_by FROM payments WHERE id=?").bind(id).first();
    if(!payment) throw err(404,'PAYMENT_NOT_FOUND','پرداخت پیدا نشد');
    if(payment.status!=='recorded') throw err(409,'PAYMENT_ALREADY_REVIEWED','پرداخت قبلاً بررسی شده است');
    if(payment.recorded_by===user.id) throw err(403,'SELF_APPROVAL_FORBIDDEN','ثبت‌کننده نمی‌تواند پرداخت خودش را بررسی کند');
    const now=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
    await env.DB_V2.prepare("UPDATE payments SET status='rejected',verified_by=?,verified_at=?,override_reason=? WHERE id=? AND status='recorded'").bind(user.id,now,reason,id).run();
    return reply({ok:true,paymentId:id,status:'rejected'});
  }

  if (request.method === 'GET' && url.pathname === '/api/v2/admin/users') {
    if (!(user.roles || []).includes('chair')) {
      throw err(403, 'CHAIR_REQUIRED', 'فقط رئیس فعلی هیئت‌مدیره مجاز است');
    }
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const activeUsers = await env.DB_V2.prepare(
      "SELECT id,full_name,username,phone FROM users WHERE status='active' ORDER BY id"
    ).bind().all();
    const users = [];
    for (const account of activeUsers.results || []) {
      const memberships = await env.DB_V2.prepare(`SELECT u.code AS unit_code,m.relation
        FROM unit_memberships m JOIN units u ON u.id=m.unit_id
        WHERE m.user_id=? AND m.valid_to IS NULL
        ORDER BY m.valid_from DESC`).bind(account.id).all();
      const assigned = await env.DB_V2.prepare(`SELECT r.code FROM user_roles ur
        JOIN roles r ON r.id=ur.role_id
        WHERE ur.user_id=? AND ur.revoked_at IS NULL ORDER BY r.code`).bind(account.id).all();
      for (const membership of memberships.results || []) {
        users.push({
          id: account.id, full_name: account.full_name, username: account.username,
          phone: account.phone, unit_code: membership.unit_code, relation: membership.relation,
          roles: (assigned.results || []).map(role => role.code)
        });
      }
    }
    users.sort((a,b) => a.unit_code.localeCompare(b.unit_code) || a.relation.localeCompare(b.relation));
    return reply({ ok: true, users });
  }

  if (request.method === 'POST' && url.pathname === '/api/v2/admin/users/bulk') {
    const body = await readJson(request, 65536);
    if (!Array.isArray(body.members)) throw err(400, 'INVALID_INPUT', 'فهرست کاربران ارسال نشده است');
    const members = body.members.map(normalizeMember);
    try {
      const result = await provisionBuildingMembersV2(env.DB_V2, { actorUserId: user.id, members });
      return reply({ ok: true, result }, 201);
    } catch (error) { mapError(error); }
  }

  if (request.method === 'POST' && url.pathname === '/api/v2/admin/roles') {
    const body = await readJson(request, 4096);
    try {
      const result = await assignManagementRoleV2(env.DB_V2, {
        actorUserId: user.id, targetUserId: Number(body.userId), roleCode: body.roleCode
      });
      return reply({ ok: true, result }, 201);
    } catch (error) { mapError(error); }
  }

  if (request.method === 'DELETE' && url.pathname === '/api/v2/admin/roles') {
    const body = await readJson(request, 4096);
    try {
      const result = await revokeManagementRoleV2(env.DB_V2, {
        actorUserId: user.id, targetUserId: Number(body.userId), roleCode: body.roleCode
      });
      return reply({ ok: true, result });
    } catch (error) { mapError(error); }
  }

  if (request.method === 'POST' && url.pathname === '/api/v2/admin/chair/transfer') {
    const body = await readJson(request, 4096);
    try {
      const result = await transferChairV2(env.DB_V2, {
        actorUserId: user.id, successorUserId: Number(body.successorUserId)
      });
      return reply({ ok: true, result });
    } catch (error) { mapError(error); }
  }

  if (request.method === 'POST' && url.pathname === '/api/v2/admin/members/replace') {
    const body = await readJson(request, 8192);
    const member = normalizeMember(body);
    try {
      const result = await replaceUnitMemberV2(env.DB_V2, {
        actorUserId: user.id, ...member,
        effectiveAt: body.effectiveAt
      });
      return reply({ ok: true, result }, 201);
    } catch (error) { mapError(error); }
  }


  if (url.pathname === '/api/v2/admin/building' && request.method === 'GET') {
    if (!(user.roles || []).includes('chair')) throw err(403, 'CHAIR_REQUIRED', 'فقط رئیس فعلی هیئت‌مدیره مجاز است');
    const settings = await env.DB_V2.prepare('SELECT building_name,address,building_type,floors,units_per_floor,notes,updated_at FROM building_settings WHERE id=1').bind().first();
    return reply({ ok: true, building: settings });
  }

  if (url.pathname === '/api/v2/admin/building' && request.method === 'PUT') {
    if (!(user.roles || []).includes('chair')) throw err(403, 'CHAIR_REQUIRED', 'فقط رئیس فعلی هیئت‌مدیره مجاز است');
    const body = await readJson(request, 4096);
    const buildingName = typeof body.buildingName === 'string' ? body.buildingName.trim() : '';
    const address = typeof body.address === 'string' ? body.address.trim() : '';
    const buildingType = body.buildingType;
    const notes = typeof body.notes === 'string' ? body.notes.trim() : '';
    if (buildingName.length < 2 || buildingName.length > 120 || address.length > 300 ||
        !['residential','commercial','mixed'].includes(buildingType) || notes.length > 1000) {
      throw err(400, 'INVALID_BUILDING_SETTINGS', 'اطلاعات ساختمان معتبر نیست');
    }
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    await env.DB_V2.prepare(`UPDATE building_settings SET building_name=?,address=?,building_type=?,notes=?,updated_by=?,updated_at=? WHERE id=1`)
      .bind(buildingName,address,buildingType,notes,user.id,now).run();
    const settings = await env.DB_V2.prepare('SELECT building_name,address,building_type,floors,units_per_floor,notes,updated_at FROM building_settings WHERE id=1').bind().first();
    return reply({ ok: true, building: settings });
  }

  if (url.pathname === '/api/v2/admin/units' && request.method === 'GET') {
    if (!(user.roles || []).includes('chair')) throw err(403, 'CHAIR_REQUIRED', 'فقط رئیس فعلی هیئت‌مدیره مجاز است');
    const result = await env.DB_V2.prepare(`SELECT u.id,u.code,u.floor,u.area_sqm,u.status,
      (SELECT COUNT(*) FROM unit_memberships m WHERE m.unit_id=u.id AND m.valid_to IS NULL) AS member_count,
      (SELECT GROUP_CONCAT(x.full_name || CASE x.relation WHEN 'owner' THEN ' (مالک)' ELSE ' (ساکن)' END, '، ')
       FROM (SELECT a.full_name,m.relation FROM unit_memberships m JOIN users a ON a.id=m.user_id
         WHERE m.unit_id=u.id AND m.valid_to IS NULL ORDER BY m.relation) x) AS members
      FROM units u ORDER BY u.floor,u.code`).bind().all();
    return reply({ ok: true, units: result.results || [] });
  }

  const unitMatch = url.pathname.match(/^\/api\/v2\/admin\/units\/([1-8]0[1-4])$/);
  if (unitMatch && request.method === 'PATCH') {
    if (!(user.roles || []).includes('chair')) throw err(403, 'CHAIR_REQUIRED', 'فقط رئیس فعلی هیئت‌مدیره مجاز است');
    const body = await readJson(request, 2048);
    const area = body.areaSqm === null || body.areaSqm === '' ? null : Number(body.areaSqm);
    if ((area !== null && (!Number.isFinite(area) || area <= 0 || area > 10000)) ||
        !['active','inactive'].includes(body.status)) {
      throw err(400, 'INVALID_UNIT_SETTINGS', 'متراژ یا وضعیت واحد معتبر نیست');
    }
    const result = await env.DB_V2.prepare('UPDATE units SET area_sqm=?,status=? WHERE code=?')
      .bind(area,body.status,unitMatch[1]).run();
    if (!result.meta?.changes) throw err(404, 'UNIT_NOT_FOUND', 'واحد پیدا نشد');
    const unit = await env.DB_V2.prepare('SELECT id,code,floor,area_sqm,status FROM units WHERE code=?')
      .bind(unitMatch[1]).first();
    return reply({ ok: true, unit });
  }


  if (url.pathname === '/api/v2/admin/finance-settings' && request.method === 'GET') {
    if (!(user.roles || []).includes('chair')) throw err(403, 'CHAIR_REQUIRED', 'فقط رئیس فعلی هیئت‌مدیره مجاز است');
    const funds = await env.DB_V2.prepare(`SELECT f.id,f.code,f.title,f.liable_relation,f.default_split_method,f.is_active,
      r.id AS rate_id,r.amount_per_unit,r.valid_from,r.valid_to
      FROM funds f LEFT JOIN fund_rates r ON r.fund_id=f.id AND r.valid_to IS NULL
      ORDER BY CASE f.code WHEN 'monthly' THEN 1 ELSE 2 END`).bind().all();
    return reply({ ok: true, funds: funds.results || [] });
  }

  if (url.pathname === '/api/v2/admin/finance-settings' && request.method === 'PUT') {
    if (!(user.roles || []).includes('chair')) throw err(403, 'CHAIR_REQUIRED', 'فقط رئیس فعلی هیئت‌مدیره مجاز است');
    const body = await readJson(request, 4096);
    const code = body.fundCode;
    const amount = Number(body.amountPerUnit);
    const validFrom = typeof body.validFrom === 'string' ? body.validFrom : '';
    if (!['monthly','owner'].includes(code) || !Number.isSafeInteger(amount) || amount <= 0 ||
        !/^\d{4}-\d{2}-\d{2}$/.test(validFrom) ||
        !Number.isFinite(Date.parse(validFrom + 'T00:00:00Z')) ||
        new Date(validFrom + 'T00:00:00Z').toISOString().slice(0,10) !== validFrom) {
      throw err(400, 'INVALID_FUND_RATE', 'نوع صندوق، مبلغ یا تاریخ شروع معتبر نیست');
    }
    const fund = await env.DB_V2.prepare('SELECT id FROM funds WHERE code=? AND is_active=1').bind(code).first();
    if (!fund) throw err(404, 'FUND_NOT_FOUND', 'صندوق موردنظر پیدا نشد');
    const current = await env.DB_V2.prepare('SELECT id,valid_from FROM fund_rates WHERE fund_id=? AND valid_to IS NULL').bind(fund.id).first();
    if (current && validFrom <= current.valid_from) {
      throw err(409, 'RATE_DATE_NOT_AFTER_CURRENT', 'تاریخ شروع نرخ جدید باید بعد از تاریخ شروع نرخ فعلی باشد');
    }
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const statements = [];
    if (current) statements.push(env.DB_V2.prepare('UPDATE fund_rates SET valid_to=? WHERE id=?').bind(validFrom,current.id));
    statements.push(env.DB_V2.prepare(`INSERT INTO fund_rates(fund_id,amount_per_unit,valid_from,created_by,created_at)
      VALUES(?,?,?,?,?)`).bind(fund.id,amount,validFrom,user.id,now));
    await env.DB_V2.batch(statements);
    const rates = await env.DB_V2.prepare(`SELECT f.code,f.title,r.amount_per_unit,r.valid_from,r.valid_to
      FROM funds f JOIN fund_rates r ON r.fund_id=f.id WHERE f.id=? ORDER BY r.valid_from DESC`).bind(fund.id).all();
    return reply({ ok: true, fundCode: code, rates: rates.results || [] }, 201);
  }


  if (url.pathname === '/api/v2/admin/charges/preview' && request.method === 'GET') {
    if (!(user.roles || []).includes('chair')) throw err(403, 'CHAIR_REQUIRED', 'فقط رئیس فعلی هیئت‌مدیره مجاز است');
    const fundCode=url.searchParams.get('fundCode')||'', period=url.searchParams.get('period')||'';
    if (!['monthly','owner'].includes(fundCode) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw err(400,'INVALID_CHARGE_PERIOD','نوع شارژ یا ماه معتبر نیست');
    const [year,month]=period.split('-').map(Number), start=period+'-01';
    const end=period+'-'+String(new Date(Date.UTC(year,month,0)).getUTCDate()).padStart(2,'0');
    const startAt=start+'T00:00:00Z', endExclusiveAt=new Date(Date.UTC(year,month,1)).toISOString().slice(0,19)+'Z';
    const fund=await env.DB_V2.prepare('SELECT id,title,liable_relation FROM funds WHERE code=? AND is_active=1').bind(fundCode).first();
    if(!fund) throw err(404,'FUND_NOT_FOUND','صندوق پیدا نشد');
    const rate=await env.DB_V2.prepare('SELECT id,amount_per_unit,valid_from FROM fund_rates WHERE fund_id=? AND valid_from<=? AND (valid_to IS NULL OR valid_to>?) ORDER BY valid_from DESC LIMIT 1').bind(fund.id,start,start).first();
    if(!rate) throw err(409,'FUND_RATE_NOT_FOUND','برای ماه انتخاب‌شده نرخ معتبری ثبت نشده است');
    const eligible=await env.DB_V2.prepare('SELECT u.id AS unit_id,u.code,m.user_id FROM units u JOIN unit_memberships m ON m.unit_id=u.id AND m.relation=? AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>=?) WHERE u.status=\'active\' ORDER BY u.code').bind(fund.liable_relation,startAt,endExclusiveAt).all();
    const existing=await env.DB_V2.prepare('SELECT unit_id FROM charges WHERE fund_id=? AND period=?').bind(fund.id,period).all();
    const existingIds=new Set((existing.results||[]).map(x=>x.unit_id)), rows=eligible.results||[];
    const active=await env.DB_V2.prepare('SELECT id,code FROM units WHERE status=\'active\' ORDER BY code').bind().all();
    const eligibleIds=new Set(rows.map(x=>x.unit_id));
    return reply({ok:true,fundCode,period,periodStart:start,periodEnd:end,liableRelation:fund.liable_relation,
      rate:{id:rate.id,amountPerUnit:rate.amount_per_unit,validFrom:rate.valid_from},
      activeUnitCount:(active.results||[]).length,eligibleUnitCount:rows.length,
      missingMembershipUnits:(active.results||[]).filter(x=>!eligibleIds.has(x.id)).map(x=>x.code),
      alreadyIssuedCount:rows.filter(x=>existingIds.has(x.unit_id)).length,
      toIssueCount:rows.filter(x=>!existingIds.has(x.unit_id)).length,
      totalAmount:rows.filter(x=>!existingIds.has(x.unit_id)).length*rate.amount_per_unit});
  }
  if (url.pathname === '/api/v2/admin/charges/issue' && request.method === 'POST') {
    if (!(user.roles || []).includes('chair')) throw err(403, 'CHAIR_REQUIRED', 'فقط رئیس فعلی هیئت‌مدیره مجاز است');
    const body=await readJson(request,4096), fundCode=body.fundCode, period=typeof body.period==='string'?body.period:'';
    if(!['monthly','owner'].includes(fundCode)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw err(400,'INVALID_CHARGE_PERIOD','نوع شارژ یا ماه معتبر نیست');
    const [year,month]=period.split('-').map(Number), start=period+'-01';
    const end=period+'-'+String(new Date(Date.UTC(year,month,0)).getUTCDate()).padStart(2,'0');
    const startAt=start+'T00:00:00Z', endExclusiveAt=new Date(Date.UTC(year,month,1)).toISOString().slice(0,19)+'Z';
    const fund=await env.DB_V2.prepare('SELECT id,liable_relation FROM funds WHERE code=? AND is_active=1').bind(fundCode).first();
    if(!fund) throw err(404,'FUND_NOT_FOUND','صندوق پیدا نشد');
    const rate=await env.DB_V2.prepare('SELECT id,amount_per_unit FROM fund_rates WHERE fund_id=? AND valid_from<=? AND (valid_to IS NULL OR valid_to>?) ORDER BY valid_from DESC LIMIT 1').bind(fund.id,start,start).first();
    if(!rate) throw err(409,'FUND_RATE_NOT_FOUND','برای ماه انتخاب‌شده نرخ معتبری ثبت نشده است');
    const eligible=await env.DB_V2.prepare('SELECT u.id AS unit_id,u.code,m.user_id FROM units u JOIN unit_memberships m ON m.unit_id=u.id AND m.relation=? AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>=?) WHERE u.status=\'active\' ORDER BY u.code').bind(fund.liable_relation,startAt,endExclusiveAt).all();
    const existing=await env.DB_V2.prepare('SELECT unit_id FROM charges WHERE fund_id=? AND period=?').bind(fund.id,period).all();
    const ids=new Set((existing.results||[]).map(x=>x.unit_id)), toIssue=(eligible.results||[]).filter(x=>!ids.has(x.unit_id));
    if(!toIssue.length) return reply({ok:true,created:0,skippedAlreadyIssued:ids.size,period,fundCode,totalAmount:0});
    const now=new Date().toISOString().replace(/\.\d{3}Z$/,'Z'), statements=[];
    for(const item of toIssue){
      statements.push(env.DB_V2.prepare('INSERT INTO charges(fund_id,unit_id,period,rate_id,base_amount,issued_by,issued_at) VALUES(?,?,?,?,?,?,?)').bind(fund.id,item.unit_id,period,rate.id,rate.amount_per_unit,user.id,now));
      statements.push(env.DB_V2.prepare('INSERT INTO charge_liabilities(charge_id,user_id,amount,period_start,period_end,created_at) SELECT c.id,?,?,?,?,? FROM charges c WHERE c.fund_id=? AND c.unit_id=? AND c.period=? AND NOT EXISTS(SELECT 1 FROM charge_liabilities l WHERE l.charge_id=c.id)').bind(item.user_id,rate.amount_per_unit,start,end,now,fund.id,item.unit_id,period));
      statements.push(env.DB_V2.prepare('INSERT INTO ledger_entries(fund_id,subject_type,subject_id,entry_type,amount,ref_type,ref_id,memo,created_by,created_at) SELECT c.fund_id,\'user\',l.user_id,\'debit\',l.amount,\'charge_liability\',l.id,?,?,? FROM charge_liabilities l JOIN charges c ON c.id=l.charge_id WHERE c.fund_id=? AND c.unit_id=? AND c.period=? AND NOT EXISTS(SELECT 1 FROM ledger_entries e WHERE e.ref_type=\'charge_liability\' AND e.ref_id=l.id)').bind((fundCode==='monthly'?'شارژ ماهانه ':'شارژ مالکانه ')+period+' واحد '+item.code,user.id,now,fund.id,item.unit_id,period));
    }
    await env.DB_V2.batch(statements);
    return reply({ok:true,created:toIssue.length,skippedAlreadyIssued:ids.size,period,fundCode,totalAmount:toIssue.length*rate.amount_per_unit},201);
  }

  throw err(404, 'NOT_FOUND', 'مسیر پیدا نشد');
}
