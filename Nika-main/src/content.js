// اطلاعیه‌ها، درخواست‌ها، پیام‌ها و محتوای ساختمان (مقررات، مصوبات، رویدادها، اسناد)
import { R } from './router.js';
import { err, reply, readJson, str, optStr, int, jdate, audit } from './lib.js';
import { can } from './perms.js';
import { OFFICIAL_CALENDAR } from './holidays.js';
import { loadOfficialCalendar } from './calendar.js';
import { occurrencesBetween } from './jcal.js';

// ---------- اطلاعیه‌ها ----------
const NOTICE_KINDS = ['اطلاعیه', 'جلسه', 'عمومی', 'فوری'];
const AUDIENCES = ['all', 'owner', 'resident', 'staff'];
const ROLE_LABELS = {
  chair: 'رئیس هیأت‌مدیره', finance: 'مدیر مالی', board: 'عضو هیأت‌مدیره',
  executive: 'مدیر اجرایی', system_admin: 'مدیر سامانه', caretaker: 'سرایدار'
};
function roleSnapshot(user) {
  const roles = Array.isArray(user.roles) ? user.roles : [];
  const bothBaseRoles = roles.includes('owner') && roles.includes('resident');
  const baseRole = bothBaseRoles ? 'owner_resident' : roles.includes('owner') ? 'owner' : roles.includes('resident') ? 'resident' : null;
  const active = user.activeRole || baseRole || ['chair','finance','board','executive','system_admin','caretaker'].find(r => roles.includes(r)) || 'user';
  const role = ['owner','resident'].includes(active) && bothBaseRoles ? 'owner_resident' : active;
  const unit = user.unit_number ? ` واحد ${user.unit_number}` : '';
  const label = role === 'owner_resident' ? `مالک/ساکن${unit}`
    : role === 'owner' ? `مالک${unit}`
    : role === 'resident' ? `ساکن${unit}`
    : (ROLE_LABELS[role] || 'کاربر ساختمان');
  return { role, label, name: user.name || 'کاربر ساختمان' };
}
async function publicNotice(db, id) {
  return db.prepare("SELECT id,title,body,created_at,author_name,author_label,author_role FROM notices WHERE id=? AND audience='all' AND author_role IS NOT NULL AND deleted_at IS NULL").bind(id).first();
}
R('GET', '/api/public-messages', async c => {
  const limit = Math.min(Math.max(Number(c.url.searchParams.get('limit')) || 5, 1), 500);
  const r = await c.db.prepare(
    `SELECT n.id,n.title,n.body,n.created_at,
      COALESCE(n.author_name,'کاربر ساختمان') author_name,
      COALESCE(n.author_label,'کاربر ساختمان') author_label,
      (SELECT COUNT(*) FROM notice_comments cm WHERE cm.notice_id=n.id) comment_count,
      (SELECT COUNT(*) FROM notice_reactions nr WHERE nr.notice_id=n.id) reaction_count
     FROM notices n
     WHERE n.audience='all' AND n.author_role IS NOT NULL AND n.deleted_at IS NULL
     ORDER BY n.created_at DESC,n.rowid DESC LIMIT ?`).bind(limit).all();
  return reply({ messages: r.results });
});
R('POST', '/api/public-messages', { perm: 'messages.use' }, async c => {
  const x = await readJson(c.request), id = crypto.randomUUID();
  const title = str(x.title, { max: 120, field: 'عنوان پیام' });
  const body = str(x.body, { max: 2000, multiline: true, field: 'متن پیام' });
  const snap = roleSnapshot(c.user);
  await c.db.prepare("INSERT INTO notices(id,title,body,audience,kind,created_by,author_user_id,author_name,author_role,author_label) VALUES(?,?,?,'all','عمومی',?,?,?,?,?)")
    .bind(id,title,body,c.user.id,c.user.id,snap.name,snap.role,snap.label).run();
  await audit(c.db,c.user.id,'public_message.create','notice',id,{title},{actorRole:snap.role});
  return reply({ok:true,id},201);
});
R('GET', '/api/public-messages/:id/discussion', async c => {
  const message = await publicNotice(c.db, c.params.id);
  if (!message) throw err(404, 'NOT_FOUND', 'پیام عمومی پیدا نشد');
  const [comments, reactions, mine] = await Promise.all([
    c.db.prepare('SELECT id,author_name,author_label,actor_role,body,created_at FROM notice_comments WHERE notice_id=? ORDER BY created_at ASC,rowid ASC LIMIT 300').bind(message.id).all(),
    c.db.prepare('SELECT reaction,COUNT(*) count FROM notice_reactions WHERE notice_id=? GROUP BY reaction').bind(message.id).all(),
    c.db.prepare('SELECT reaction FROM notice_reactions WHERE notice_id=? AND user_id=?').bind(message.id,c.user.id).first()
  ]);
  return reply({ message, comments: comments.results, reactions: reactions.results, myReaction: mine?.reaction || null });
});
R('POST', '/api/public-messages/:id/comments', { perm: 'messages.use' }, async c => {
  const message = await publicNotice(c.db, c.params.id);
  if (!message) throw err(404, 'NOT_FOUND', 'پیام عمومی پیدا نشد');
  const x = await readJson(c.request), body = str(x.body, { max: 1000, multiline: true, field: 'دیدگاه' });
  const snap = roleSnapshot(c.user), id = crypto.randomUUID();
  await c.db.prepare('INSERT INTO notice_comments(id,notice_id,user_id,author_name,author_label,actor_role,body) VALUES(?,?,?,?,?,?,?)')
    .bind(id,message.id,c.user.id,snap.name,snap.label,snap.role,body).run();
  await audit(c.db,c.user.id,'public_message.comment.create','notice',message.id,{}, { actorRole: snap.role });
  return reply({ ok: true, id }, 201);
});
R('POST', '/api/public-messages/:id/reactions', { perm: 'messages.use' }, async c => {
  const message = await publicNotice(c.db, c.params.id);
  if (!message) throw err(404, 'NOT_FOUND', 'پیام عمومی پیدا نشد');
  const x = await readJson(c.request), allowed = ['like','heart','support','celebrate'];
  if (!allowed.includes(x.reaction)) throw err(400, 'INVALID_REACTION', 'واکنش انتخاب‌شده معتبر نیست');
  const old = await c.db.prepare('SELECT reaction FROM notice_reactions WHERE notice_id=? AND user_id=?').bind(message.id,c.user.id).first();
  if (old?.reaction === x.reaction) {
    await c.db.prepare('DELETE FROM notice_reactions WHERE notice_id=? AND user_id=?').bind(message.id,c.user.id).run();
    return reply({ ok: true, myReaction: null });
  }
  await c.db.prepare(`INSERT INTO notice_reactions(id,notice_id,user_id,reaction) VALUES(?,?,?,?)
    ON CONFLICT(notice_id,user_id) DO UPDATE SET reaction=excluded.reaction,updated_at=CURRENT_TIMESTAMP`)
    .bind(crypto.randomUUID(),message.id,c.user.id,x.reaction).run();
  return reply({ ok: true, myReaction: x.reaction });
});

R('DELETE', '/api/public-messages/:id', { perm: 'public.messages.delete' }, async c => {
  if (c.user.activeRole !== 'chair' || !c.user.roles.includes('chair')) {
    throw err(403, 'FORBIDDEN', 'حذف پیام عمومی فقط در فضای کاری رئیس هیأت‌مدیره مجاز است');
  }
  const x = await readJson(c.request);
  const reason = str(x.reason, { max: 500, field: 'دلیل حذف' });
  const message = await publicNotice(c.db, c.params.id);
  if (!message) throw err(404, 'NOT_FOUND', 'پیام عمومی پیدا نشد یا قبلاً حذف شده است');
  await c.db.prepare('UPDATE notices SET deleted_at=CURRENT_TIMESTAMP,deleted_by=?,delete_reason=? WHERE id=? AND deleted_at IS NULL')
    .bind(c.user.id,reason,message.id).run();
  await audit(c.db,c.user.id,'public_message.delete','notice',message.id,{reason},{actorRole:'chair'});
  return reply({ok:true});
});
R('GET', '/api/notices', async c => {
  const limit = Math.min(Math.max(Number(c.url.searchParams.get('limit')) || 100, 1), 100);
  // مخاطب بر اساس «نقش‌ها» تعیین می‌شود نه نوع حساب: حساب «مالک و ساکن» اطلاعیه‌ی هر دو گروه را می‌بیند
  // و ساکنی که عضو هیئت‌مدیره هم هست اطلاعیه‌ی مدیران را هم می‌بیند. حساب مدیر/کارکنان همه‌چیز را می‌بیند.
  const aud = new Set(['all']);
  for (const r of c.user.roles) if (r === 'owner' || r === 'resident') aud.add(r);
  const seeAll = c.user.account_type === 'staff';
  if (seeAll || c.user.roles.some(r => !['owner', 'resident'].includes(r))) aud.add('staff');
  const list = [...aud];
  const r = await c.db.prepare(
    `SELECT id,title,body,audience,kind,created_at FROM notices WHERE deleted_at IS NULL AND (?=1 OR audience IN (${list.map(() => '?').join(',')})) ORDER BY created_at DESC,rowid DESC LIMIT ?`).bind(seeAll ? 1 : 0, ...list, limit).all();
  return reply({ notices: r.results });
});
R('POST', '/api/notices', { perm: 'notices.manage' }, async c => {
  const x = await readJson(c.request), id = crypto.randomUUID();
  const audience = x.audience ?? 'all', kind = x.kind ?? 'اطلاعیه';
  if (!AUDIENCES.includes(audience) || !NOTICE_KINDS.includes(kind)) throw err(400, 'INVALID_INPUT', 'مخاطب یا نوع اطلاعیه نامعتبر است');
  await c.db.prepare('INSERT INTO notices(id,title,body,audience,kind,created_by) VALUES(?,?,?,?,?,?)')
    .bind(id, str(x.title, { max: 120, field: 'عنوان' }), str(x.body, { max: 2000, multiline: true, field: 'متن' }), audience, kind, c.user.id).run();
  await audit(c.db, c.user.id, 'notice.create', 'notice', id, {}, { ...(c.user.activeRole ? { actorRole: c.user.activeRole } : {}) });
  return reply({ ok: true, id }, 201);
});
R('DELETE', '/api/notices/:id', { perm: 'notices.manage' }, async c => {
  const r = await c.db.prepare('DELETE FROM notices WHERE id=?').bind(c.params.id).run();
  if (!r.meta.changes) throw err(404, 'NOT_FOUND', 'اطلاعیه پیدا نشد');
  await audit(c.db, c.user.id, 'notice.delete', 'notice', c.params.id, {}, { ...(c.user.activeRole ? { actorRole: c.user.activeRole } : {}) });
  return reply({ ok: true });
});

// ---------- درخواست‌ها ----------
const REQ_KINDS = ['request', 'idea', 'issue'];
const REQ_STATUS = ['new', 'in_progress', 'resolved', 'rejected'];
const REQ_CATEGORIES = ['عمومی', 'تأسیسات و تعمیرات', 'نظافت', 'امنیت', 'مالی', 'سایر'];

R('GET', '/api/requests', async c => {
  const all = c.url.searchParams.get('scope') === 'all';
  if (all && !can(c.user, 'requests.manage')) throw err(403, 'FORBIDDEN', 'دسترسی کافی ندارید');
  const st = c.url.searchParams.get('status');
  const where = [], vals = [];
  if (!all) { where.push('r.user_id=?'); vals.push(c.user.id); }
  if (st) { where.push('r.status=?'); vals.push(st); }
  const r = await c.db.prepare(
    `SELECT r.id,r.title,r.body,r.category,r.kind,r.status,r.response,r.board_requested,r.created_at,r.updated_at,u.name user_name,n.unit_number
     FROM requests r JOIN users u ON u.id=r.user_id LEFT JOIN units n ON n.id=u.unit_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.created_at DESC,r.rowid DESC LIMIT 300`).bind(...vals).all();
  return reply({ requests: r.results });
});
R('POST', '/api/requests', { perm: 'requests.create' }, async c => {
  const x = await readJson(c.request), id = crypto.randomUUID();
  const kind = x.kind ?? 'request', category = x.category ?? 'عمومی';
  if (!REQ_KINDS.includes(kind) || !REQ_CATEGORIES.includes(category)) throw err(400, 'INVALID_INPUT', 'نوع یا دسته‌بندی نامعتبر است');
  const snap = roleSnapshot(c.user);
  await c.db.prepare('INSERT INTO requests(id,user_id,title,body,category,kind,board_requested,author_name,author_role,author_label) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .bind(id, c.user.id, str(x.title, { max: 120, field: 'موضوع' }), str(x.body, { max: 2000, multiline: true, field: 'شرح' }), category, kind, x.boardRequested === true ? 1 : 0, snap.name, snap.role, snap.label).run();
  await audit(c.db, c.user.id, 'request.create', 'request', id, { kind, category }, { ...(c.user.activeRole ? { actorRole: c.user.activeRole } : {}) });
  return reply({ ok: true, id }, 201);
});
R('PATCH', '/api/requests/:id', { perm: 'requests.manage' }, async c => {
  const x = await readJson(c.request);
  const r = await c.db.prepare('SELECT id,user_id,title,status,response FROM requests WHERE id=?').bind(c.params.id).first();
  if (!r) throw err(404, 'NOT_FOUND', 'درخواست پیدا نشد');
  const status = x.status ?? r.status;
  if (!REQ_STATUS.includes(status)) throw err(400, 'INVALID_STATUS', 'وضعیت نامعتبر است');
  const response = 'response' in x ? optStr(x.response, { max: 1000, multiline: true, field: 'پاسخ' }) : r.response;
  const stmts = [c.db.prepare('UPDATE requests SET status=?,response=?,assigned_to=COALESCE(assigned_to,?),updated_at=CURRENT_TIMESTAMP WHERE id=?').bind(status, response, c.user.id, r.id)];
  if (response && response !== r.response) {
    stmts.push(c.db.prepare('INSERT INTO messages(id,sender_id,recipient_id,title,body) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(), c.user.id, r.user_id, `پاسخ به درخواست: ${r.title}`.slice(0, 120), response));
  }
  await c.db.batch(stmts);
  await audit(c.db, c.user.id, 'request.update', 'request', r.id, { status }, { ...(c.user.activeRole ? { actorRole: c.user.activeRole } : {}) });
  return reply({ ok: true });
});
// ---------- پیام‌های خصوصی و گفت‌وگوهای هدفمند ----------
const MESSAGE_RECIPIENT_ROLES = {
  executive: ['executive'],
  chair: ['chair'],
  board: ['chair','finance','board']
};
const MESSAGE_RECIPIENT_LABELS = { executive: 'مدیر اجرایی', chair: 'رئیس هیأت‌مدیره', board: 'هیأت‌مدیره' };
const canReceiveMessageRole = (user, target) => !!MESSAGE_RECIPIENT_ROLES[target]?.some(role => user.roles?.includes(role));
const canAccessMessageRoot = (user, root) => root.sender_id === user.id || root.recipient_id === user.id ||
  (!!root.recipient_role && canReceiveMessageRole(user, root.recipient_role)) ||
  (!root.recipient_id && !root.recipient_role && can(user, 'messages.manage'));
R('GET', '/api/messages', { perm: 'messages.use' }, async c => {
  const box = c.url.searchParams.get('box') === 'sent' ? 'sent' : 'inbox', mgr = can(c.user, 'messages.manage') ? 1 : 0;
  const groupRoles = Object.keys(MESSAGE_RECIPIENT_ROLES).filter(role => canReceiveMessageRole(c.user, role));
  const unreadGroupClause = groupRoles.length ? ` OR x.recipient_role IN (${groupRoles.map(() => '?').join(',')})` : '';
  const cols = `m.*,su.name sender_name,sn.unit_number sender_unit,ru.name recipient_name,
    CASE m.recipient_role WHEN 'executive' THEN 'مدیر اجرایی' WHEN 'chair' THEN 'رئیس هیأت‌مدیره' WHEN 'board' THEN 'هیأت‌مدیره' ELSE NULL END recipient_label,
    (SELECT COUNT(*) FROM messages x WHERE COALESCE(x.thread_id,x.id)=m.id AND x.read_at IS NULL AND x.sender_id<>?
      AND NOT EXISTS (SELECT 1 FROM message_reads mr WHERE mr.message_id=x.id AND mr.user_id=?)
      AND (x.recipient_id=? OR (x.recipient_id IS NULL AND x.recipient_role IS NULL AND ?=1)${unreadGroupClause})) unread_count`;
  const from = 'FROM messages m JOIN users su ON su.id=m.sender_id LEFT JOIN units sn ON sn.id=su.unit_id LEFT JOIN users ru ON ru.id=m.recipient_id';
  let query, args;
  if (box === 'sent') {
    query = `SELECT ${cols} ${from} WHERE COALESCE(m.thread_id,m.id)=m.id
      AND EXISTS (SELECT 1 FROM messages x WHERE COALESCE(x.thread_id,x.id)=m.id AND x.sender_id=?)
      ORDER BY m.created_at DESC,m.rowid DESC LIMIT 200`;
    args = [c.user.id,c.user.id,c.user.id,mgr,...groupRoles,c.user.id];
  } else {
    const groupClause = groupRoles.length ? ` OR x.recipient_role IN (${groupRoles.map(() => '?').join(',')})` : '';
    query = `SELECT ${cols} ${from} WHERE COALESCE(m.thread_id,m.id)=m.id
      AND EXISTS (SELECT 1 FROM messages x WHERE COALESCE(x.thread_id,x.id)=m.id AND x.sender_id<>?
        AND (x.recipient_id=? OR (x.recipient_id IS NULL AND x.recipient_role IS NULL AND ?=1)${groupClause}))
      ORDER BY m.created_at DESC,m.rowid DESC LIMIT 200`;
    args = [c.user.id,c.user.id,c.user.id,mgr,...groupRoles,c.user.id,c.user.id,mgr,...groupRoles];
  }
  const r = await c.db.prepare(query).bind(...args).all();
  return reply({ box, messages: r.results });
});
R('POST', '/api/messages', { perm: 'messages.use' }, async c => {
  const x = await readJson(c.request), id = crypto.randomUUID();
  let recipient = null, recipientRole = null;
  if (x.recipientRole != null && x.recipientRole !== '') {
    recipientRole = String(x.recipientRole);
    if (!Object.prototype.hasOwnProperty.call(MESSAGE_RECIPIENT_ROLES, recipientRole)) throw err(400, 'INVALID_RECIPIENT', 'مخاطب پیام خصوصی معتبر نیست');
  }
  if (x.recipientId) {
    if (!can(c.user, 'messages.manage') || recipientRole) throw err(403, 'FORBIDDEN', 'ارسال مستقیم فقط برای مدیریت و بدون انتخاب گروه مخاطب مجاز است');
    if (!await c.db.prepare('SELECT id FROM users WHERE id=? AND active=1').bind(String(x.recipientId)).first()) throw err(404, 'NOT_FOUND', 'گیرنده پیدا نشد');
    recipient = String(x.recipientId);
  }
  const snap = roleSnapshot(c.user);
  await c.db.prepare('INSERT INTO messages(id,thread_id,sender_id,recipient_id,recipient_role,sender_role,sender_label,title,body) VALUES(?,?,?,?,?,?,?,?,?)')
    .bind(id,id,c.user.id,recipient,recipientRole,snap.role,snap.label,str(x.title,{max:120,field:'عنوان'}),str(x.body,{max:2000,multiline:true,field:'متن پیام'})).run();
  await audit(c.db,c.user.id,'message.create','message',id,{recipientRole:recipientRole || null},{actorRole:snap.role});
  return reply({ ok:true,id },201);
});
R('GET', '/api/messages/:id/thread', { perm: 'messages.use' }, async c => {
  let root = await c.db.prepare('SELECT * FROM messages WHERE id=?').bind(c.params.id).first();
  if (!root) throw err(404,'NOT_FOUND','گفت‌وگو پیدا نشد');
  if (root.thread_id && root.thread_id !== root.id) root = await c.db.prepare('SELECT * FROM messages WHERE id=?').bind(root.thread_id).first() || root;
  if (!canAccessMessageRoot(c.user,root)) throw err(404,'NOT_FOUND','گفت‌وگو پیدا نشد');
  const messages = await c.db.prepare(`SELECT m.*,u.name sender_name,n.unit_number sender_unit
    FROM messages m JOIN users u ON u.id=m.sender_id LEFT JOIN units n ON n.id=u.unit_id
    WHERE COALESCE(m.thread_id,m.id)=? ORDER BY m.created_at ASC,m.rowid ASC LIMIT 300`).bind(root.id).all();
  return reply({ threadId:root.id, messages:messages.results });
});
R('POST', '/api/messages/:id/replies', { perm: 'messages.use' }, async c => {
  const rootRow = await c.db.prepare('SELECT * FROM messages WHERE id=?').bind(c.params.id).first();
  if (!rootRow) throw err(404,'NOT_FOUND','گفت‌وگو پیدا نشد');
  const root = rootRow.thread_id && rootRow.thread_id !== rootRow.id
    ? (await c.db.prepare('SELECT * FROM messages WHERE id=?').bind(rootRow.thread_id).first() || rootRow) : rootRow;
  if (!canAccessMessageRoot(c.user,root)) throw err(404,'NOT_FOUND','گفت‌وگو پیدا نشد');
  const x = await readJson(c.request), body = str(x.body,{max:2000,multiline:true,field:'متن پاسخ'}), snap = roleSnapshot(c.user), id = crypto.randomUUID();
  const replyingAsSender = root.sender_id === c.user.id;
  const recipientId = replyingAsSender ? root.recipient_id : root.sender_id;
  const recipientRole = replyingAsSender ? root.recipient_role : null;
  await c.db.prepare('INSERT INTO messages(id,thread_id,sender_id,recipient_id,recipient_role,sender_role,sender_label,title,body) VALUES(?,?,?,?,?,?,?,?,?)')
    .bind(id,root.id,c.user.id,recipientId,recipientRole,snap.role,snap.label,root.title,body).run();
  await audit(c.db,c.user.id,'message.reply','message',root.id,{}, {actorRole:snap.role});
  return reply({ok:true,id,threadId:root.id},201);
});
R('POST', '/api/messages/:id/read', { perm: 'messages.use' }, async c => {
  let root = await c.db.prepare('SELECT * FROM messages WHERE id=?').bind(c.params.id).first();
  if (!root) throw err(404,'NOT_FOUND','پیام پیدا نشد');
  if (root.thread_id && root.thread_id !== root.id) root = await c.db.prepare('SELECT * FROM messages WHERE id=?').bind(root.thread_id).first() || root;
  if (!canAccessMessageRoot(c.user,root)) throw err(404,'NOT_FOUND','پیام پیدا نشد');
  const groupRoles = Object.keys(MESSAGE_RECIPIENT_ROLES).filter(role => canReceiveMessageRole(c.user,role));
  const groupClause = groupRoles.length ? ` OR recipient_role IN (${groupRoles.map(() => '?').join(',')})` : '';
  const result = await c.db.prepare(`INSERT OR IGNORE INTO message_reads(message_id,user_id)
    SELECT id,? FROM messages
    WHERE COALESCE(thread_id,id)=? AND sender_id<>?
      AND (recipient_id=? OR (recipient_id IS NULL AND recipient_role IS NULL AND ?=1)${groupClause})`)
    .bind(c.user.id,root.id,c.user.id,c.user.id,can(c.user,'messages.manage')?1:0,...groupRoles).run();
  if (!result.meta.changes) throw err(404,'NOT_FOUND','پیام خواندنی پیدا نشد');
  return reply({ ok: true });
});
// ---------- محتوای ساختمان: CRUD عمومی ----------
const shortTime = v => { const s = String(v ?? '').trim(); if (!s) return null; const t = s.replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)); if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw err(400, 'INVALID_TIME', 'ساعت باید به شکل ۱۸:۳۰ باشد'); return t; };
const httpsUrl = v => { const s = String(v ?? '').trim(); try { const u = new URL(s); if (u.protocol !== 'https:' || s.length > 500) throw 0; return u.href; } catch { throw err(400, 'INVALID_URL', 'نشانی باید با https شروع شود'); } };
R('GET','/api/events',async c=>{
  const month=c.url.searchParams.get('month');
  if(!month||!/^1[34]\d{2}-\d{2}$/.test(month)) throw err(400,'INVALID_MONTH','ماه نامعتبر است');
  const [yy,mm]=month.split('-').map(Number),first=month+'-01',next=mm===12?String(yy+1)+'-01':String(yy)+'-'+String(mm+1).padStart(2,'0');
  const end=next+'-01';
  const rows=await c.db.prepare("SELECT * FROM events WHERE event_date<? AND (recurrence='none' OR recurrence_until IS NULL OR recurrence_until>=?) ORDER BY event_date,event_time").bind(end,first).all();
  // همه‌ی استثناهای نوبت‌ها با یک Query (نه یک Query برای هر نوبت)
  const ovRows=rows.results.length?await c.db.prepare(`SELECT * FROM event_occurrences WHERE event_id IN (${rows.results.map(()=>'?').join(',')})`).bind(...rows.results.map(e=>e.id)).all():{results:[]};
  const overrides=new Map(ovRows.results.map(o=>[o.event_id+'|'+o.occurrence_date,o]));
  const out=[];
  for(const e of rows.results){
    for(const date of occurrencesBetween(e.event_date,e.recurrence,e.recurrence_until,first,end)){
      const ov=overrides.get(e.id+'|'+date),displayDate=ov?.event_date||date;
      if(!ov?.cancelled && displayDate>=first && displayDate<end) out.push({...e,id:e.id,series_event_date:e.event_date,series_event_time:e.event_time,series_title:e.title,series_body:e.body,series_recurrence_until:e.recurrence_until,occurrence_date:date,event_date:displayDate,event_time:ov?.event_time??e.event_time,title:ov?.title||e.title,body:ov?.body??e.body,recurrence_date:date,occurrence_id:ov?.id||null});
    }
  }
  const moved=await c.db.prepare("SELECT e.*,o.occurrence_date,o.event_date occurrence_display_date,o.event_time occurrence_time,o.title occurrence_title,o.body occurrence_body,o.id occurrence_id,o.cancelled FROM event_occurrences o JOIN events e ON e.id=o.event_id WHERE o.event_date>=? AND o.event_date<? AND o.cancelled=0").bind(first,end).all();
  for(const o of moved.results){
    if(out.some(x=>x.id===o.id&&x.recurrence_date===o.occurrence_date))continue;
    out.push({...o,series_event_date:o.event_date,series_event_time:o.event_time,series_title:o.title,series_body:o.body,series_recurrence_until:o.recurrence_until,event_date:o.occurrence_display_date,event_time:o.occurrence_time??o.event_time,title:o.occurrence_title||o.title,body:o.occurrence_body??o.body,recurrence_date:o.occurrence_date});
  }
  const cachedCalendar=await loadOfficialCalendar(c.db,yy);
  const calendarSource=cachedCalendar||(yy===1405?OFFICIAL_CALENDAR.map((h,index)=>({id:'holiday:'+h.date+':fallback-'+index,title:h.title,event_date:h.date,event_time:null,body:h.official?'تعطیل رسمی':'مناسبت تقویم رسمی',recurrence:'none',recurrence_date:h.date,isHoliday:h.official,isOfficialHoliday:h.official,isOccasion:!h.official,calendarType:h.official?'holiday':'occasion'})):[]);
  const calendarItems=calendarSource.filter(h=>h.event_date>=first&&h.event_date<end);
  return reply({items:[...out,...calendarItems].sort((a,b)=>a.event_date.localeCompare(b.event_date)||String(a.event_time||'').localeCompare(String(b.event_time||'')))});
});
R('PATCH','/api/events/:id/occurrences/:date',{perm:'events.manage'},async c=>{
  const e=await c.db.prepare('SELECT id FROM events WHERE id=?').bind(c.params.id).first();if(!e)throw err(404,'NOT_FOUND','رویداد پیدا نشد');
  const original=jdate(c.params.date,'-'),x=await readJson(c.request),actual=jdate(x.event_date,'-');
  const old=await c.db.prepare('SELECT id FROM event_occurrences WHERE event_id=? AND occurrence_date=?').bind(e.id,original).first();
  const id=old?.id||crypto.randomUUID();
  await c.db.prepare('INSERT INTO event_occurrences(id,event_id,occurrence_date,event_date,event_time,title,body,cancelled,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,0,?,CURRENT_TIMESTAMP) ON CONFLICT(event_id,occurrence_date) DO UPDATE SET event_date=excluded.event_date,event_time=excluded.event_time,title=excluded.title,body=excluded.body,cancelled=0,updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP')
   .bind(id,e.id,original,actual,x.event_time==null?null:shortTime(x.event_time),x.title==null?null:optStr(x.title,{max:120,field:'عنوان'}),x.body==null?null:optStr(x.body,{max:1000,multiline:true,field:'توضیحات'}),c.user.id).run();
  await audit(c.db, c.user.id, 'event.occurrence.update', 'event', e.id, {occurrence:original,eventDate:actual}, { ...(c.user.activeRole ? { actorRole: c.user.activeRole } : {}) });return reply({ok:true});
});
R('DELETE','/api/events/:id/occurrences/:date',{perm:'events.manage'},async c=>{
  const e=await c.db.prepare('SELECT id FROM events WHERE id=?').bind(c.params.id).first();if(!e)throw err(404,'NOT_FOUND','رویداد پیدا نشد');
  const date=jdate(c.params.date,'-');
  await c.db.prepare("INSERT INTO event_occurrences(id,event_id,occurrence_date,event_date,cancelled,updated_by,updated_at) VALUES(?,?,?,?,1,?,CURRENT_TIMESTAMP) ON CONFLICT(event_id,occurrence_date) DO UPDATE SET cancelled=1,updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP")
   .bind(crypto.randomUUID(),e.id,date,date,c.user.id).run();
  await audit(c.db, c.user.id, 'event.occurrence.delete', 'event', e.id, {occurrence:date}, { ...(c.user.activeRole ? { actorRole: c.user.activeRole } : {}) });return reply({ok:true});
});
const CONTENT = {
  rules: { perm: 'rules.manage', order: 'sort_order ASC,created_at ASC', parse: x => ({ title: str(x.title, { max: 120, field: 'عنوان' }), body: str(x.body, { max: 2000, multiline: true, field: 'متن' }), sort_order: x.sort_order == null || x.sort_order === '' ? 0 : int(x.sort_order, { min: 0, max: 9999 }) }) },
  resolutions: { perm: 'resolutions.manage', order: 'decided_on DESC,created_at DESC', parse: x => ({ title: str(x.title, { max: 120, field: 'عنوان' }), body: str(x.body, { max: 2000, multiline: true, field: 'متن' }), decided_on: jdate(x.decided_on, '/') }) },
  events: { perm: 'events.manage', order: 'event_date ASC,event_time ASC', parse: x => { const recurrence=x.recurrence??'none'; if(!['none','weekly','monthly','yearly'].includes(recurrence)) throw err(400,'INVALID_RECURRENCE','تکرار رویداد نامعتبر است'); const recurrenceUntil=x.recurrenceUntil?jdate(x.recurrenceUntil,'-'):null; const eventDate=jdate(x.event_date,'-'); if(recurrenceUntil&&recurrenceUntil<eventDate) throw err(400,'INVALID_RECURRENCE_END','پایان تکرار نمی‌تواند قبل از شروع باشد'); return {title:str(x.title,{max:120,field:'عنوان'}),body:optStr(x.body,{max:1000,multiline:true,field:'توضیحات'}),event_date:eventDate,event_time:shortTime(x.event_time),recurrence,recurrence_until:recurrenceUntil}; } },
  documents: { perm: 'documents.manage', order: 'created_at DESC', parse: x => ({ title: str(x.title, { max: 120, field: 'عنوان' }), description: optStr(x.description, { max: 300, field: 'توضیحات' }), url: httpsUrl(x.url) }) }
};
for (const [name, def] of Object.entries(CONTENT)) {
  R('GET', `/api/${name}`, async c => {
    const month = c.url.searchParams.get('month');
    const filter = name === 'events' && month && /^1[34]\d{2}-\d{2}$/.test(month) ? 'WHERE event_date LIKE ?' : '';
    const st = c.db.prepare(`SELECT * FROM ${name} ${filter} ORDER BY ${def.order} LIMIT 500`);
    const r = await (filter ? st.bind(month + '-%') : st).all();
    return reply({ items: r.results });
  });
  R('POST', `/api/${name}`, { perm: def.perm }, async c => {
    const f = def.parse(await readJson(c.request)), id = crypto.randomUUID(), keys = Object.keys(f);
    await c.db.prepare(`INSERT INTO ${name}(id,${keys.join(',')},created_by) VALUES(?,${keys.map(() => '?').join(',')},?)`).bind(id, ...keys.map(k => f[k]), c.user.id).run();
    await audit(c.db, c.user.id, `${name}.create`, name, id, {}, { ...(c.user.activeRole ? { actorRole: c.user.activeRole } : {}) });
    return reply({ ok: true, id }, 201);
  });
  R('PUT', `/api/${name}/:id`, { perm: def.perm }, async c => {
    const f = def.parse(await readJson(c.request)), keys = Object.keys(f);
    const previous = name === 'events' ? await c.db.prepare('SELECT event_date,recurrence,recurrence_until FROM events WHERE id=?').bind(c.params.id).first() : null;
    const r = await c.db.prepare(`UPDATE ${name} SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`).bind(...keys.map(k => f[k]), c.params.id).run();
    if (!r.meta.changes) throw err(404, 'NOT_FOUND', 'مورد پیدا نشد');
    if (name === 'events' && previous && (previous.event_date !== f.event_date || previous.recurrence !== f.recurrence || previous.recurrence_until !== f.recurrence_until)) await c.db.prepare('DELETE FROM event_occurrences WHERE event_id=?').bind(c.params.id).run();
    await audit(c.db, c.user.id, `${name}.update`, name, c.params.id, {}, { ...(c.user.activeRole ? { actorRole: c.user.activeRole } : {}) });
    return reply({ ok: true });
  });
  R('DELETE', `/api/${name}/:id`, { perm: def.perm }, async c => {
    const r = await c.db.prepare(`DELETE FROM ${name} WHERE id=?`).bind(c.params.id).run();
    if (!r.meta.changes) throw err(404, 'NOT_FOUND', 'مورد پیدا نشد');
    await audit(c.db, c.user.id, `${name}.delete`, name, c.params.id, {}, { ...(c.user.activeRole ? { actorRole: c.user.activeRole } : {}) });
    return reply({ ok: true });
  });
}
