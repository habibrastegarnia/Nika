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
  if (!url.pathname.startsWith('/api/v2/admin/') && !url.pathname.startsWith('/api/v2/resolutions/') && !['/api/v2/payments','/api/v2/payments/me','/api/v2/requests','/api/v2/messages','/api/v2/notices','/api/v2/rules','/api/v2/resolutions','/api/v2/message-recipients'].includes(url.pathname)) return null;
  if (!env.DB_V2) throw err(503, 'V2_DATABASE_NOT_CONFIGURED', 'پایگاه داده مستقل نسخه آزمایشی هنوز متصل نشده است');
  if (!['GET', 'HEAD'].includes(request.method)) {
    if (request.headers.get('Origin') !== url.origin || request.headers.get('X-Nika-Client') !== '1') {
      throw err(403, 'BAD_ORIGIN', 'درخواست نامعتبر است');
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/v2/admin/bootstrap/status') {
    const activeChair = await env.DB_V2.prepare(
      'SELECT 1 AS initialized FROM chair_tenures WHERE ended_at IS NULL LIMIT 1'
    ).first();
    return reply({ ok: true, initialized: !!activeChair });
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


  if (request.method === 'POST' && url.pathname === '/api/v2/admin/fund-opening-balances') {
    if (!(user.roles || []).includes('chair')) throw err(403, 'CHAIR_REQUIRED', 'ثبت موجودی افتتاحیه فقط با رئیس هیئت‌مدیره است');
    const body = await readJson(request, 2048);
    const fundCode = body.fundCode, amount = Number(body.amount);
    const effectiveFrom = typeof body.effectiveFrom === 'string' ? body.effectiveFrom : '';
    if (!['monthly','owner'].includes(fundCode) || body.amount === '' || body.amount === null ||
        body.amount === undefined || !Number.isSafeInteger(amount) || amount < 0 ||
        amount > 100000000000 || !/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom) ||
        !Number.isFinite(Date.parse(effectiveFrom + 'T00:00:00Z')) ||
        new Date(effectiveFrom + 'T00:00:00Z').toISOString().slice(0,10) !== effectiveFrom) {
      throw err(400, 'INVALID_FUND_OPENING', 'صندوق، مبلغ یا تاریخ موجودی افتتاحیه معتبر نیست');
    }
    const fund = await env.DB_V2.prepare('SELECT id FROM funds WHERE code=? AND is_active=1').bind(fundCode).first();
    if (!fund) throw err(404, 'FUND_NOT_FOUND', 'صندوق پیدا نشد');
    const existing = await env.DB_V2.prepare('SELECT id FROM fund_cash_openings WHERE fund_id=?').bind(fund.id).first();
    if (existing) throw err(409, 'FUND_OPENING_ALREADY_SET', 'موجودی افتتاحیه این صندوق قبلاً ثبت شده است');
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const inserted = await env.DB_V2.prepare(
      'INSERT INTO fund_cash_openings(fund_id,amount,effective_from,created_by,created_at) VALUES(?,?,?,?,?)'
    ).bind(fund.id, amount, effectiveFrom, user.id, now).run();
    return reply({ok:true,opening:{id:inserted.meta.last_row_id,fundCode,amount,effectiveFrom}},201);
  }

  if (request.method==='POST' && url.pathname==='/api/v2/payments') {
    const body=await readJson(request,4096), fundCode=body.fundCode, amount=Number(body.amount), method=body.method;
    const paidAt=typeof body.paidAt==='string'&&body.paidAt?body.paidAt:new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
    if(!['monthly','owner'].includes(fundCode)||!Number.isSafeInteger(amount)||amount<=0||amount>100000000000||!['cash','card','transfer','other'].includes(method)||!Number.isFinite(Date.parse(paidAt))) throw err(400,'INVALID_PAYMENT','مبلغ یا مشخصات پرداخت معتبر نیست');
    const fund=await env.DB_V2.prepare("SELECT id,liable_relation FROM funds WHERE code=? AND is_active=1").bind(fundCode).first();
    if(!fund) throw err(404,'FUND_NOT_FOUND','صندوق پیدا نشد');
    const member=await env.DB_V2.prepare(`
      SELECT m.unit_id FROM unit_memberships m JOIN units u ON u.id=m.unit_id
      WHERE m.user_id=? AND m.relation=? AND u.code=?
        AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>=?)
      ORDER BY m.valid_from DESC LIMIT 1
    `).bind(user.id,fund.liable_relation,user.username,paidAt,paidAt).first();
    if(!member) throw err(403,'PAYMENT_RELATION_REQUIRED','برای این واحد عضویت معتبر متناسب با نوع پرداخت پیدا نشد');
    const now=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
    const result=await env.DB_V2.prepare("INSERT INTO payments(fund_id,payer_user_id,unit_id,amount,method,paid_at,status,recorded_by,created_at) VALUES(?,?,?,?,?,?,'recorded',?,?)").bind(fund.id,user.id,member.unit_id,amount,method,paidAt,user.id,now).run();
    return reply({ok:true,payment:{id:result.meta.last_row_id,fundCode,amount,method,paidAt,status:'recorded'}},201);
  }
  if(request.method==='GET' && url.pathname==='/api/v2/payments/me'){
    const rows=await env.DB_V2.prepare("SELECT p.id,f.code AS fund_code,p.amount,p.method,p.paid_at,p.status,p.created_at,(COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.payment_id=p.id),0)+COALESCE((SELECT SUM(x.amount) FROM expense_payment_allocations x WHERE x.payment_id=p.id),0)) AS allocated_amount FROM payments p JOIN funds f ON f.id=p.fund_id WHERE p.payer_user_id=? AND p.unit_id=(SELECT id FROM units WHERE code=?) ORDER BY p.id DESC LIMIT 100").bind(user.id,user.username).all();
    const balances=await env.DB_V2.prepare("SELECT f.code AS fund_code,(COALESCE((SELECT SUM(l.amount) FROM charge_liabilities l JOIN charges c ON c.id=l.charge_id WHERE l.user_id=? AND c.fund_id=f.id AND c.unit_id=(SELECT id FROM units WHERE code=?)),0)+COALESCE((SELECT SUM(x.amount) FROM expense_liabilities x JOIN expense_shares s ON s.id=x.expense_share_id WHERE x.user_id=? AND x.fund_id=f.id AND s.unit_id=(SELECT id FROM units WHERE code=?)),0)) AS billed,(COALESCE((SELECT SUM(a.amount) FROM payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE p.payer_user_id=? AND p.unit_id=(SELECT id FROM units WHERE code=?) AND p.fund_id=f.id AND p.status='verified'),0)+COALESCE((SELECT SUM(x.amount) FROM expense_payment_allocations x JOIN payments p ON p.id=x.payment_id WHERE p.payer_user_id=? AND p.unit_id=(SELECT id FROM units WHERE code=?) AND p.fund_id=f.id AND p.status='verified'),0)) AS allocated,COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.payer_user_id=? AND p.unit_id=(SELECT id FROM units WHERE code=?) AND p.fund_id=f.id AND p.status='verified'),0) AS paid FROM funds f WHERE f.code IN ('monthly','owner') ORDER BY f.code").bind(user.id,user.username,user.id,user.username,user.id,user.username,user.id,user.username,user.id,user.username).all();
    const allocations=await env.DB_V2.prepare(`
      SELECT p.id AS payment_id,'charge' AS source_type,c.period AS description,a.amount
      FROM payment_allocations a JOIN payments p ON p.id=a.payment_id
      JOIN charge_liabilities l ON l.id=a.liability_id JOIN charges c ON c.id=l.charge_id
      WHERE p.payer_user_id=? AND p.unit_id=(SELECT id FROM units WHERE code=?)
      UNION ALL
      SELECT p.id,'expense',e.title,x.amount
      FROM expense_payment_allocations x JOIN payments p ON p.id=x.payment_id
      JOIN expense_liabilities l ON l.id=x.expense_liability_id JOIN expenses e ON e.id=l.expense_id
      WHERE p.payer_user_id=? AND p.unit_id=(SELECT id FROM units WHERE code=?)
      ORDER BY payment_id DESC
    `).bind(user.id,user.username,user.id,user.username).all();
    const liabilities=await env.DB_V2.prepare(`
      SELECT 'charge' AS source_type,f.code AS fund_code,c.period AS description,l.amount AS billed_amount,
        COALESCE((SELECT SUM(a.amount) FROM payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.liability_id=l.id AND p.status='verified'),0) AS allocated_amount
      FROM charge_liabilities l JOIN charges c ON c.id=l.charge_id JOIN funds f ON f.id=c.fund_id
      WHERE l.user_id=? AND c.unit_id=(SELECT id FROM units WHERE code=?)
      UNION ALL
      SELECT 'expense',f.code,e.title,l.amount,
        COALESCE((SELECT SUM(a.amount) FROM expense_payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.expense_liability_id=l.id AND p.status='verified'),0)
      FROM expense_liabilities l JOIN expenses e ON e.id=l.expense_id JOIN funds f ON f.id=l.fund_id JOIN expense_shares s ON s.id=l.expense_share_id
      WHERE l.user_id=? AND s.unit_id=(SELECT id FROM units WHERE code=?)
      ORDER BY description DESC
    `).bind(user.id,user.username,user.id,user.username).all();
    return reply({ok:true,payments:rows.results||[],balances:balances.results||[],allocations:allocations.results||[],liabilities:liabilities.results||[]});
  }
  if(request.method==='GET' && url.pathname==='/api/v2/admin/payments'){
    if(!(user.roles||[]).some(x=>['chair','finance_manager'].includes(x))) throw err(403,'FINANCE_ROLE_REQUIRED','دسترسی مدیر مالی یا رئیس لازم است');
    const state=url.searchParams.get('status')||'recorded';
    if(!['recorded','verified','rejected'].includes(state)) throw err(400,'INVALID_PAYMENT_STATUS','وضعیت پرداخت معتبر نیست');
    const rows=await env.DB_V2.prepare("SELECT p.id,p.amount,p.method,p.paid_at,p.status,u.full_name AS payer_name,u.username,unit.code AS unit_code,f.code AS fund_code FROM payments p JOIN users u ON u.id=p.payer_user_id JOIN units unit ON unit.id=p.unit_id JOIN funds f ON f.id=p.fund_id WHERE p.status=? ORDER BY p.created_at,p.id LIMIT 200").bind(state).all();
    return reply({ok:true,payments:rows.results||[]});
  }
  const verify=url.pathname.match(/^\/api\/v2\/admin\/payments\/(\d+)\/verify$/);
  if(request.method==='POST'&&verify){
    if(!(user.roles||[]).some(x=>['chair','finance_manager'].includes(x))) throw err(403,'FINANCE_ROLE_REQUIRED','دسترسی مدیر مالی یا رئیس لازم است');
    const id=Number(verify[1]), payment=await env.DB_V2.prepare("SELECT id,fund_id,payer_user_id,unit_id,amount,status,recorded_by FROM payments WHERE id=?").bind(id).first();
    if(!payment) throw err(404,'PAYMENT_NOT_FOUND','پرداخت پیدا نشد');
    if(payment.status!=='recorded') throw err(409,'PAYMENT_ALREADY_REVIEWED','پرداخت قبلاً بررسی شده است');
    if(payment.recorded_by===user.id) throw err(403,'SELF_APPROVAL_FORBIDDEN','ثبت‌کننده نمی‌تواند پرداخت خودش را تأیید کند');
    const liabilities=await env.DB_V2.prepare("SELECT l.id,l.amount-COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.liability_id=l.id),0) AS outstanding FROM charge_liabilities l JOIN charges c ON c.id=l.charge_id WHERE l.user_id=? AND c.fund_id=? AND c.unit_id=? AND l.amount>COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.liability_id=l.id),0) ORDER BY c.period,l.id").bind(payment.payer_user_id,payment.fund_id,payment.unit_id).all();
    let remaining=payment.amount;const allocations=[];
    for(const l of liabilities.results||[]){if(remaining<=0)break;const amount=Math.min(remaining,l.outstanding);if(amount>0){allocations.push({id:l.id,amount});remaining-=amount;}}
    const expenseLiabilities=await env.DB_V2.prepare("SELECT l.id,l.amount-COALESCE((SELECT SUM(a.amount) FROM expense_payment_allocations a WHERE a.expense_liability_id=l.id),0) AS outstanding FROM expense_liabilities l JOIN expense_shares s ON s.id=l.expense_share_id WHERE l.user_id=? AND l.fund_id=? AND s.unit_id=? AND l.amount>COALESCE((SELECT SUM(a.amount) FROM expense_payment_allocations a WHERE a.expense_liability_id=l.id),0) ORDER BY l.id").bind(payment.payer_user_id,payment.fund_id,payment.unit_id).all();
    const expenseAllocations=[];
    for(const l of expenseLiabilities.results||[]){if(remaining<=0)break;const amount=Math.min(remaining,l.outstanding);if(amount>0){expenseAllocations.push({id:l.id,amount});remaining-=amount;}}
    const now=new Date().toISOString().replace(/\.\d{3}Z$/,'Z'), statements=[];
    for(const x of allocations) statements.push(env.DB_V2.prepare("INSERT INTO payment_allocations(payment_id,liability_id,amount,created_at) VALUES(?,?,?,?)").bind(id,x.id,x.amount,now));
    for(const x of expenseAllocations)statements.push(env.DB_V2.prepare("INSERT INTO expense_payment_allocations(payment_id,expense_liability_id,amount,created_at) VALUES(?,?,?,?)").bind(id,x.id,x.amount,now));
    statements.push(env.DB_V2.prepare("UPDATE payments SET status='verified',verified_by=?,verified_at=? WHERE id=? AND status='recorded'").bind(user.id,now,id));
    statements.push(env.DB_V2.prepare("INSERT INTO ledger_entries(fund_id,subject_type,subject_id,entry_type,amount,ref_type,ref_id,memo,created_by,created_at) VALUES(?,'user',?,'credit',?,'payment',?,?,?,?)").bind(payment.fund_id,payment.payer_user_id,payment.amount,id,'تأیید پرداخت شماره '+id,user.id,now));
    await env.DB_V2.batch(statements);
    return reply({ok:true,paymentId:id,status:'verified',allocatedAmount:payment.amount-remaining,remainingCredit:remaining,allocations:allocations.length+expenseAllocations.length});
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
        WHERE m.user_id=? AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?)
        ORDER BY m.valid_from DESC`).bind(account.id, now, now).all();
      const assigned = await env.DB_V2.prepare(`SELECT r.code FROM user_roles ur
        JOIN roles r ON r.id=ur.role_id
        WHERE ur.user_id=? AND ur.granted_at<=? AND (ur.revoked_at IS NULL OR ur.revoked_at>?)
        ORDER BY r.code`).bind(account.id, now, now).all();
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
    const now = new Date().toISOString().replace(/\\.\\d{3}Z$/, 'Z');
    const result = await env.DB_V2.prepare(`SELECT u.id,u.code,u.floor,u.area_sqm,u.status,
      (SELECT COUNT(*) FROM unit_memberships m WHERE m.unit_id=u.id AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?)) AS member_count,
      (SELECT GROUP_CONCAT(x.full_name || CASE x.relation WHEN 'owner' THEN ' (مالک)' ELSE ' (ساکن)' END, '، ')
       FROM (SELECT a.full_name,m.relation FROM unit_memberships m JOIN users a ON a.id=m.user_id
         WHERE m.unit_id=u.id AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?) ORDER BY m.relation) x) AS members
      FROM units u ORDER BY u.floor,u.code`).bind(now,now,now,now).all();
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


  if(url.pathname==='/api/v2/admin/expenses' && request.method==='GET'){
    if(!(user.roles||[]).some(x=>['chair','finance_manager'].includes(x)))throw err(403,'FINANCE_ROLE_REQUIRED','دسترسی مالی لازم است');
    const rows=await env.DB_V2.prepare(`SELECT e.id,e.title,e.total_amount,e.split_method,e.status,e.created_at,f.code AS fund_code,u.full_name AS creator_name,
      COALESCE((SELECT SUM(d.amount) FROM expense_disbursements d WHERE d.expense_id=e.id AND d.status='verified'),0) AS disbursed_amount
      FROM expenses e JOIN funds f ON f.id=e.fund_id JOIN users u ON u.id=e.created_by ORDER BY e.id DESC LIMIT 100`).bind().all();
    return reply({ok:true,expenses:rows.results||[]});
  }
  if(url.pathname==='/api/v2/admin/expenses' && request.method==='POST'){
    if(!(user.roles||[]).some(x=>['chair','finance_manager'].includes(x)))throw err(403,'FINANCE_ROLE_REQUIRED','دسترسی مالی لازم است');
    const body=await readJson(request,8192),fundCode=body.fundCode,title=typeof body.title==='string'?body.title.trim():'',amount=Number(body.amount),split=body.splitMethod;
    if(!['monthly','owner'].includes(fundCode)||title.length<3||title.length>160||!Number.isSafeInteger(amount)||amount<=0||amount>100000000000||!['equal','area','headcount','custom'].includes(split))throw err(400,'INVALID_EXPENSE','مشخصات هزینه معتبر نیست');
    const fund=await env.DB_V2.prepare("SELECT id,liable_relation FROM funds WHERE code=? AND is_active=1").bind(fundCode).first();
    if(!fund)throw err(404,'FUND_NOT_FOUND','صندوق پیدا نشد');
    const now=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
    const units=await env.DB_V2.prepare("SELECT u.id,u.code,u.area_sqm,m.user_id FROM units u JOIN unit_memberships m ON m.unit_id=u.id AND m.relation=? AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>=?) WHERE u.status='active' ORDER BY u.code").bind(fund.liable_relation,now,now).all();
    const eligible=units.results||[];
    if(!eligible.length)throw err(409,'NO_ELIGIBLE_UNITS','واحد واجد شرایط برای تقسیم هزینه وجود ندارد');
    let weights=eligible.map(x=>1);
    if(split==='area'){
      if(eligible.some(x=>!Number.isFinite(x.area_sqm)||x.area_sqm<=0))throw err(409,'UNIT_AREA_REQUIRED','برای تقسیم بر اساس متراژ، متراژ همه واحدهای مشمول باید ثبت شود');
      weights=eligible.map(x=>x.area_sqm);
    }else if(split==='headcount'){
      weights=eligible.map(()=>1);
    }else if(split==='custom'){
      if(!Array.isArray(body.shares)||body.shares.length!==eligible.length)throw err(400,'CUSTOM_SHARES_REQUIRED','سهم سفارشی باید برای تمام واحدهای مشمول تعیین شود');
      const map=new Map(body.shares.map(x=>[String(x.unitCode),Number(x.amount)]));
      if(map.size!==eligible.length||eligible.some(x=>!Number.isSafeInteger(map.get(x.code))||map.get(x.code)<0)||eligible.some(x=>!map.has(x.code))||eligible.reduce((s,x)=>s+map.get(x.code),0)!==amount)throw err(400,'INVALID_CUSTOM_SHARES','جمع سهم‌های سفارشی باید دقیقاً برابر مبلغ هزینه باشد');
    }
    let shares;
    if(split==='custom')shares=eligible.map(x=>({unitId:x.id,userId:x.user_id,amount:Number(body.shares.find(s=>String(s.unitCode)===x.code).amount)}));
    else{
      const total=weights.reduce((s,x)=>s+x,0);let used=0;
      shares=eligible.map((x,i)=>{const part=i===eligible.length-1?amount-used:Math.floor(amount*weights[i]/total);used+=part;return {unitId:x.id,userId:x.user_id,amount:part};});
    }
    const inserted=await env.DB_V2.prepare("INSERT INTO expenses(fund_id,title,total_amount,split_method,status,created_by,created_at) VALUES(?,?,?,?,'pending_approval',?,?)").bind(fund.id,title,amount,split,user.id,now).run();
    const id=inserted.meta.last_row_id,statements=shares.map(x=>env.DB_V2.prepare("INSERT INTO expense_shares(expense_id,unit_id,user_id,amount,created_at) VALUES(?,?,?,?,?)").bind(id,x.unitId,x.userId,x.amount,now));
    if(statements.length)await env.DB_V2.batch(statements);
    return reply({ok:true,expense:{id,title,fundCode,amount,splitMethod:split,status:'pending_approval',shares:shares.length}},201);
  }
  const expenseApprove=url.pathname.match(/^\/api\/v2\/admin\/expenses\/(\d+)\/approve$/);
  if(request.method==='POST'&&expenseApprove){
    if(!(user.roles||[]).includes('chair'))throw err(403,'CHAIR_REQUIRED','تأیید نهایی هزینه فقط با رئیس هیئت‌مدیره است');
    const id=Number(expenseApprove[1]),body=await readJson(request,2048);
    const expense=await env.DB_V2.prepare("SELECT e.*,f.code AS fund_code FROM expenses e JOIN funds f ON f.id=e.fund_id WHERE e.id=?").bind(id).first();
    if(!expense)throw err(404,'EXPENSE_NOT_FOUND','هزینه پیدا نشد');
    if(expense.status!=='pending_approval')throw err(409,'EXPENSE_ALREADY_REVIEWED','این هزینه قبلاً بررسی شده است');
    if(expense.created_by===user.id)throw err(403,'SELF_APPROVAL_FORBIDDEN','ثبت‌کننده نمی‌تواند هزینه را تأیید کند');
    const shares=await env.DB_V2.prepare("SELECT id,user_id,amount FROM expense_shares WHERE expense_id=? ORDER BY id").bind(id).all();
    if(!shares.results?.length||shares.results.reduce((s,x)=>s+x.amount,0)!==expense.total_amount)throw err(409,'EXPENSE_SHARES_INCOMPLETE','تقسیم سهم هزینه کامل نیست');
    const now=new Date().toISOString().replace(/\.\d{3}Z$/,'Z'),statements=[];
    for(const share of shares.results){
      if(share.amount<=0)continue;
      statements.push(env.DB_V2.prepare("INSERT INTO expense_liabilities(expense_share_id,expense_id,fund_id,user_id,amount,created_at) VALUES(?,?,?,?,?,?)").bind(share.id,id,expense.fund_id,share.user_id,share.amount,now));
      statements.push(env.DB_V2.prepare("INSERT INTO ledger_entries(fund_id,subject_type,subject_id,entry_type,amount,ref_type,ref_id,memo,created_by,created_at) VALUES(?,'user',?,'debit',?,'expense_share',?,?,?,?)").bind(expense.fund_id,share.user_id,share.amount,share.id,'سهم هزینه: '+expense.title,user.id,now));
    }
    statements.push(env.DB_V2.prepare("UPDATE expenses SET status='approved',approved_by=?,approved_at=? WHERE id=? AND status='pending_approval'").bind(user.id,now,id));
    await env.DB_V2.batch(statements);
    return reply({ok:true,expenseId:id,status:'approved',totalAmount:expense.total_amount,shares:shares.results.length});
  }
  const expenseReject=url.pathname.match(/^\/api\/v2\/admin\/expenses\/(\d+)\/reject$/);
  if(request.method==='POST'&&expenseReject){
    if(!(user.roles||[]).includes('chair'))throw err(403,'CHAIR_REQUIRED','رد نهایی هزینه فقط با رئیس هیئت‌مدیره است');
    const id=Number(expenseReject[1]),body=await readJson(request,2048),reason=typeof body.reason==='string'?body.reason.trim():'';
    if(reason.length<3||reason.length>500)throw err(400,'REJECTION_REASON_REQUIRED','دلیل رد هزینه را وارد کنید');
    const result=await env.DB_V2.prepare("UPDATE expenses SET status='rejected',override_reason=? WHERE id=? AND status='pending_approval'").bind(reason,id).run();
    if(!result.meta.changes)throw err(404,'EXPENSE_NOT_PENDING','هزینه در انتظار بررسی پیدا نشد');
    return reply({ok:true,expenseId:id,status:'rejected'});
  }



  if(request.method==='POST' && /^\/api\/v2\/admin\/expenses\/\d+\/disbursements$/.test(url.pathname)){
    if(!(user.roles||[]).some(x=>['chair','finance_manager'].includes(x)))throw err(403,'FINANCE_ROLE_REQUIRED','دسترسی مالی لازم است');
    const id=Number(url.pathname.split('/')[5]),body=await readJson(request,4096);
    const amount=Number(body.amount),method=body.method,paidAt=typeof body.paidAt==='string'&&body.paidAt?body.paidAt:new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
    if(!Number.isSafeInteger(amount)||amount<=0||amount>100000000000||!['cash','card','transfer','other'].includes(method)||!Number.isFinite(Date.parse(paidAt)))throw err(400,'INVALID_DISBURSEMENT','مبلغ یا مشخصات پرداخت هزینه معتبر نیست');
    const expense=await env.DB_V2.prepare("SELECT id,total_amount,status FROM expenses WHERE id=?").bind(id).first();
    if(!expense)throw err(404,'EXPENSE_NOT_FOUND','هزینه پیدا نشد');
    if(expense.status!=='approved')throw err(409,'EXPENSE_NOT_APPROVED','ابتدا باید هزینه تأیید شود');
    const totals=await env.DB_V2.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM expense_disbursements WHERE expense_id=? AND status<>'rejected'").bind(id).first();
    if(amount>expense.total_amount-Number(totals.total||0))throw err(409,'DISBURSEMENT_EXCEEDS_REMAINING','مبلغ پرداخت از مانده پرداخت‌نشده هزینه بیشتر است');
    const now=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
    const inserted=await env.DB_V2.prepare("INSERT INTO expense_disbursements(expense_id,amount,method,paid_at,status,recorded_by,created_at) VALUES(?,?,?,?,'recorded',?,?)").bind(id,amount,method,paidAt,user.id,now).run();
    return reply({ok:true,disbursement:{id:inserted.meta.last_row_id,expenseId:id,amount,method,paidAt,status:'recorded'}},201);
  }
  if(request.method==='GET' && url.pathname==='/api/v2/admin/disbursements'){
    if(!(user.roles||[]).some(x=>['chair','finance_manager'].includes(x)))throw err(403,'FINANCE_ROLE_REQUIRED','دسترسی مالی لازم است');
    const status=url.searchParams.get('status')||'recorded';
    if(!['recorded','verified','rejected'].includes(status))throw err(400,'INVALID_DISBURSEMENT_STATUS','وضعیت پرداخت هزینه معتبر نیست');
    const rows=await env.DB_V2.prepare("SELECT d.id,d.expense_id,d.amount,d.method,d.paid_at,d.status,e.title,e.fund_id,f.code AS fund_code,creator.full_name AS recorder_name FROM expense_disbursements d JOIN expenses e ON e.id=d.expense_id JOIN funds f ON f.id=e.fund_id JOIN users creator ON creator.id=d.recorded_by WHERE d.status=? ORDER BY d.created_at,d.id LIMIT 200").bind(status).all();
    return reply({ok:true,disbursements:rows.results||[]});
  }
  const verifyDisbursement=url.pathname.match(/^\/api\/v2\/admin\/disbursements\/(\d+)\/verify$/);
  if(request.method==='POST'&&verifyDisbursement){
    if(!(user.roles||[]).includes('chair'))throw err(403,'CHAIR_REQUIRED','تأیید پرداخت واقعی هزینه فقط با رئیس هیئت‌مدیره است');
    const id=Number(verifyDisbursement[1]),d=await env.DB_V2.prepare("SELECT id,recorded_by,status FROM expense_disbursements WHERE id=?").bind(id).first();
    if(!d)throw err(404,'DISBURSEMENT_NOT_FOUND','پرداخت هزینه پیدا نشد');
    if(d.status!=='recorded')throw err(409,'DISBURSEMENT_ALREADY_REVIEWED','پرداخت هزینه قبلاً بررسی شده است');
    if(d.recorded_by===user.id)throw err(403,'SELF_APPROVAL_FORBIDDEN','ثبت‌کننده نمی‌تواند پرداخت هزینه را تأیید کند');
    const now=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
    await env.DB_V2.prepare("UPDATE expense_disbursements SET status='verified',verified_by=?,verified_at=? WHERE id=? AND status='recorded'").bind(user.id,now,id).run();
    return reply({ok:true,disbursementId:id,status:'verified'});
  }
  const rejectDisbursement=url.pathname.match(/^\/api\/v2\/admin\/disbursements\/(\d+)\/reject$/);
  if(request.method==='POST'&&rejectDisbursement){
    if(!(user.roles||[]).includes('chair'))throw err(403,'CHAIR_REQUIRED','رد پرداخت واقعی هزینه فقط با رئیس هیئت‌مدیره است');
    const id=Number(rejectDisbursement[1]),body=await readJson(request,2048),reason=typeof body.reason==='string'?body.reason.trim():'';
    if(reason.length<3||reason.length>500)throw err(400,'REJECTION_REASON_REQUIRED','دلیل رد پرداخت هزینه را وارد کنید');
    const d=await env.DB_V2.prepare("SELECT id,recorded_by,status FROM expense_disbursements WHERE id=?").bind(id).first();
    if(!d)throw err(404,'DISBURSEMENT_NOT_FOUND','پرداخت هزینه پیدا نشد');
    if(d.status!=='recorded')throw err(409,'DISBURSEMENT_ALREADY_REVIEWED','پرداخت هزینه قبلاً بررسی شده است');
    if(d.recorded_by===user.id)throw err(403,'SELF_APPROVAL_FORBIDDEN','ثبت‌کننده نمی‌تواند پرداخت هزینه را بررسی کند');
    const now=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
    await env.DB_V2.prepare("UPDATE expense_disbursements SET status='rejected',verified_by=?,verified_at=?,override_reason=? WHERE id=? AND status='recorded'").bind(user.id,now,reason,id).run();
    return reply({ok:true,disbursementId:id,status:'rejected'});
  }

  if (request.method === 'POST' && url.pathname === '/api/v2/admin/cash-transactions') {
    if (!(user.roles || []).some(x => ['chair','finance_manager'].includes(x))) throw err(403, 'FINANCE_ROLE_REQUIRED', 'دسترسی مالی لازم است');
    const body = await readJson(request, 4096);
    const fundCode = body.fundCode, direction = body.direction, amount = Number(body.amount);
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const method = body.method;
    const occurredAt = typeof body.occurredAt === 'string' && body.occurredAt
      ? body.occurredAt : new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    if (!['monthly','owner'].includes(fundCode) || !['income','withdrawal'].includes(direction) ||
        body.amount === '' || body.amount === null || body.amount === undefined ||
        !Number.isSafeInteger(amount) || amount <= 0 || amount > 100000000000 ||
        title.length < 3 || title.length > 160 ||
        !['cash','card','transfer','other'].includes(method) ||
        !Number.isFinite(Date.parse(occurredAt))) {
      throw err(400, 'INVALID_CASH_TRANSACTION', 'نوع گردش، شرح، مبلغ، روش یا تاریخ معتبر نیست');
    }
    const fund = await env.DB_V2.prepare('SELECT id FROM funds WHERE code=? AND is_active=1').bind(fundCode).first();
    if (!fund) throw err(404, 'FUND_NOT_FOUND', 'صندوق پیدا نشد');
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const inserted = await env.DB_V2.prepare(
      "INSERT INTO fund_cash_transactions(fund_id,direction,title,amount,method,occurred_at,status,recorded_by,created_at) VALUES(?,?,?,?,?,?,'recorded',?,?)"
    ).bind(fund.id, direction, title, amount, method, occurredAt, user.id, now).run();
    return reply({ok:true,transaction:{id:inserted.meta.last_row_id,fundCode,direction,title,amount,method,occurredAt,status:'recorded'}},201);
  }
  if (request.method === 'GET' && url.pathname === '/api/v2/admin/cash-transactions') {
    if (!(user.roles || []).some(x => ['chair','finance_manager'].includes(x))) throw err(403, 'FINANCE_ROLE_REQUIRED', 'دسترسی مالی لازم است');
    const state = url.searchParams.get('status') || 'recorded';
    if (!['recorded','verified','rejected'].includes(state)) throw err(400, 'INVALID_CASH_TRANSACTION_STATUS', 'وضعیت گردش نقدی معتبر نیست');
    const rows = await env.DB_V2.prepare(`
      SELECT t.id,t.direction,t.title,t.amount,t.method,t.occurred_at,t.status,
        f.code AS fund_code,creator.full_name AS recorder_name
      FROM fund_cash_transactions t JOIN funds f ON f.id=t.fund_id
      JOIN users creator ON creator.id=t.recorded_by
      WHERE t.status=? ORDER BY t.created_at,t.id LIMIT 200
    `).bind(state).all();
    return reply({ok:true,transactions:rows.results||[]});
  }
  const verifyCashTransaction = url.pathname.match(/^\/api\/v2\/admin\/cash-transactions\/(\d+)\/verify$/);
  if (request.method === 'POST' && verifyCashTransaction) {
    if (!(user.roles || []).includes('chair')) throw err(403, 'CHAIR_REQUIRED', 'تأیید گردش متفرقه صندوق فقط با رئیس هیئت‌مدیره است');
    const id=Number(verifyCashTransaction[1]);
    const item=await env.DB_V2.prepare('SELECT id,status,recorded_by FROM fund_cash_transactions WHERE id=?').bind(id).first();
    if(!item) throw err(404,'CASH_TRANSACTION_NOT_FOUND','گردش نقدی پیدا نشد');
    if(item.status!=='recorded') throw err(409,'CASH_TRANSACTION_ALREADY_REVIEWED','این گردش قبلاً بررسی شده است');
    if(item.recorded_by===user.id) throw err(403,'SELF_APPROVAL_FORBIDDEN','ثبت‌کننده نمی‌تواند گردش خودش را تأیید کند');
    const now=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
    await env.DB_V2.prepare("UPDATE fund_cash_transactions SET status='verified',reviewed_by=?,reviewed_at=? WHERE id=? AND status='recorded'").bind(user.id,now,id).run();
    return reply({ok:true,transactionId:id,status:'verified'});
  }
  const rejectCashTransaction = url.pathname.match(/^\/api\/v2\/admin\/cash-transactions\/(\d+)\/reject$/);
  if (request.method === 'POST' && rejectCashTransaction) {
    if (!(user.roles || []).includes('chair')) throw err(403, 'CHAIR_REQUIRED', 'رد گردش متفرقه صندوق فقط با رئیس هیئت‌مدیره است');
    const id=Number(rejectCashTransaction[1]),body=await readJson(request,2048);
    const reason=typeof body.reason==='string'?body.reason.trim():'';
    if(reason.length<3||reason.length>500) throw err(400,'REJECTION_REASON_REQUIRED','دلیل رد را وارد کنید');
    const item=await env.DB_V2.prepare('SELECT id,status,recorded_by FROM fund_cash_transactions WHERE id=?').bind(id).first();
    if(!item) throw err(404,'CASH_TRANSACTION_NOT_FOUND','گردش نقدی پیدا نشد');
    if(item.status!=='recorded') throw err(409,'CASH_TRANSACTION_ALREADY_REVIEWED','این گردش قبلاً بررسی شده است');
    if(item.recorded_by===user.id) throw err(403,'SELF_APPROVAL_FORBIDDEN','ثبت‌کننده نمی‌تواند گردش خودش را بررسی کند');
    const now=new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
    await env.DB_V2.prepare("UPDATE fund_cash_transactions SET status='rejected',reviewed_by=?,reviewed_at=?,rejection_reason=? WHERE id=? AND status='recorded'").bind(user.id,now,reason,id).run();
    return reply({ok:true,transactionId:id,status:'rejected'});
  }


  if (request.method === 'GET' && url.pathname === '/api/v2/admin/cash-ledger') {
    if (!(user.roles || []).some(x => ['chair','finance_manager'].includes(x))) throw err(403,'FINANCE_ROLE_REQUIRED','دسترسی مالی لازم است');
    const from=url.searchParams.get('from')||'0001-01-01';
    const to=url.searchParams.get('to')||'9999-12-31';
    const fundCode=url.searchParams.get('fundCode')||'all';
    const direction=url.searchParams.get('direction')||'all';
    const state=url.searchParams.get('status')||'all';
    if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from>to||
       !['all','monthly','owner'].includes(fundCode)||!['all','income','withdrawal'].includes(direction)||
       !['all','verified','rejected','recorded'].includes(state)) throw err(400,'INVALID_LEDGER_FILTER','فیلترهای دفتر گردش معتبر نیست');
    const rows=await env.DB_V2.prepare(`
      SELECT * FROM (
        SELECT p.id,'payment' AS source_type,'income' AS direction,
          'پرداخت شارژ' AS title,p.amount,p.method,p.paid_at AS occurred_at,p.status,
          f.code AS fund_code,creator.full_name AS recorder_name,reviewer.full_name AS reviewer_name,
          'پرداخت شماره '||p.id AS reference
        FROM payments p JOIN funds f ON f.id=p.fund_id
        JOIN users creator ON creator.id=p.recorded_by
        LEFT JOIN users reviewer ON reviewer.id=p.verified_by
        UNION ALL
        SELECT d.id,'expense_disbursement','withdrawal',e.title,d.amount,d.method,d.paid_at,d.status,
          f.code,creator.full_name,reviewer.full_name,'پرداخت هزینه شماره '||d.id
        FROM expense_disbursements d JOIN expenses e ON e.id=d.expense_id
        JOIN funds f ON f.id=e.fund_id JOIN users creator ON creator.id=d.recorded_by
        LEFT JOIN users reviewer ON reviewer.id=d.verified_by
        UNION ALL
        SELECT t.id,'miscellaneous',t.direction,t.title,t.amount,t.method,t.occurred_at,t.status,
          f.code,creator.full_name,reviewer.full_name,'گردش متفرقه شماره '||t.id
        FROM fund_cash_transactions t JOIN funds f ON f.id=t.fund_id
        JOIN users creator ON creator.id=t.recorded_by
        LEFT JOIN users reviewer ON reviewer.id=t.reviewed_by
      ) ledger
      WHERE date(occurred_at) BETWEEN date(?) AND date(?)
        AND (?='all' OR fund_code=?)
        AND (?='all' OR direction=?)
        AND (?='all' OR status=?)
      ORDER BY occurred_at DESC,id DESC LIMIT 500
    `).bind(from,to,fundCode,fundCode,direction,direction,state,state).all();
    const fundCodes=fundCode==='all'?['monthly','owner']:[fundCode];
    const cashSummary=[];
    for(const code of fundCodes){
      const opening=await env.DB_V2.prepare(`
        SELECT o.amount,o.effective_from FROM fund_cash_openings o
        JOIN funds f ON f.id=o.fund_id WHERE f.code=? AND date(o.effective_from)<=date(?)
      `).bind(code,to).first();
      const period=await env.DB_V2.prepare(`
        SELECT
          COALESCE((SELECT SUM(amount) FROM payments WHERE fund_id=(SELECT id FROM funds WHERE code=?) AND status='verified' AND date(paid_at) BETWEEN date(?) AND date(?)),0) AS payment_in,
          COALESCE((SELECT SUM(amount) FROM fund_cash_transactions WHERE fund_id=(SELECT id FROM funds WHERE code=?) AND direction='income' AND status='verified' AND date(occurred_at) BETWEEN date(?) AND date(?)),0) AS other_in,
          COALESCE((SELECT SUM(d.amount) FROM expense_disbursements d JOIN expenses e ON e.id=d.expense_id WHERE e.fund_id=(SELECT id FROM funds WHERE code=?) AND d.status='verified' AND date(d.paid_at) BETWEEN date(?) AND date(?)),0) AS expense_out,
          COALESCE((SELECT SUM(amount) FROM fund_cash_transactions WHERE fund_id=(SELECT id FROM funds WHERE code=?) AND direction='withdrawal' AND status='verified' AND date(occurred_at) BETWEEN date(?) AND date(?)),0) AS other_out
      `).bind(code,from,to,code,from,to,code,from,to,code,from,to).first();
      const paymentIn=Number(period.payment_in||0),otherIn=Number(period.other_in||0);
      const expenseOut=Number(period.expense_out||0),otherOut=Number(period.other_out||0);
      let closingBalance=null;
      if(opening){
        const cumulative=await env.DB_V2.prepare(`
          SELECT
            COALESCE((SELECT SUM(amount) FROM payments WHERE fund_id=(SELECT id FROM funds WHERE code=?) AND status='verified' AND date(paid_at)>=date(?) AND date(paid_at)<=date(?)),0)+
            COALESCE((SELECT SUM(amount) FROM fund_cash_transactions WHERE fund_id=(SELECT id FROM funds WHERE code=?) AND direction='income' AND status='verified' AND date(occurred_at)>=date(?) AND date(occurred_at)<=date(?)),0) AS cash_in,
            COALESCE((SELECT SUM(d.amount) FROM expense_disbursements d JOIN expenses e ON e.id=d.expense_id WHERE e.fund_id=(SELECT id FROM funds WHERE code=?) AND d.status='verified' AND date(d.paid_at)>=date(?) AND date(d.paid_at)<=date(?)),0)+
            COALESCE((SELECT SUM(amount) FROM fund_cash_transactions WHERE fund_id=(SELECT id FROM funds WHERE code=?) AND direction='withdrawal' AND status='verified' AND date(occurred_at)>=date(?) AND date(occurred_at)<=date(?)),0) AS cash_out
        `).bind(code,opening.effective_from,to,code,opening.effective_from,to,code,opening.effective_from,to,code,opening.effective_from,to).first();
        closingBalance=Number(opening.amount)+Number(cumulative.cash_in||0)-Number(cumulative.cash_out||0);
      }
      cashSummary.push({fundCode:code,openingBalance:opening?Number(opening.amount):null,
        openingDate:opening?opening.effective_from:null,paymentIn,otherIn,expenseOut,otherOut,
        totalIn:paymentIn+otherIn,totalOut:expenseOut+otherOut,
        periodMovement:paymentIn+otherIn-expenseOut-otherOut,closingBalance,missingOpening:!opening});
    }
    return reply({ok:true,from,to,fundCode,direction,status:state,transactions:rows.results||[],cashSummary});
  }


  if (url.pathname === '/api/v2/admin/financial-accounts' && request.method === 'GET') {
    if (!(user.roles || []).some(x => ['chair','finance_manager'].includes(x))) {
      throw err(403, 'FINANCE_ROLE_REQUIRED', 'دسترسی مدیر مالی یا رئیس لازم است');
    }
    const unitCode = url.searchParams.get('unitCode') || '';
    const relation = url.searchParams.get('relation') || '';
    if (!/^[1-8]0[1-4]$/.test(unitCode) || !['owner','resident'].includes(relation)) {
      throw err(400, 'INVALID_ACCOUNT_FILTER', 'شماره واحد یا نوع عضویت معتبر نیست');
    }
    const memberRows = await env.DB_V2.prepare(`
      SELECT m.id AS membership_id,m.user_id,m.unit_id,m.valid_from,m.valid_to,u.code AS unit_code,
        a.full_name,a.username,a.phone,a.status
      FROM unit_memberships m JOIN units u ON u.id=m.unit_id JOIN users a ON a.id=m.user_id
      WHERE u.code=? AND m.relation=? ORDER BY m.valid_from DESC,m.id DESC
    `).bind(unitCode,relation).all();
    const accounts = [];
    for (const member of memberRows.results || []) {
      const [liabilities,payments,allocationRows] = await Promise.all([
        env.DB_V2.prepare(`
          SELECT 'charge' AS source_type,f.code AS fund_code,c.period AS description,l.amount AS billed_amount,
            COALESCE((SELECT SUM(a.amount) FROM payment_allocations a JOIN payments p ON p.id=a.payment_id
              WHERE a.liability_id=l.id AND p.status='verified'),0) AS allocated_amount
          FROM charge_liabilities l JOIN charges c ON c.id=l.charge_id JOIN funds f ON f.id=c.fund_id
          WHERE l.user_id=? AND c.unit_id=?
          UNION ALL
          SELECT 'expense',f.code,e.title,l.amount,
            COALESCE((SELECT SUM(a.amount) FROM expense_payment_allocations a JOIN payments p ON p.id=a.payment_id
              WHERE a.expense_liability_id=l.id AND p.status='verified'),0)
          FROM expense_liabilities l JOIN expenses e ON e.id=l.expense_id JOIN funds f ON f.id=l.fund_id
          JOIN expense_shares s ON s.id=l.expense_share_id
          WHERE l.user_id=? AND s.unit_id=? ORDER BY fund_code,description
        `).bind(member.user_id,member.unit_id,member.user_id,member.unit_id).all(),
        env.DB_V2.prepare(`
          SELECT p.id,p.fund_id,f.code AS fund_code,p.amount,p.method,p.paid_at,p.status,p.created_at,p.verified_at,
            COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.payment_id=p.id),0)
            + COALESCE((SELECT SUM(x.amount) FROM expense_payment_allocations x WHERE x.payment_id=p.id),0) AS allocated_amount
          FROM payments p JOIN funds f ON f.id=p.fund_id
          WHERE p.payer_user_id=? AND p.unit_id=? ORDER BY p.paid_at DESC,p.id DESC LIMIT 200
        `).bind(member.user_id,member.unit_id).all(),
        env.DB_V2.prepare(`
          SELECT p.id AS payment_id,'charge' AS source_type,f.code AS fund_code,c.period AS description,a.amount
          FROM payment_allocations a JOIN payments p ON p.id=a.payment_id
          JOIN charge_liabilities l ON l.id=a.liability_id JOIN charges c ON c.id=l.charge_id
          JOIN funds f ON f.id=c.fund_id WHERE p.payer_user_id=? AND p.unit_id=?
          UNION ALL
          SELECT p.id,'expense',f.code,e.title,a.amount
          FROM expense_payment_allocations a JOIN payments p ON p.id=a.payment_id
          JOIN expense_liabilities l ON l.id=a.expense_liability_id JOIN expenses e ON e.id=l.expense_id
          JOIN funds f ON f.id=l.fund_id WHERE p.payer_user_id=? AND p.unit_id=?
          ORDER BY payment_id DESC
        `).bind(member.user_id,member.unit_id,member.user_id,member.unit_id).all()
      ]);
      const liabilityRows=liabilities.results||[], paymentRows=payments.results||[], totals={};
      for(const code of ['monthly','owner'])totals[code]={billed:0,allocated:0,paid:0};
      for(const item of liabilityRows){const x=totals[item.fund_code];if(x){x.billed+=Number(item.billed_amount||0);x.allocated+=Number(item.allocated_amount||0);}}
      for(const item of paymentRows)if(item.status==='verified'&&totals[item.fund_code])totals[item.fund_code].paid+=Number(item.amount||0);
      accounts.push({
        membershipId:member.membership_id,userId:member.user_id,unitCode:member.unit_code,relation,
        fullName:member.full_name,username:member.username,phone:member.phone,userStatus:member.status,
        validFrom:member.valid_from,validTo:member.valid_to,
        balances:Object.entries(totals).map(([fundCode,x])=>({fundCode,...x,balance:x.billed-x.paid,
          outstanding:Math.max(0,x.billed-x.allocated),credit:Math.max(0,x.paid-x.billed)})),
        liabilities:liabilityRows,payments:paymentRows,allocations:allocationRows.results||[]
      });
    }
    return reply({ok:true,unitCode,relation,accounts});
  }


  if (request.method === 'GET' && url.pathname === '/api/v2/admin/financial-audit') {
    if (!(user.roles || []).some(x => ['chair','finance_manager'].includes(x))) {
      throw err(403,'FINANCE_ROLE_REQUIRED','دسترسی مالی لازم است');
    }
    const checks = [
      {code:'charge_liability_overrun',title:'جمع بدهی‌های شارژ از مبلغ شارژ بیشتر است',sql:`
        SELECT c.id AS reference,c.base_amount AS expected,SUM(l.amount) AS actual
        FROM charges c JOIN charge_liabilities l ON l.charge_id=c.id
        GROUP BY c.id HAVING SUM(l.amount)>c.base_amount`},
      {code:'approved_expense_share_mismatch',title:'جمع سهم واحدها با مبلغ هزینه مصوب برابر نیست',sql:`
        SELECT e.id AS reference,e.total_amount AS expected,COALESCE(SUM(s.amount),0) AS actual
        FROM expenses e LEFT JOIN expense_shares s ON s.expense_id=e.id
        WHERE e.status='approved' GROUP BY e.id
        HAVING COALESCE(SUM(s.amount),0)<>e.total_amount`},
      {code:'expense_disbursement_overrun',title:'مجموع پرداخت واقعی یک هزینه از مبلغ مصوب بیشتر است',sql:`
        SELECT e.id AS reference,e.total_amount AS expected,
          SUM(CASE WHEN d.status<>'rejected' THEN d.amount ELSE 0 END) AS actual
        FROM expenses e JOIN expense_disbursements d ON d.expense_id=e.id
        GROUP BY e.id HAVING SUM(CASE WHEN d.status<>'rejected' THEN d.amount ELSE 0 END)>e.total_amount`},
      {code:'payment_allocation_overrun',title:'مجموع تخصیص‌های یک پرداخت از مبلغ پرداخت بیشتر است',sql:`
        SELECT p.id AS reference,p.amount AS expected,SUM(x.amount) AS actual
        FROM payments p JOIN (
          SELECT payment_id,amount FROM payment_allocations
          UNION ALL SELECT payment_id,amount FROM expense_payment_allocations
        ) x ON x.payment_id=p.id
        GROUP BY p.id HAVING SUM(x.amount)>p.amount`},
      {code:'charge_liability_allocation_overrun',title:'تخصیص پرداخت به بدهی شارژ از مبلغ بدهی بیشتر است',sql:`
        SELECT l.id AS reference,l.amount AS expected,SUM(a.amount) AS actual
        FROM charge_liabilities l JOIN payment_allocations a ON a.liability_id=l.id
        GROUP BY l.id HAVING SUM(a.amount)>l.amount`},
      {code:'expense_liability_allocation_overrun',title:'تخصیص پرداخت به سهم هزینه از مبلغ بدهی بیشتر است',sql:`
        SELECT l.id AS reference,l.amount AS expected,SUM(a.amount) AS actual
        FROM expense_liabilities l JOIN expense_payment_allocations a ON a.expense_liability_id=l.id
        GROUP BY l.id HAVING SUM(a.amount)>l.amount`},
      {code:'allocation_unit_mismatch',title:'تخصیص پرداخت به بدهی واحد دیگری متصل شده است',sql:`
        SELECT p.id AS reference,p.unit_id AS expected,c.unit_id AS actual
        FROM payment_allocations a JOIN payments p ON p.id=a.payment_id
        JOIN charge_liabilities l ON l.id=a.liability_id JOIN charges c ON c.id=l.charge_id
        WHERE p.unit_id IS NOT NULL AND p.unit_id<>c.unit_id
        UNION ALL
        SELECT p.id,p.unit_id,s.unit_id
        FROM expense_payment_allocations a JOIN payments p ON p.id=a.payment_id
        JOIN expense_liabilities l ON l.id=a.expense_liability_id
        JOIN expense_shares s ON s.id=l.expense_share_id
        WHERE p.unit_id IS NOT NULL AND p.unit_id<>s.unit_id`},
      {code:'allocation_on_unverified_payment',title:'برای پرداخت تأییدنشده تخصیص ثبت شده است',sql:`
        SELECT DISTINCT p.id AS reference,p.status AS expected,'allocated' AS actual
        FROM payments p WHERE p.status<>'verified' AND (
          EXISTS(SELECT 1 FROM payment_allocations a WHERE a.payment_id=p.id) OR
          EXISTS(SELECT 1 FROM expense_payment_allocations a WHERE a.payment_id=p.id))`},
      {code:'payment_without_unit',title:'پرداخت ثبت‌شده به واحد مشخصی متصل نیست',sql:`
        SELECT p.id AS reference,'unit_id' AS expected,'NULL' AS actual
        FROM payments p WHERE p.unit_id IS NULL`}
    ];
    const findings=await Promise.all(checks.map(async check=>{
      const countRow=await env.DB_V2.prepare(`SELECT COUNT(*) AS n FROM (${check.sql})`).first();
      const sampleRows=await env.DB_V2.prepare(check.sql+` ORDER BY reference DESC LIMIT 5`).all();
      const count=Number(countRow?.n||0);
      return {code:check.code,title:check.title,count,samples:sampleRows.results||[],ok:count===0};
    }));
    return reply({ok:true,checkedAt:new Date().toISOString(),passed:findings.every(x=>x.ok),
      issueCount:findings.reduce((n,x)=>n+x.count,0),checks:findings});
  }

  if (request.method === 'GET' && url.pathname === '/api/v2/admin/reports/financial') {
    if (!(user.roles || []).some(x => ['chair', 'finance_manager'].includes(x))) {
      throw err(403, 'FINANCE_ROLE_REQUIRED', 'دسترسی مالی لازم است');
    }
    const from = url.searchParams.get('from') || '0001-01-01';
    const to = url.searchParams.get('to') || '9999-12-31';
    const fundCode = url.searchParams.get('fundCode') || 'all';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) ||
        from > to || !['all', 'monthly', 'owner'].includes(fundCode)) {
      throw err(400, 'INVALID_REPORT_FILTER', 'بازه زمانی یا صندوق انتخاب‌شده معتبر نیست');
    }
    const rows = await env.DB_V2.prepare(`
      SELECT f.code AS fund_code,u.code AS unit_code,l.user_id,usr.full_name,
        f.liable_relation AS relation,l.amount AS billed,0 AS paid,0 AS allocated
      FROM charge_liabilities l
      JOIN charges c ON c.id=l.charge_id
      JOIN funds f ON f.id=c.fund_id
      JOIN units u ON u.id=c.unit_id
      JOIN users usr ON usr.id=l.user_id
      WHERE date(l.period_start) BETWEEN date(?) AND date(?)
        AND (?='all' OR f.code=?)
      UNION ALL
      SELECT f.code,u.code,l.user_id,usr.full_name,f.liable_relation,
        l.amount,0,0
      FROM expense_liabilities l
      JOIN expenses e ON e.id=l.expense_id AND e.status='approved'
      JOIN funds f ON f.id=l.fund_id
      JOIN expense_shares s ON s.id=l.expense_share_id
      JOIN units u ON u.id=s.unit_id
      JOIN users usr ON usr.id=l.user_id
      WHERE date(e.approved_at) BETWEEN date(?) AND date(?)
        AND (?='all' OR f.code=?)
      UNION ALL
      SELECT f.code,u.code,p.payer_user_id,usr.full_name,m.relation,
        0,p.amount,COALESCE(pa.allocated,0)
      FROM payments p
      JOIN funds f ON f.id=p.fund_id
      JOIN users usr ON usr.id=p.payer_user_id
      JOIN unit_memberships m ON m.user_id=p.payer_user_id AND m.unit_id=p.unit_id
        AND m.valid_from<=p.paid_at AND (m.valid_to IS NULL OR m.valid_to>=p.paid_at)
      JOIN units u ON u.id=p.unit_id
      LEFT JOIN (
        SELECT payment_id,SUM(amount) AS allocated FROM (
          SELECT payment_id,amount FROM payment_allocations
          UNION ALL
          SELECT payment_id,amount FROM expense_payment_allocations
        ) GROUP BY payment_id
      ) pa ON pa.payment_id=p.id
      WHERE p.status='verified' AND date(p.paid_at) BETWEEN date(?) AND date(?)
        AND (?='all' OR f.code=?)
      ORDER BY unit_code,relation,full_name
    `).bind(from,to,fundCode,fundCode,from,to,fundCode,fundCode,from,to,fundCode,fundCode).all();

    const accountMap = new Map();
    for (const row of rows.results || []) {
      const key = [row.fund_code,row.unit_code,row.relation,row.user_id].join('|');
      let item = accountMap.get(key);
      if (!item) {
        item = { fundCode:row.fund_code,unitCode:row.unit_code,relation:row.relation,
          userId:row.user_id,fullName:row.full_name,billed:0,paid:0,allocated:0 };
        accountMap.set(key,item);
      }
      item.billed += Number(row.billed || 0);
      item.paid += Number(row.paid || 0);
      item.allocated += Number(row.allocated || 0);
    }
    const accounts = [...accountMap.values()].map(x => ({
      ...x, balance:x.billed-x.paid,
      outstanding:Math.max(0,x.billed-x.allocated),
      credit:Math.max(0,x.paid-x.billed)
    })).sort((a,b)=>a.unitCode.localeCompare(b.unitCode)||
      a.relation.localeCompare(b.relation)||a.fullName.localeCompare(b.fullName));
    const funds = ['monthly','owner'].filter(code=>fundCode==='all'||fundCode===code).map(code=>{
      const list=accounts.filter(x=>x.fundCode===code);
      const total=list.reduce((s,x)=>({billed:s.billed+x.billed,paid:s.paid+x.paid,
        allocated:s.allocated+x.allocated}),{billed:0,paid:0,allocated:0});
      return {fundCode:code,...total,netBalance:total.billed-total.paid,
        outstanding:Math.max(0,total.billed-total.allocated),
        credit:Math.max(0,total.paid-total.billed),
        debtorCount:list.filter(x=>x.balance>0).length,
        creditorCount:list.filter(x=>x.balance<0).length};
    });
    for(const fund of funds){
      const cash=await env.DB_V2.prepare(`
        SELECT
          COALESCE((SELECT SUM(amount) FROM payments WHERE fund_id=(SELECT id FROM funds WHERE code=?) AND status='verified' AND date(paid_at) BETWEEN date(?) AND date(?)),0) AS payment_in,
          COALESCE((SELECT SUM(amount) FROM fund_cash_transactions WHERE fund_id=(SELECT id FROM funds WHERE code=?) AND direction='income' AND status='verified' AND date(occurred_at) BETWEEN date(?) AND date(?)),0) AS other_in,
          COALESCE((SELECT SUM(d.amount) FROM expense_disbursements d JOIN expenses e ON e.id=d.expense_id WHERE e.fund_id=(SELECT id FROM funds WHERE code=?) AND d.status='verified' AND date(d.paid_at) BETWEEN date(?) AND date(?)),0) AS expense_out,
          COALESCE((SELECT SUM(amount) FROM fund_cash_transactions WHERE fund_id=(SELECT id FROM funds WHERE code=?) AND direction='withdrawal' AND status='verified' AND date(occurred_at) BETWEEN date(?) AND date(?)),0) AS other_out
      `).bind(fund.fundCode,from,to,fund.fundCode,from,to,fund.fundCode,from,to,fund.fundCode,from,to).first();
      fund.paymentCashIn=Number(cash.payment_in||0);fund.otherCashIn=Number(cash.other_in||0);
      fund.expenseCashOut=Number(cash.expense_out||0);fund.otherCashOut=Number(cash.other_out||0);
      fund.cashIn=fund.paymentCashIn+fund.otherCashIn;
      fund.cashOut=fund.expenseCashOut+fund.otherCashOut;
      fund.cashMovement=fund.cashIn-fund.cashOut;
      const opening=await env.DB_V2.prepare(`
        SELECT o.amount,o.effective_from FROM fund_cash_openings o
        JOIN funds f ON f.id=o.fund_id WHERE f.code=? AND date(o.effective_from)<=date(?)
      `).bind(fund.fundCode,to).first();
      fund.cashOpeningBalance=opening?Number(opening.amount):null;
      fund.cashOpeningDate=opening?opening.effective_from:null;
      fund.cashBalance=null;
      if(opening){
        const cumulative=await env.DB_V2.prepare(`
          SELECT
            COALESCE((SELECT SUM(amount) FROM payments WHERE fund_id=(SELECT id FROM funds WHERE code=?) AND status='verified' AND date(paid_at)>=date(?) AND date(paid_at)<=date(?)),0) +
            COALESCE((SELECT SUM(amount) FROM fund_cash_transactions WHERE fund_id=(SELECT id FROM funds WHERE code=?) AND direction='income' AND status='verified' AND date(occurred_at)>=date(?) AND date(occurred_at)<=date(?)),0) AS cash_in,
            COALESCE((SELECT SUM(d.amount) FROM expense_disbursements d JOIN expenses e ON e.id=d.expense_id WHERE e.fund_id=(SELECT id FROM funds WHERE code=?) AND d.status='verified' AND date(d.paid_at)>=date(?) AND date(d.paid_at)<=date(?)),0) +
            COALESCE((SELECT SUM(amount) FROM fund_cash_transactions WHERE fund_id=(SELECT id FROM funds WHERE code=?) AND direction='withdrawal' AND status='verified' AND date(occurred_at)>=date(?) AND date(occurred_at)<=date(?)),0) AS cash_out
        `).bind(fund.fundCode,opening.effective_from,to,fund.fundCode,opening.effective_from,to,fund.fundCode,opening.effective_from,to,fund.fundCode,opening.effective_from,to).first();
        fund.cashBalance=fund.cashOpeningBalance+Number(cumulative.cash_in||0)-Number(cumulative.cash_out||0);
      }
    }
    return reply({ok:true,from,to,fundCode,funds,accounts});
  }


  const roles=user.roles||[];
  const manager=roles.some(x=>['chair','board_member','exec_manager','finance_manager'].includes(x));
  const boardManager=roles.some(x=>['chair','board_member','exec_manager'].includes(x));
  const canManageRequests=manager;
  const stamp=()=>new Date().toISOString().replace(/\.\d{3}Z$/,'Z');

  if(url.pathname==='/api/v2/requests'&&request.method==='POST'){
    const body=await readJson(request,8192),title=typeof body.title==='string'?body.title.trim():'',detail=typeof body.body==='string'?body.body.trim():'';
    const category=body.category||'other',kind=body.kind||'request',membership=(user.unit_memberships||[])[0];
    if(title.length<3||title.length>160||detail.length>4000||!['service','financial','complaint','other'].includes(category)||!['request','suggestion'].includes(kind))throw err(400,'INVALID_REQUEST','عنوان، شرح یا دسته‌بندی درخواست معتبر نیست');
    if(!membership)throw err(403,'UNIT_MEMBERSHIP_REQUIRED','برای ثبت درخواست باید عضویت فعال واحد داشته باشید');
    const now=stamp(),insert=await env.DB_V2.prepare("INSERT INTO requests(user_id,title,body,category,kind,unit_id,board_requested,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)")
      .bind(user.id,title,detail,category,kind,membership.unit_id,body.boardRequested?1:0,now,now).run();
    return reply({ok:true,request:{id:insert.meta.last_row_id,title,category,kind,status:'open',unitCode:membership.unit_code,boardRequested:!!body.boardRequested,createdAt:now}},201);
  }
  if(url.pathname==='/api/v2/requests'&&request.method==='GET'){
    const rows=canManageRequests
      ? await env.DB_V2.prepare(`SELECT r.*,u.full_name AS sender_name,un.code AS unit_code,a.full_name AS assignee_name FROM requests r JOIN users u ON u.id=r.user_id LEFT JOIN units un ON un.id=r.unit_id LEFT JOIN users a ON a.id=r.assigned_to ORDER BY r.created_at DESC,r.id DESC LIMIT 300`).all()
      : await env.DB_V2.prepare(`SELECT r.*,u.full_name AS sender_name,un.code AS unit_code,a.full_name AS assignee_name FROM requests r JOIN users u ON u.id=r.user_id LEFT JOIN units un ON un.id=r.unit_id LEFT JOIN users a ON a.id=r.assigned_to WHERE r.user_id=? ORDER BY r.created_at DESC,r.id DESC LIMIT 100`).bind(user.id).all();
    return reply({ok:true,requests:rows.results||[]});
  }
  const requestMatch=url.pathname.match(/^\/api\/v2\/admin\/requests\/(\d+)$/);
  if(requestMatch&&request.method==='PATCH'){
    if(!canManageRequests)throw err(403,'REQUEST_MANAGER_REQUIRED','دسترسی مدیریت درخواست‌ها لازم است');
    const id=Number(requestMatch[1]),body=await readJson(request,4096),item=await env.DB_V2.prepare('SELECT id FROM requests WHERE id=?').bind(id).first();
    if(!item)throw err(404,'REQUEST_NOT_FOUND','درخواست پیدا نشد');
    const status=body.status,hasStatus=status!==undefined,hasResponse=body.response!==undefined,hasAssignee=body.assignedTo!==undefined;
    if((hasStatus&&!['open','in_progress','done','rejected'].includes(status))||(hasResponse&&(typeof body.response!=='string'||body.response.length>2000))||(hasAssignee&&body.assignedTo!==null&&(!Number.isSafeInteger(Number(body.assignedTo))||Number(body.assignedTo)<=0)))throw err(400,'INVALID_REQUEST_UPDATE','اطلاعات پیگیری درخواست معتبر نیست');
    if(!hasStatus&&!hasResponse&&!hasAssignee)throw err(400,'EMPTY_REQUEST_UPDATE','تغییری برای ثبت ارسال نشده است');
    const assignee=hasAssignee&&body.assignedTo!==null?await env.DB_V2.prepare("SELECT id FROM users WHERE id=? AND status='active'").bind(Number(body.assignedTo)).first():null;
    if(hasAssignee&&body.assignedTo!==null&&!assignee)throw err(400,'INVALID_ASSIGNEE','مسئول انتخاب‌شده معتبر نیست');
    await env.DB_V2.prepare('UPDATE requests SET status=COALESCE(?,status),response=COALESCE(?,response),assigned_to=CASE WHEN ?=1 THEN ? ELSE assigned_to END,updated_at=? WHERE id=?')
      .bind(hasStatus?status:null,hasResponse?body.response:null,hasAssignee?1:0,hasAssignee&&body.assignedTo!==null?Number(body.assignedTo):null,stamp(),id).run();
    return reply({ok:true,requestId:id});
  }

  if(url.pathname==='/api/v2/message-recipients'&&request.method==='GET'){
    const now=stamp();
    const rows=manager
      ? await env.DB_V2.prepare(`SELECT DISTINCT u.id,u.full_name,un.code AS unit_code,'resident' AS role_code
          FROM users u JOIN unit_memberships m ON m.user_id=u.id
            AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?)
          JOIN units un ON un.id=m.unit_id WHERE u.status='active' AND u.id<>?
          ORDER BY un.code,u.full_name`).bind(now,now,user.id).all()
      : await env.DB_V2.prepare(`SELECT DISTINCT u.id,u.full_name,
          CASE WHEN EXISTS(SELECT 1 FROM chair_tenures c WHERE c.user_id=u.id AND c.ended_at IS NULL AND c.started_at<=?) THEN 'chair'
          ELSE (SELECT r.code FROM user_roles ur JOIN roles r ON r.id=ur.role_id
            WHERE ur.user_id=u.id AND ur.granted_at<=? AND (ur.revoked_at IS NULL OR ur.revoked_at>?)
              AND r.code IN ('board_member','exec_manager','finance_manager')
            ORDER BY CASE r.code WHEN 'board_member' THEN 1 WHEN 'exec_manager' THEN 2 ELSE 3 END LIMIT 1) END AS role_code
          FROM users u WHERE u.status='active' AND u.id<>? AND (
            EXISTS(SELECT 1 FROM chair_tenures c WHERE c.user_id=u.id AND c.ended_at IS NULL AND c.started_at<=?)
            OR EXISTS(SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id
              WHERE ur.user_id=u.id AND ur.granted_at<=? AND (ur.revoked_at IS NULL OR ur.revoked_at>?)
                AND r.code IN ('board_member','exec_manager','finance_manager')))
          ORDER BY role_code,u.full_name`).bind(now,now,now,user.id,now,now,now).all();
    return reply({ok:true,recipients:rows.results||[]});
  }
  if(url.pathname==='/api/v2/messages'&&request.method==='POST'){
    const body=await readJson(request,4096),recipientId=Number(body.recipientId),message=typeof body.body==='string'?body.body.trim():'';
    if(!Number.isSafeInteger(recipientId)||recipientId<=0||message.length<1||message.length>3000)throw err(400,'INVALID_MESSAGE','گیرنده یا متن پیام معتبر نیست');
    const now=stamp();
    const recipient=manager
      ? await env.DB_V2.prepare(`SELECT u.id FROM users u WHERE u.id=? AND u.status='active'
          AND EXISTS(SELECT 1 FROM unit_memberships m WHERE m.user_id=u.id
            AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?))`).bind(recipientId,now,now).first()
      : await env.DB_V2.prepare(`SELECT u.id FROM users u WHERE u.id=? AND u.status='active' AND (
          EXISTS(SELECT 1 FROM chair_tenures c WHERE c.user_id=u.id AND c.ended_at IS NULL AND c.started_at<=?)
          OR EXISTS(SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id
            WHERE ur.user_id=u.id AND ur.granted_at<=? AND (ur.revoked_at IS NULL OR ur.revoked_at>?)
              AND r.code IN ('board_member','exec_manager','finance_manager')))`).bind(recipientId,now,now,now).first();
    if(!recipient)throw err(400,'INVALID_MESSAGE_RECIPIENT',manager?'گیرنده پیام معتبر نیست':'پیام فقط به یکی از مدیران فعال ساختمان ارسال می‌شود');
    if(recipientId===user.id)throw err(400,'INVALID_MESSAGE_RECIPIENT','ارسال پیام به خودتان مجاز نیست');
    const insert=await env.DB_V2.prepare('INSERT INTO messages(sender_id,recipient_id,body,board_requested,created_at) VALUES(?,?,?,?,?)').bind(user.id,recipientId,message,body.boardRequested?1:0,now).run();
    return reply({ok:true,message:{id:insert.meta.last_row_id,recipientId,boardRequested:!!body.boardRequested,createdAt:now}},201);
  }
  if(url.pathname==='/api/v2/messages'&&request.method==='GET'){
    const box=url.searchParams.get('box')||'inbox';
    if(!['inbox','sent','all'].includes(box))throw err(400,'INVALID_MESSAGE_BOX','صندوق پیام معتبر نیست');
    const where=box==='inbox'?'m.recipient_id=?':box==='sent'?'m.sender_id=?':'(m.sender_id=? OR m.recipient_id=?)';
    const bind=box==='all'?[user.id,user.id]:[user.id];
    const rows=await env.DB_V2.prepare(`SELECT m.id,m.sender_id,m.recipient_id,m.body,m.board_requested,m.board_approved_at,m.read_at,m.created_at,s.full_name AS sender_name,r.full_name AS recipient_name FROM messages m JOIN users s ON s.id=m.sender_id JOIN users r ON r.id=m.recipient_id WHERE ${where} ORDER BY m.created_at DESC,m.id DESC LIMIT 200`).bind(...bind).all();
    if(box==='inbox'||box==='all')await env.DB_V2.prepare('UPDATE messages SET read_at=? WHERE recipient_id=? AND read_at IS NULL').bind(stamp(),user.id).run();
    return reply({ok:true,box,messages:rows.results||[]});
  }
  const approveBoard=url.pathname.match(/^\/api\/v2\/admin\/messages\/(\d+)\/board-approve$/);
  if(approveBoard&&request.method==='POST'){
    if(!boardManager)throw err(403,'BOARD_APPROVAL_REQUIRED','تأیید انتشار پیام فقط با مدیران مجاز است');
    const id=Number(approveBoard[1]),item=await env.DB_V2.prepare('SELECT id,board_requested,board_approved_by FROM messages WHERE id=?').bind(id).first();
    if(!item)throw err(404,'MESSAGE_NOT_FOUND','پیام پیدا نشد');
    if(!item.board_requested)throw err(409,'BOARD_NOT_REQUESTED','فرستنده درخواست انتشار در تابلو نداده است');
    if(item.board_approved_by)throw err(409,'BOARD_ALREADY_APPROVED','این پیام قبلاً برای تابلو تأیید شده است');
    await env.DB_V2.prepare('UPDATE messages SET board_approved_by=?,board_approved_at=? WHERE id=? AND board_approved_by IS NULL').bind(user.id,stamp(),id).run();
    return reply({ok:true,messageId:id,boardApproved:true});
  }
  if(url.pathname==='/api/v2/notices'&&request.method==='GET'){
    const rows=await env.DB_V2.prepare(`SELECT id,title,body,kind,created_at,created_by,'notice' AS source FROM notices WHERE audience='all'
      UNION ALL SELECT m.id,'پیام منتشرشده در تابلو',m.body,'resident_message',m.board_approved_at,m.board_approved_by,'message' FROM messages m WHERE m.board_requested=1 AND m.board_approved_by IS NOT NULL
      ORDER BY created_at DESC LIMIT 100`).all();
    return reply({ok:true,notices:rows.results||[]});
  }
  if(url.pathname==='/api/v2/notices'&&request.method==='POST'){
    if(!boardManager)throw err(403,'NOTICE_MANAGER_REQUIRED','انتشار اطلاعیه فقط با مدیران مجاز است');
    const body=await readJson(request,8192),title=typeof body.title==='string'?body.title.trim():'',detail=typeof body.body==='string'?body.body.trim():'';
    if(title.length<3||title.length>160||detail.length<1||detail.length>5000)throw err(400,'INVALID_NOTICE','عنوان یا متن اطلاعیه معتبر نیست');
    const now=stamp(),insert=await env.DB_V2.prepare('INSERT INTO notices(title,body,audience,kind,created_by,created_at,pinned) VALUES(?,?,?,?,?,?,?)').bind(title,detail,'all','general',user.id,now,body.pinned?1:0).run();
    return reply({ok:true,noticeId:insert.meta.last_row_id},201);
  }
  if(url.pathname==='/api/v2/rules'&&request.method==='GET'){
    const rows=await env.DB_V2.prepare('SELECT id,title,body,created_at,updated_at FROM rules WHERE is_active=1 ORDER BY created_at DESC,id DESC').all();
    return reply({ok:true,rules:rows.results||[]});
  }
  if(url.pathname==='/api/v2/rules'&&request.method==='POST'){
    if(!roles.some(x=>['chair','board_member'].includes(x)))throw err(403,'BOARD_ROLE_REQUIRED','ثبت مقررات فقط با رئیس یا عضو هیئت‌مدیره مجاز است');
    const body=await readJson(request,8192),title=typeof body.title==='string'?body.title.trim():'',detail=typeof body.body==='string'?body.body.trim():'';
    if(title.length<3||title.length>160||detail.length<1||detail.length>5000)throw err(400,'INVALID_RULE','عنوان یا متن مقررات معتبر نیست');
    const now=stamp(),insert=await env.DB_V2.prepare('INSERT INTO rules(title,body,created_by,created_at,updated_at) VALUES(?,?,?,?,?)').bind(title,detail,user.id,now,now).run();
    return reply({ok:true,ruleId:insert.meta.last_row_id},201);
  }
  if(url.pathname==='/api/v2/resolutions'&&request.method==='GET'){
    const rows=await env.DB_V2.prepare('SELECT r.*,u.full_name AS responsible_name FROM resolutions r LEFT JOIN users u ON u.id=r.responsible_user_id ORDER BY r.meeting_date DESC,r.id DESC LIMIT 200').all();
    return reply({ok:true,resolutions:rows.results||[]});
  }
  if(url.pathname==='/api/v2/resolutions'&&request.method==='POST'){
    if(!roles.some(x=>['chair','board_member'].includes(x)))throw err(403,'BOARD_ROLE_REQUIRED','ثبت مصوبه فقط با رئیس یا عضو هیئت‌مدیره مجاز است');
    const body=await readJson(request,8192),title=typeof body.title==='string'?body.title.trim():'',detail=typeof body.body==='string'?body.body.trim():'',meetingDate=body.meetingDate||'';
    if(title.length<3||title.length>160||detail.length<1||detail.length>5000||!/^\d{4}-\d{2}-\d{2}$/.test(meetingDate))throw err(400,'INVALID_RESOLUTION','عنوان، متن یا تاریخ جلسه معتبر نیست');
    const responsible=body.responsibleUserId?await env.DB_V2.prepare("SELECT id FROM users WHERE id=? AND status='active'").bind(Number(body.responsibleUserId)).first():null;
    if(body.responsibleUserId&&!responsible)throw err(400,'INVALID_RESPONSIBLE','مسئول مصوبه معتبر نیست');
    const due=body.dueDate||null;if(due!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(due))throw err(400,'INVALID_DUE_DATE','مهلت مصوبه معتبر نیست');
    const now=stamp(),insert=await env.DB_V2.prepare('INSERT INTO resolutions(meeting_date,title,body,responsible_user_id,due_date,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').bind(meetingDate,title,detail,responsible?responsible.id:null,due,user.id,now,now).run();
    return reply({ok:true,resolutionId:insert.meta.last_row_id},201);
  }
  const resolutionMatch=url.pathname.match(/^\/api\/v2\/resolutions\/(\d+)$/);
  if(resolutionMatch&&request.method==='PATCH'){
    if(!roles.some(x=>['chair','board_member'].includes(x)))throw err(403,'BOARD_ROLE_REQUIRED','به‌روزرسانی مصوبه فقط با رئیس یا عضو هیئت‌مدیره مجاز است');
    const id=Number(resolutionMatch[1]),body=await readJson(request,4096),status=body.status;
    if(!['open','in_progress','done','cancelled'].includes(status))throw err(400,'INVALID_RESOLUTION_STATUS','وضعیت مصوبه معتبر نیست');
    const item=await env.DB_V2.prepare('SELECT id FROM resolutions WHERE id=?').bind(id).first();if(!item)throw err(404,'RESOLUTION_NOT_FOUND','مصوبه پیدا نشد');
    await env.DB_V2.prepare('UPDATE resolutions SET status=?,updated_at=? WHERE id=?').bind(status,stamp(),id).run();
    return reply({ok:true,resolutionId:id,status});
  }

  throw err(404, 'NOT_FOUND', 'مسیر پیدا نشد');
}
