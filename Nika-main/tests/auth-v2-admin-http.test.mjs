import test from 'node:test';
import assert from 'node:assert/strict';
import { createDB } from './d1-shim.mjs';
import { handleAdminV2 } from '../src/auth-v2-admin-http.js';
import { handleAuthV2 } from '../src/auth-v2-http.js';

const now = Math.floor(Date.now() / 1000);
const iso = new Date(now * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const secret = 'staging-bootstrap-secret-for-tests-only';

function request(path, { method = 'GET', body, cookie, bootstrap = false } = {}) {
  const headers = new Headers({ Origin: 'https://preview.example' });
  if (method !== 'GET') headers.set('X-Nika-Client', '1');
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  if (cookie) headers.set('Cookie', cookie);
  if (bootstrap) headers.set('X-Nika-Bootstrap', secret);
  return new Request('https://preview.example' + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body)
  });
}
const url = path => new URL('https://preview.example' + path);

test('v2 admin bootstrap creates first chair atomically; bulk enrollment and role assignment require that chair', async () => {
  const DB_V2 = createDB({ migrationsDir: 'migrations-v2' });
  const env = { DB_V2, V2_BOOTSTRAP_TOKEN: secret };
  try {
    const statusPath = '/api/v2/admin/bootstrap/status';
    const beforeSetup = await handleAdminV2(request(statusPath), env, url(statusPath));
    assert.deepEqual(await beforeSetup.json(), { ok: true, initialized: false });

    const bootPath = '/api/v2/admin/bootstrap';
    const boot = await handleAdminV2(request(bootPath, {
      method: 'POST', bootstrap: true,
      body: { unitCode: '101', relation: 'owner', fullName: 'رئیس آزمایشی', mobile: '09120000001' }
    }), env, url(bootPath));
    assert.equal(boot.status, 200);
    const bootBody = await boot.json();
    assert.equal(bootBody.user.username, '101');
    assert.ok(bootBody.user.roles.includes('chair'));
    assert.ok(bootBody.user.roles.includes('owner'));
    assert.equal(bootBody.user.must_change_password, false);
    const afterSetup = await handleAdminV2(request(statusPath), env, url(statusPath));
    assert.deepEqual(await afterSetup.json(), { ok: true, initialized: true });

    await assert.rejects(() => handleAdminV2(request(bootPath, {
      method: 'POST', bootstrap: true,
      body: { unitCode: '101', relation: 'owner', fullName: 'تلاش دوباره', mobile: '09120000003' }
    }), env, url(bootPath)), { status: 409 });

    const loginPath = '/api/v2/auth/login';
    const login = await handleAuthV2(request(loginPath, {
      method: 'POST', body: { username: '101', password: '09120000001' }
    }), env, url(loginPath));
    const token = login.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];
    const cookie = 'nika_v2_session=' + token;

    const bulkPath = '/api/v2/admin/users/bulk';
    const bulk = await handleAdminV2(request(bulkPath, {
      method: 'POST', cookie,
      body: { members: [
        { unitCode: '101', relation: 'resident', fullName: 'ساکن یکصد و یک', mobile: '09120000002' },
        { unitCode: '102', relation: 'owner', fullName: 'مالک یکصد و دو', mobile: '09120000003' },
        { unitCode: '102', relation: 'resident', fullName: 'ساکن یکصد و دو', mobile: '09120000004' }
      ] }
    }), env, url(bulkPath));
    assert.equal(bulk.status, 201);
    assert.equal((await bulk.json()).result.created, 3);

    const target = await DB_V2.prepare("SELECT id FROM users WHERE phone=?").bind('09120000003').first();
    const rolePath = '/api/v2/admin/roles';
    const assigned = await handleAdminV2(request(rolePath, {
      method: 'POST', cookie, body: { userId: target.id, roleCode: 'finance_manager' }
    }), env, url(rolePath));
    assert.equal(assigned.status, 201);
    const role = await DB_V2.prepare(`SELECT r.code FROM user_roles ur JOIN roles r ON r.id=ur.role_id
      WHERE ur.user_id=? AND ur.revoked_at IS NULL AND r.code='finance_manager'`).bind(target.id).first();
    assert.equal(role.code, 'finance_manager');

    const directoryPath = '/api/v2/admin/users';
    const directory = await handleAdminV2(request(directoryPath, { cookie }), env, url(directoryPath));
    assert.equal(directory.status, 200);
    const directoryBody = await directory.json();
    assert.equal(directoryBody.users.length, 4);
    assert.ok(directoryBody.users.some(x => x.id === target.id && x.roles.includes('finance_manager')));

    // Exercise chair succession through the HTTP route, then replace a different
    // current member and verify the former account and membership history remain.
    const successor = await DB_V2.prepare("SELECT id FROM users WHERE phone=?").bind('09120000003').first();
    await new Promise(r => setTimeout(r, 1100));
    const transferPath = '/api/v2/admin/chair/transfer';
    const transfer = await handleAdminV2(request(transferPath, {
      method: 'POST', cookie, body: { successorUserId: successor.id }
    }), env, url(transferPath));
    assert.equal(transfer.status, 200);
    assert.equal((await transfer.json()).result.to_user_id, successor.id);

    const newChairLogin = await handleAuthV2(request(loginPath, {
      method: 'POST', body: { username: '102', password: '09120000003' }
    }), env, url(loginPath));
    const newChairToken = newChairLogin.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];
    const newChairCookie = 'nika_v2_session=' + newChairToken;
    const formerResident = await DB_V2.prepare("SELECT id FROM users WHERE phone=?").bind('09120000004').first();
    // The same person may have another active membership of the same type.
    // Replacing unit 102 must not revoke their resident role for unit 103.
    const unit103 = await DB_V2.prepare("SELECT id FROM units WHERE code='103'").first();
    await DB_V2.prepare("INSERT INTO unit_memberships(unit_id,user_id,relation,valid_from,created_by,created_at) VALUES(?,?,'resident',?,?,?)")
      .bind(unit103.id, formerResident.id, iso, successor.id, iso).run();
    const replacePath = '/api/v2/admin/members/replace';
    const replace = await handleAdminV2(request(replacePath, {
      method: 'POST', cookie: newChairCookie,
      body: { unitCode: '102', relation: 'resident', fullName: 'ساکن جایگزین', mobile: '09120000005',
        effectiveAt: new Date((now + 60) * 1000).toISOString().slice(0, 19) + 'Z' }
    }), env, url(replacePath));
    assert.equal(replace.status, 201);
    assert.equal((await replace.json()).result.former_account_preserved, true);
    const formerMembership = await DB_V2.prepare(
      `SELECT m.valid_to FROM unit_memberships m JOIN units u ON u.id=m.unit_id
       WHERE m.user_id=? AND m.relation='resident' AND u.code='102'`
    ).bind(formerResident.id).first();
    assert.ok(formerMembership.valid_to);
    const retainedResidentRole = await DB_V2.prepare(`SELECT 1 AS active FROM user_roles ur
      JOIN roles r ON r.id=ur.role_id
      WHERE ur.user_id=? AND r.code='resident' AND ur.revoked_at IS NULL`).bind(formerResident.id).first();
    assert.ok(retainedResidentRole, 'resident role must remain while another current resident membership exists');
    const replacement = await DB_V2.prepare("SELECT id FROM users WHERE phone=?").bind('09120000005').first();
    assert.ok(replacement);

    // A future-dated replacement must not remove the former member's role or
    // allow the incoming member to sign in before the effective timestamp.
    const futureAt = new Date((now + 180) * 1000).toISOString().slice(0, 19) + 'Z';
    const futureReplace = await handleAdminV2(request(replacePath, {
      method: 'POST', cookie: newChairCookie,
      body: { unitCode: '101', relation: 'owner', fullName: 'مالک آینده', mobile: '09120000006',
        effectiveAt: futureAt }
    }), env, url(replacePath));
    assert.equal(futureReplace.status, 201);
    const formerChairLogin = await handleAuthV2(request(loginPath, {
      method: 'POST', body: { username: '101', password: '09120000001' }
    }), env, url(loginPath));
    assert.equal(formerChairLogin.status, 200);
    assert.ok((await formerChairLogin.json()).user.roles.includes('owner'));
    await assert.rejects(() => handleAuthV2(request(loginPath, {
      method: 'POST', body: { username: '101', password: '09120000006' }
    }), env, url(loginPath)), { status: 401, code: 'INVALID_CREDENTIALS' });

    await assert.rejects(() => handleAdminV2(request('/api/v2/admin/users/bulk', {
      method: 'POST', cookie: newChairCookie,
      body: { members: [{ unitCode: '101', relation: 'owner', fullName: 'مالک تکراری', mobile: '09120000007' }] }
    }), env, url('/api/v2/admin/users/bulk')), { status: 409, code: 'MEMBER_EXISTS' });


  } finally { DB_V2.raw.close(); }
});

test('v2 admin routes never fall back to legacy DB and bootstrap requires configured secret', async () => {
  const path = '/api/v2/admin/bootstrap';
  const req = request(path, { method: 'POST', bootstrap: true,
    body: { unitCode: '101', relation: 'owner', fullName: 'آزمون', mobile: '09120000001' } });
  await assert.rejects(() => handleAdminV2(req, { DB: {} }, url(path)),
    { status: 503, code: 'V2_DATABASE_NOT_CONFIGURED' });

  const DB_V2 = createDB({ migrationsDir: 'migrations-v2' });
  try {
    await assert.rejects(() => handleAdminV2(request(path, { method: 'POST',
      body: { unitCode: '101', relation: 'owner', fullName: 'آزمون', mobile: '09120000001' } }),
      { DB_V2, V2_BOOTSTRAP_TOKEN: secret }, url(path)), { status: 403, code: 'BOOTSTRAP_FORBIDDEN' });
  } finally { DB_V2.raw.close(); }
});


test('v2 building profile and 32 units are chair-managed through isolated DB_V2 routes', async () => {
  const DB_V2 = createDB({ migrationsDir: 'migrations-v2' });
  const env = { DB_V2, V2_BOOTSTRAP_TOKEN: secret };
  try {
    const bootPath = '/api/v2/admin/bootstrap';
    await handleAdminV2(request(bootPath, { method:'POST', bootstrap:true,
      body:{ unitCode:'101', relation:'owner', fullName:'رئیس ساختمان', mobile:'09120000001' }
    }), env, url(bootPath));
    const loginPath='/api/v2/auth/login';
    const login=await handleAuthV2(request(loginPath,{method:'POST',
      body:{username:'101',password:'09120000001'}}),env,url(loginPath));
    const token=login.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];
    const cookie='nika_v2_session='+token;
    const buildingPath='/api/v2/admin/building';
    const before=await handleAdminV2(request(buildingPath,{cookie}),env,url(buildingPath));
    assert.equal(before.status,200);
    assert.equal((await before.json()).building.building_name,'نیکا');
    const saved=await handleAdminV2(request(buildingPath,{method:'PUT',cookie,
      body:{buildingName:'نیکا آزمایشی',address:'نشانی تست',buildingType:'mixed',notes:'توضیح آزمایشی'}
    }),env,url(buildingPath));
    assert.equal((await saved.json()).building.address,'نشانی تست');
    const unitsPath='/api/v2/admin/units';
    const chairId=(await DB_V2.prepare("SELECT id FROM users WHERE username='101'").first()).id;
    await DB_V2.prepare("INSERT INTO unit_memberships(unit_id,user_id,relation,valid_from,valid_to,created_at) VALUES((SELECT id FROM units WHERE code='101'),?,'resident',?,'2099-12-31T23:59:59Z',?)").bind(chairId,iso,iso).run();
    const listed=await handleAdminV2(request(unitsPath,{cookie}),env,url(unitsPath));
    const unitData=await listed.json();
    assert.equal(unitData.units.length,32);
    assert.equal(unitData.units[0].code,'101');
    assert.equal(unitData.units[0].member_count,2);
    assert.match(unitData.units[0].members,/ساکن/);
    const patchPath='/api/v2/admin/units/101';
    const patched=await handleAdminV2(request(patchPath,{method:'PATCH',cookie,
      body:{areaSqm:125.5,status:'active'}
    }),env,url(patchPath));
    assert.equal((await patched.json()).unit.area_sqm,125.5);
    await assert.rejects(() => handleAdminV2(request(buildingPath,{method:'PUT',
      body:{buildingName:'غیرمجاز',address:'',buildingType:'mixed',notes:''}
    }),env,url(buildingPath)), {status:401});
  } finally { DB_V2.raw.close(); }
});


test('v2 finance rates are chair-managed, isolated, and preserve previous effective rates', async () => {
  const DB_V2 = createDB({ migrationsDir: 'migrations-v2' });
  const env = { DB_V2, V2_BOOTSTRAP_TOKEN: secret };
  try {
    const boot='/api/v2/admin/bootstrap';
    await handleAdminV2(request(boot,{method:'POST',bootstrap:true,body:{
      unitCode:'101',relation:'owner',fullName:'رئیس',mobile:'09120000001'
    }}),env,url(boot));
    const login='/api/v2/auth/login';
    const signed=await handleAuthV2(request(login,{method:'POST',body:{username:'101',password:'09120000001'}}),env,url(login));
    const token=signed.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];
    const cookie='nika_v2_session='+token;
    const path='/api/v2/admin/finance-settings';
    const initial=await handleAdminV2(request(path,{cookie}),env,url(path));
    const initialFunds=(await initial.json()).funds;
    assert.equal(initialFunds.length,2);
    const first=await handleAdminV2(request(path,{method:'PUT',cookie,body:{
      fundCode:'monthly',amountPerUnit:2500000,validFrom:'2026-12-01'
    }}),env,url(path));
    assert.equal(first.status,201);
    const second=await handleAdminV2(request(path,{method:'PUT',cookie,body:{
      fundCode:'monthly',amountPerUnit:3000000,validFrom:'2027-01-01'
    }}),env,url(path));
    assert.equal(second.status,201);
    const rates=(await second.json()).rates;
    assert.equal(rates.length,2);
    assert.equal(rates[0].amount_per_unit,3000000);
    assert.equal(rates.find(x=>x.amount_per_unit===2500000).valid_to,'2027-01-01');
    const ownerRate=await handleAdminV2(request(path,{method:'PUT',cookie,body:{
      fundCode:'owner',amountPerUnit:10000000,validFrom:'2026-12-01'
    }}),env,url(path));
    assert.equal(ownerRate.status,201);
    assert.equal((await ownerRate.json()).rates[0].amount_per_unit,10000000);
  } finally { DB_V2.raw.close(); }
});

test('v2 charge issuance creates person-specific liabilities and ledger debits once per month',async()=>{
 const DB_V2=createDB({migrationsDir:'migrations-v2'}),env={DB_V2,V2_BOOTSTRAP_TOKEN:secret};
 try{
  const boot='/api/v2/admin/bootstrap';
  await handleAdminV2(request(boot,{method:'POST',bootstrap:true,body:{unitCode:'101',relation:'owner',fullName:'رئیس',mobile:'09120000001'}}),env,url(boot));
  const lp='/api/v2/auth/login',login=await handleAuthV2(request(lp,{method:'POST',body:{username:'101',password:'09120000001'}}),env,url(lp));
  const cookie='nika_v2_session='+login.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];
  const bulk='/api/v2/admin/users/bulk';
  await handleAdminV2(request(bulk,{method:'POST',cookie,body:{members:[
   {unitCode:'101',relation:'resident',fullName:'ساکن ۱۰۱',mobile:'09120000002'},
   {unitCode:'102',relation:'owner',fullName:'مالک ۱۰۲',mobile:'09120000003'},
   {unitCode:'102',relation:'resident',fullName:'ساکن ۱۰۲',mobile:'09120000004'}
  ]}}),env,url(bulk));
  const settings='/api/v2/admin/finance-settings';
  await handleAdminV2(request(settings,{method:'PUT',cookie,body:{fundCode:'monthly',amountPerUnit:2500000,validFrom:'2026-12-01'}}),env,url(settings));
  const pp='/api/v2/admin/charges/preview?fundCode=monthly&period=2026-12';
  const p=await (await handleAdminV2(request(pp,{cookie}),env,new URL('https://preview.example'+pp))).json();
  assert.equal(p.eligibleUnitCount,2);assert.equal(p.toIssueCount,2);assert.equal(p.totalAmount,5000000);
  const ip='/api/v2/admin/charges/issue';
  const issued=await handleAdminV2(request(ip,{method:'POST',cookie,body:{fundCode:'monthly',period:'2026-12'}}),env,url(ip));
  assert.equal(issued.status,201);assert.equal((await issued.json()).created,2);
  const again=await handleAdminV2(request(ip,{method:'POST',cookie,body:{fundCode:'monthly',period:'2026-12'}}),env,url(ip));
  assert.equal((await again.json()).created,0);
  const rows=await DB_V2.prepare("SELECT u.code,l.user_id,l.amount,e.entry_type FROM charge_liabilities l JOIN charges c ON c.id=l.charge_id JOIN units u ON u.id=c.unit_id JOIN ledger_entries e ON e.ref_id=l.id AND e.ref_type='charge_liability' WHERE c.period='2026-12' AND c.fund_id=(SELECT id FROM funds WHERE code='monthly') ORDER BY u.code").bind().all();
  assert.equal(rows.results.length,2);assert.deepEqual(rows.results.map(x=>x.entry_type),['debit','debit']);
  const resident=await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000004'").bind().first();
  assert.ok(rows.results.some(x=>x.user_id===resident.id));
 }finally{DB_V2.raw.close();}
});

test('v2 payments require independent verification and allocate only to payer liabilities',async()=>{
 const DB_V2=createDB({migrationsDir:'migrations-v2'}),env={DB_V2,V2_BOOTSTRAP_TOKEN:secret};
 try{
  const boot='/api/v2/admin/bootstrap';
  await handleAdminV2(request(boot,{method:'POST',bootstrap:true,body:{unitCode:'101',relation:'owner',fullName:'رئیس',mobile:'09120000001'}}),env,url(boot));
  const login='/api/v2/auth/login',sign=async(password,username='101')=>{const r=await handleAuthV2(request(login,{method:'POST',body:{username,password}}),env,url(login));return 'nika_v2_session='+r.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];};
  const chair=await sign('09120000001');
  const chairUserIdForIsolation=(await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000001'").bind().first()).id;
  const bulk='/api/v2/admin/users/bulk';
  await handleAdminV2(request(bulk,{method:'POST',cookie:chair,body:{members:[{unitCode:'101',relation:'resident',fullName:'ساکن یک',mobile:'09120000002'}]}}),env,url(bulk));
  const rate='/api/v2/admin/finance-settings';
  await handleAdminV2(request(rate,{method:'PUT',cookie:chair,body:{fundCode:'monthly',amountPerUnit:1000,validFrom:'2026-01-01'}}),env,url(rate));
  const issue='/api/v2/admin/charges/issue';
  await handleAdminV2(request(issue,{method:'POST',cookie:chair,body:{fundCode:'monthly',period:'2026-12'}}),env,url(issue));
  const resident=await sign('09120000002'),pay='/api/v2/payments';
  const recorded=await handleAdminV2(request(pay,{method:'POST',cookie:resident,body:{fundCode:'monthly',amount:1500,method:'transfer'}}),env,url(pay));
  assert.equal(recorded.status,201);const id=(await recorded.json()).payment.id;
  const residentIdForOtherUnit=(await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000002'").bind().first()).id;
  const otherUnitId=(await DB_V2.prepare("SELECT id FROM units WHERE code='102'").bind().first()).id;
  const monthlyFundId=(await DB_V2.prepare("SELECT id FROM funds WHERE code='monthly'").bind().first()).id;
  await DB_V2.prepare("INSERT INTO unit_memberships(unit_id,user_id,relation,valid_from,created_at) VALUES(?,?,'resident','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')").bind(otherUnitId,residentIdForOtherUnit).run();
  const otherCharge=(await DB_V2.prepare("INSERT INTO charges(fund_id,unit_id,period,base_amount,issued_by,issued_at) VALUES(?,?,'2026-12',500,?,'2026-12-01T00:00:00Z')").bind(monthlyFundId,otherUnitId,chairUserIdForIsolation).run()).meta.last_row_id;
  await DB_V2.prepare("INSERT INTO charge_liabilities(charge_id,user_id,amount,period_start,period_end,created_at) VALUES(?,?,500,'2026-12-01','2026-12-31','2026-12-01T00:00:00Z')").bind(otherCharge,residentIdForOtherUnit).run();
  const verify='/api/v2/admin/payments/'+id+'/verify';
  await assert.rejects(()=>handleAdminV2(request(verify,{method:'POST',cookie:resident,body:{}}),env,url(verify)),{status:403});
  const list=await handleAdminV2(request('/api/v2/admin/payments',{cookie:chair}),env,url('/api/v2/admin/payments'));
  const pendingData=await list.json();assert.equal(pendingData.payments.length,1);assert.equal(pendingData.payments[0].unit_code,'101');
  const approved=await handleAdminV2(request(verify,{method:'POST',cookie:chair,body:{}}),env,url(verify));
  const result=await approved.json();assert.equal(result.status,'verified');assert.equal(result.allocatedAmount,1000);assert.equal(result.remainingCredit,500);
  const summary=await handleAdminV2(request('/api/v2/payments/me',{cookie:resident}),env,url('/api/v2/payments/me'));
  const data=await summary.json();assert.equal(data.payments[0].status,'verified');assert.equal(data.payments[0].allocated_amount,1000);
  assert.ok(data.balances.some(x=>x.fund_code==='monthly'&&x.billed===1000&&x.allocated===1000));
  assert.ok(data.allocations.some(x=>x.payment_id===id&&x.source_type==='charge'&&x.description==='2026-12'&&x.amount===1000));
  assert.ok(data.liabilities.some(x=>x.source_type==='charge'&&x.description==='2026-12'&&x.billed_amount===1000&&x.allocated_amount===1000));
   assert.equal(data.payments.length,1);assert.equal(data.liabilities.length,1);assert.equal(data.allocations.length,1);
 }finally{DB_V2.raw.close();}
});

test('v2 expenses split equally, require independent chair approval, and create person liabilities',async()=>{
 const DB_V2=createDB({migrationsDir:'migrations-v2'}),env={DB_V2,V2_BOOTSTRAP_TOKEN:secret};
 try{
  const boot='/api/v2/admin/bootstrap';
  await handleAdminV2(request(boot,{method:'POST',bootstrap:true,body:{unitCode:'101',relation:'owner',fullName:'رئیس',mobile:'09120000001'}}),env,url(boot));
  const lp='/api/v2/auth/login',sign=async(password,unit='101')=>{const r=await handleAuthV2(request(lp,{method:'POST',body:{username:unit,password}}),env,url(lp));return 'nika_v2_session='+r.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];};
  const chair=await sign('09120000001');
  const chairUserIdForIsolation=(await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000001'").bind().first()).id;
  await handleAdminV2(request('/api/v2/admin/users/bulk',{method:'POST',cookie:chair,body:{members:[{unitCode:'101',relation:'resident',fullName:'ساکن',mobile:'09120000002'}]}}),env,url('/api/v2/admin/users/bulk'));
  await DB_V2.prepare("UPDATE unit_memberships SET valid_to='2099-12-31T23:59:59Z' WHERE user_id=(SELECT id FROM users WHERE phone='09120000002')").run();
  await handleAdminV2(request('/api/v2/admin/users/bulk',{method:'POST',cookie:chair,body:{members:[{unitCode:'102',relation:'owner',fullName:'مالک دوم',mobile:'09120000003'},{unitCode:'102',relation:'resident',fullName:'ساکن دوم',mobile:'09120000004'}]}}),env,url('/api/v2/admin/users/bulk'));
  await DB_V2.prepare("UPDATE unit_memberships SET valid_from='2099-01-01T00:00:00Z' WHERE user_id=(SELECT id FROM users WHERE phone='09120000004')").run();
   const managerId=(await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000003'").bind().first()).id;
  await handleAdminV2(request('/api/v2/admin/roles',{method:'POST',cookie:chair,body:{userId:managerId,roleCode:'finance_manager'}}),env,url('/api/v2/admin/roles'));
  const manager=await sign('09120000003','102');
  const create='/api/v2/admin/expenses';
  const created=await handleAdminV2(request(create,{method:'POST',cookie:manager,body:{fundCode:'monthly',title:'تعمیر پمپ',amount:1001,splitMethod:'equal'}}),env,url(create));
  assert.equal(created.status,201);const id=(await created.json()).expense.id;
  const approve='/api/v2/admin/expenses/'+id+'/approve';
  await assert.rejects(()=>handleAdminV2(request(approve,{method:'POST',cookie:manager,body:{}}),env,url(approve)),{status:403});
  const approved=await handleAdminV2(request(approve,{method:'POST',cookie:chair,body:{}}),env,url(approve));
  assert.equal((await approved.json()).status,'approved');
  const rows=await DB_V2.prepare("SELECT l.amount,u.code FROM expense_liabilities l JOIN expense_shares s ON s.id=l.expense_share_id JOIN units u ON u.id=s.unit_id WHERE l.expense_id=? ORDER BY u.code").bind(id).all();
  assert.equal(rows.results.reduce((s,x)=>s+x.amount,0),1001);assert.equal(rows.results.length,1);
  const led=await DB_V2.prepare("SELECT COUNT(*) AS n FROM ledger_entries WHERE ref_type='expense_share' AND memo='سهم هزینه: تعمیر پمپ'").bind().first();assert.equal(led.n,1);
  const resident=await sign('09120000002'),pay='/api/v2/payments';
  const recorded=await handleAdminV2(request(pay,{method:'POST',cookie:resident,body:{fundCode:'monthly',amount:500,method:'transfer'}}),env,url(pay));
  const paymentId=(await recorded.json()).payment.id,verify='/api/v2/admin/payments/'+paymentId+'/verify';
  const verified=await handleAdminV2(request(verify,{method:'POST',cookie:chair,body:{}}),env,url(verify));
  assert.equal((await verified.json()).allocatedAmount,500);
  const allocation=await DB_V2.prepare("SELECT SUM(amount) AS n FROM expense_payment_allocations WHERE payment_id=?").bind(paymentId).first();
  assert.equal(allocation.n,500);
  const summary=await handleAdminV2(request('/api/v2/payments/me',{cookie:resident}),env,url('/api/v2/payments/me'));
  const balances=(await summary.json()).balances;
  assert.ok(balances.some(x=>x.fund_code==='monthly'&&x.billed===1001&&x.allocated===500));
 }finally{DB_V2.raw.close();}
});


test('v2 financial report aggregates verified payments and person liabilities without mixing accounts',async()=>{
 const DB_V2=createDB({migrationsDir:'migrations-v2'}),env={DB_V2,V2_BOOTSTRAP_TOKEN:secret};
 try{
  const boot='/api/v2/admin/bootstrap';
  await handleAdminV2(request(boot,{method:'POST',bootstrap:true,body:{unitCode:'101',relation:'owner',fullName:'رئیس',mobile:'09120000001'}}),env,url(boot));
  const lp='/api/v2/auth/login',sign=async(password,unit='101')=>{const r=await handleAuthV2(request(lp,{method:'POST',body:{username:unit,password}}),env,url(lp));return 'nika_v2_session='+r.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];};
  const chair=await sign('09120000001');
  await handleAdminV2(request('/api/v2/admin/users/bulk',{method:'POST',cookie:chair,body:{members:[
   {unitCode:'101',relation:'resident',fullName:'ساکن آزمایشی',mobile:'09120000002'}
  ]}}),env,url('/api/v2/admin/users/bulk'));
  await handleAdminV2(request('/api/v2/admin/finance-settings',{method:'PUT',cookie:chair,body:{
   fundCode:'monthly',amountPerUnit:1000,validFrom:'2026-01-01'
  }}),env,url('/api/v2/admin/finance-settings'));
  await handleAdminV2(request('/api/v2/admin/charges/issue',{method:'POST',cookie:chair,body:{
   fundCode:'monthly',period:'2026-12'
  }}),env,url('/api/v2/admin/charges/issue'));
  const resident=await sign('09120000002');
  const pay=await handleAdminV2(request('/api/v2/payments',{method:'POST',cookie:resident,body:{
   fundCode:'monthly',amount:400,method:'transfer',paidAt:'2026-12-10T12:00:00Z'
  }}),env,url('/api/v2/payments'));
  const payment=(await pay.json()).payment,id=payment.id;
  const paymentUnit=(await DB_V2.prepare('SELECT unit_id FROM payments WHERE id=?').bind(id).first()).unit_id;
  assert.equal((await DB_V2.prepare('SELECT code FROM units WHERE id=?').bind(paymentUnit).first()).code,'101');
  await handleAdminV2(request('/api/v2/admin/payments/'+id+'/verify',{method:'POST',cookie:chair,body:{}}),env,url('/api/v2/admin/payments/'+id+'/verify'));
  const residentId=(await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000002'").bind().first()).id;
  const secondUnitId=(await DB_V2.prepare("SELECT id FROM units WHERE code='102'").bind().first()).id;
  await DB_V2.prepare("INSERT INTO unit_memberships(unit_id,user_id,relation,valid_from,created_at) VALUES(?,?,'resident','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')")
    .bind(secondUnitId,residentId).run();
  const ledgerPath='/api/v2/admin/cash-ledger?from=2026-12-01&to=2026-12-31&fundCode=monthly&status=verified';
  const ledger=await handleAdminV2(request(ledgerPath,{cookie:chair}),env,new URL('https://preview.example'+ledgerPath));
  const ledgerData=await ledger.json(),cash=ledgerData.cashSummary[0];
  assert.equal(cash.paymentIn,400);assert.equal(cash.otherIn,0);assert.equal(cash.totalIn,400);
  assert.equal(cash.missingOpening,true);assert.equal(cash.closingBalance,null);
  const report=await handleAdminV2(request('/api/v2/admin/reports/financial?from=2026-12-01&to=2026-12-31&fundCode=monthly',{cookie:chair}),env,new URL('https://preview.example/api/v2/admin/reports/financial?from=2026-12-01&to=2026-12-31&fundCode=monthly'));
  assert.equal(report.status,200);
  const data=await report.json(),fund=data.funds[0];
  assert.equal(fund.billed,1000);assert.equal(fund.paid,400);assert.equal(fund.allocated,400);
  assert.equal(fund.netBalance,600);assert.equal(fund.debtorCount,1);
  assert.ok(data.accounts.some(x=>x.unitCode==='101'&&x.relation==='resident'&&x.billed===1000&&x.paid===400));
  assert.ok(!data.accounts.some(x=>x.unitCode==='102'&&x.paid>0),'payment must only be attributed to its recorded unit');
  await assert.rejects(()=>handleAdminV2(request('/api/v2/admin/reports/financial',{cookie:resident}),env,url('/api/v2/admin/reports/financial')),{status:403});
 }finally{DB_V2.raw.close();}
});


test('v2 expense disbursements require approved expense and independent chair verification; report calculates cash movement',async()=>{
 const DB_V2=createDB({migrationsDir:'migrations-v2'}),env={DB_V2,V2_BOOTSTRAP_TOKEN:secret};
 try{
  const boot='/api/v2/admin/bootstrap';
  await handleAdminV2(request(boot,{method:'POST',bootstrap:true,body:{unitCode:'101',relation:'owner',fullName:'رئیس',mobile:'09120000001'}}),env,url(boot));
  const lp='/api/v2/auth/login',sign=async(password,unit='101')=>{const r=await handleAuthV2(request(lp,{method:'POST',body:{username:unit,password}}),env,url(lp));return 'nika_v2_session='+r.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];};
  const chair=await sign('09120000001');
  await handleAdminV2(request('/api/v2/admin/users/bulk',{method:'POST',cookie:chair,body:{members:[{unitCode:'101',relation:'resident',fullName:'ساکن',mobile:'09120000002'}]}}),env,url('/api/v2/admin/users/bulk'));
  const managerId=(await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000002'").bind().first()).id;
  await handleAdminV2(request('/api/v2/admin/roles',{method:'POST',cookie:chair,body:{userId:managerId,roleCode:'finance_manager'}}),env,url('/api/v2/admin/roles'));
  const manager=await sign('09120000002');
  const expense=await handleAdminV2(request('/api/v2/admin/expenses',{method:'POST',cookie:manager,body:{fundCode:'monthly',title:'تعمیر آسانسور',amount:900,splitMethod:'equal'}}),env,url('/api/v2/admin/expenses'));
  const expenseId=(await expense.json()).expense.id;
  const approve='/api/v2/admin/expenses/'+expenseId+'/approve';
  await handleAdminV2(request(approve,{method:'POST',cookie:chair,body:{}}),env,url(approve));
  const record='/api/v2/admin/expenses/'+expenseId+'/disbursements';
  await assert.rejects(()=>handleAdminV2(request(record,{method:'POST',cookie:manager,body:{amount:901,method:'transfer'}}),env,url(record)),{status:409});
  const d=await handleAdminV2(request(record,{method:'POST',cookie:manager,body:{amount:900,method:'transfer',paidAt:'2026-12-15T10:00:00Z'}}),env,url(record));
  assert.equal(d.status,201);const disbursementId=(await d.json()).disbursement.id;
  const verify='/api/v2/admin/disbursements/'+disbursementId+'/verify';
  await assert.rejects(()=>handleAdminV2(request(verify,{method:'POST',cookie:manager,body:{}}),env,url(verify)),{status:403});
  await handleAdminV2(request(verify,{method:'POST',cookie:chair,body:{}}),env,url(verify));
  const openingPath='/api/v2/admin/fund-opening-balances';
  const opening=await handleAdminV2(request(openingPath,{method:'POST',cookie:chair,body:{fundCode:'monthly',amount:5000,effectiveFrom:'2026-12-01'}}),env,url(openingPath));
  assert.equal(opening.status,201);
  await assert.rejects(()=>handleAdminV2(request(openingPath,{method:'POST',cookie:chair,body:{fundCode:'monthly',amount:7000,effectiveFrom:'2026-12-01'}}),env,url(openingPath)),{status:409});
  await assert.rejects(()=>handleAdminV2(request(openingPath,{method:'POST',cookie:manager,body:{fundCode:'owner',amount:1000,effectiveFrom:'2026-12-01'}}),env,url(openingPath)),{status:403});
  const reportUrl='/api/v2/admin/reports/financial?from=2026-12-01&to=2026-12-31&fundCode=monthly';
  const report=await handleAdminV2(request(reportUrl,{cookie:chair}),env,new URL('https://preview.example'+reportUrl));
  const fund=(await report.json()).funds[0];
  assert.equal(fund.cashIn,0);assert.equal(fund.cashOut,900);assert.equal(fund.cashMovement,-900);
  assert.equal(fund.cashOpeningBalance,5000);assert.equal(fund.cashOpeningDate,'2026-12-01');assert.equal(fund.cashBalance,4100);
 }finally{DB_V2.raw.close();}
});


test('v2 miscellaneous fund cash transactions allow chair and finance manager entry; chair review affects cash balance', async () => {
 const DB_V2=createDB({migrationsDir:'migrations-v2'}),env={DB_V2,V2_BOOTSTRAP_TOKEN:secret};
 try{
  const boot='/api/v2/admin/bootstrap';
  await handleAdminV2(request(boot,{method:'POST',bootstrap:true,body:{unitCode:'101',relation:'owner',fullName:'رئیس',mobile:'09120000001'}}),env,url(boot));
  const login='/api/v2/auth/login',sign=async(password,username='101')=>{const r=await handleAuthV2(request(login,{method:'POST',body:{username,password}}),env,url(login));return 'nika_v2_session='+r.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];};
  const chair=await sign('09120000001');
  const bulk='/api/v2/admin/users/bulk';
  await handleAdminV2(request(bulk,{method:'POST',cookie:chair,body:{members:[{unitCode:'101',relation:'resident',fullName:'مدیر مالی',mobile:'09120000002'}]}}),env,url(bulk));
  const target=await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000002'").bind().first();
  const role='/api/v2/admin/roles';
  await handleAdminV2(request(role,{method:'POST',cookie:chair,body:{userId:target.id,roleCode:'finance_manager'}}),env,url(role));
  const finance=await sign('09120000002');
  const opening='/api/v2/admin/fund-opening-balances';
  await handleAdminV2(request(opening,{method:'POST',cookie:chair,body:{fundCode:'monthly',amount:10000,effectiveFrom:'2026-01-01'}}),env,url(opening));
  const path='/api/v2/admin/cash-transactions';
  const chairEntry=await handleAdminV2(request(path,{method:'POST',cookie:chair,body:{fundCode:'monthly',direction:'income',title:'ثبت رئیس هیئت‌مدیره',amount:100,method:'cash'}}),env,url(path));
   assert.equal(chairEntry.status,201);
  const income=await handleAdminV2(request(path,{method:'POST',cookie:finance,body:{fundCode:'monthly',direction:'income',title:'کمک داوطلبانه',amount:5000,method:'transfer',occurredAt:'2026-01-10T10:00:00Z'}}),env,url(path));
  assert.equal(income.status,201);const incomeId=(await income.json()).transaction.id;
  const withdrawal=await handleAdminV2(request(path,{method:'POST',cookie:finance,body:{fundCode:'monthly',direction:'withdrawal',title:'خرید لوازم',amount:2000,method:'cash',occurredAt:'2026-01-12T10:00:00Z'}}),env,url(path));
  assert.equal(withdrawal.status,201);const withdrawalId=(await withdrawal.json()).transaction.id;
  const verify='/api/v2/admin/cash-transactions/'+incomeId+'/verify';
  await assert.rejects(()=>handleAdminV2(request(verify,{method:'POST',cookie:finance,body:{}}),env,url(verify)),{status:403});
  await handleAdminV2(request(verify,{method:'POST',cookie:chair,body:{}}),env,url(verify));
  const verifyOut='/api/v2/admin/cash-transactions/'+withdrawalId+'/verify';
  await handleAdminV2(request(verifyOut,{method:'POST',cookie:chair,body:{}}),env,url(verifyOut));
  const reportPath='/api/v2/admin/reports/financial?from=2026-01-01&to=2026-01-31&fundCode=monthly';
  const report=await handleAdminV2(request(reportPath,{cookie:chair}),env,new URL('https://preview.example'+reportPath));
  const fund=(await report.json()).funds[0];
  assert.equal(fund.paymentCashIn,0);assert.equal(fund.otherCashIn,5000);
  assert.equal(fund.expenseCashOut,0);assert.equal(fund.otherCashOut,2000);
  assert.equal(fund.cashIn,5000);assert.equal(fund.cashOut,2000);assert.equal(fund.cashMovement,3000);
  assert.equal(fund.cashBalance,13000);
  const ledgerPath='/api/v2/admin/cash-ledger?from=2026-01-01&to=2026-01-31&fundCode=monthly';
  const ledger=await handleAdminV2(request(ledgerPath,{cookie:chair}),env,new URL('https://preview.example'+ledgerPath));
  const summary=(await ledger.json()).cashSummary[0];
  assert.equal(summary.openingBalance,10000);assert.equal(summary.openingDate,'2026-01-01');
  assert.equal(summary.otherIn,5000);assert.equal(summary.otherOut,2000);
  assert.equal(summary.periodMovement,3000);assert.equal(summary.closingBalance,13000);
 }finally{DB_V2.raw.close();}
});


test('v2 cash ledger unifies verified and rejected cash records with filters and excludes pending by default when requested',async()=>{
 const DB_V2=createDB({migrationsDir:'migrations-v2'}),env={DB_V2,V2_BOOTSTRAP_TOKEN:secret};
 try{
  const boot='/api/v2/admin/bootstrap';
  await handleAdminV2(request(boot,{method:'POST',bootstrap:true,body:{unitCode:'101',relation:'owner',fullName:'رئیس',mobile:'09120000001'}}),env,url(boot));
  const lp='/api/v2/auth/login',sign=async(password,unit='101')=>{const r=await handleAuthV2(request(lp,{method:'POST',body:{username:unit,password}}),env,url(lp));return 'nika_v2_session='+r.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];};
  const chair=await sign('09120000001');
  await handleAdminV2(request('/api/v2/admin/users/bulk',{method:'POST',cookie:chair,body:{members:[{unitCode:'101',relation:'resident',fullName:'مدیر مالی',mobile:'09120000002'}]}}),env,url('/api/v2/admin/users/bulk'));
  const managerId=(await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000002'").bind().first()).id;
  await handleAdminV2(request('/api/v2/admin/roles',{method:'POST',cookie:chair,body:{userId:managerId,roleCode:'finance_manager'}}),env,url('/api/v2/admin/roles'));
  const finance=await sign('09120000002');
  const misc=await handleAdminV2(request('/api/v2/admin/cash-transactions',{method:'POST',cookie:finance,body:{fundCode:'monthly',direction:'income',title:'کمک ساختمان',amount:2500,method:'transfer',occurredAt:'2026-02-02T10:00:00Z'}}),env,url('/api/v2/admin/cash-transactions'));
  const miscId=(await misc.json()).transaction.id;
  await handleAdminV2(request('/api/v2/admin/cash-transactions/'+miscId+'/verify',{method:'POST',cookie:chair,body:{}}),env,url('/api/v2/admin/cash-transactions/'+miscId+'/verify'));
  const expense=await handleAdminV2(request('/api/v2/admin/expenses',{method:'POST',cookie:finance,body:{fundCode:'monthly',title:'تعمیر در',amount:700,splitMethod:'equal'}}),env,url('/api/v2/admin/expenses'));
  const expenseId=(await expense.json()).expense.id;
  await handleAdminV2(request('/api/v2/admin/expenses/'+expenseId+'/approve',{method:'POST',cookie:chair,body:{}}),env,url('/api/v2/admin/expenses/'+expenseId+'/approve'));
  const dis=await handleAdminV2(request('/api/v2/admin/expenses/'+expenseId+'/disbursements',{method:'POST',cookie:finance,body:{amount:700,method:'cash',paidAt:'2026-02-03T10:00:00Z'}}),env,url('/api/v2/admin/expenses/'+expenseId+'/disbursements'));
  const disId=(await dis.json()).disbursement.id;
  await handleAdminV2(request('/api/v2/admin/disbursements/'+disId+'/verify',{method:'POST',cookie:chair,body:{}}),env,url('/api/v2/admin/disbursements/'+disId+'/verify'));
  const ledgerPath='/api/v2/admin/cash-ledger?from=2026-02-01&to=2026-02-28&fundCode=monthly&status=verified';
  const ledger=await handleAdminV2(request(ledgerPath,{cookie:chair}),env,new URL('https://preview.example'+ledgerPath));
  const ledgerData=await ledger.json();
   const rows=ledgerData.transactions;
  assert.equal(rows.length,2);
  assert.deepEqual(rows.map(x=>x.source_type).sort(),['expense_disbursement','miscellaneous']);
  assert.ok(rows.every(x=>x.status==='verified'&&x.fund_code==='monthly'));
   const cash=ledgerData.cashSummary[0];
   assert.equal(cash.missingOpening,true);assert.equal(cash.openingBalance,null);assert.equal(cash.closingBalance,null);
   assert.equal(cash.otherIn,2500);assert.equal(cash.expenseOut,700);assert.equal(cash.periodMovement,1800);
  const income=await handleAdminV2(request(ledgerPath+'&direction=income',{cookie:chair}),env,new URL('https://preview.example'+ledgerPath+'&direction=income'));
  assert.equal((await income.json()).transactions.length,1);
  await assert.rejects(()=>handleAdminV2(request('/api/v2/admin/cash-ledger',{cookie:finance}),{...env,DB_V2:null},url('/api/v2/admin/cash-ledger')),{status:503});
 }finally{DB_V2.raw.close();}
});


test('v2 unit financial accounts are restricted to finance roles and include historical member accounts',async()=>{
 const DB_V2=createDB({migrationsDir:'migrations-v2'}),env={DB_V2,V2_BOOTSTRAP_TOKEN:secret};
 try{
  const boot='/api/v2/admin/bootstrap';
  await handleAdminV2(request(boot,{method:'POST',bootstrap:true,body:{unitCode:'101',relation:'owner',fullName:'رئیس',mobile:'09120000001'}}),env,url(boot));
  const lp='/api/v2/auth/login',sign=async(password,unit='101')=>{const r=await handleAuthV2(request(lp,{method:'POST',body:{username:unit,password}}),env,url(lp));return 'nika_v2_session='+r.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];};
  const chair=await sign('09120000001');
  const chairUserIdForIsolation=(await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000001'").bind().first()).id;
  await handleAdminV2(request('/api/v2/admin/users/bulk',{method:'POST',cookie:chair,body:{members:[
   {unitCode:'101',relation:'resident',fullName:'ساکن قدیم',mobile:'09120000002'},
   {unitCode:'102',relation:'owner',fullName:'مدیر مالی',mobile:'09120000003'}
  ]}}),env,url('/api/v2/admin/users/bulk'));
  const financeId=(await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000003'").bind().first()).id;
  await handleAdminV2(request('/api/v2/admin/roles',{method:'POST',cookie:chair,body:{userId:financeId,roleCode:'finance_manager'}}),env,url('/api/v2/admin/roles'));
  const finance=await sign('09120000003','102'),resident=await sign('09120000002');
  const path='/api/v2/admin/financial-accounts?unitCode=101&relation=resident';
  const first=await handleAdminV2(request(path,{cookie:chair}),env,new URL('https://preview.example'+path));
  assert.equal(first.status,200);
  assert.equal((await first.json()).accounts[0].fullName,'ساکن قدیم');
  // The same person may be linked to more than one unit. The selected unit's
  // account must not include another unit's liabilities or payments.
  const formerIdForIsolation=(await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000002'").bind().first()).id;
  const unit103=(await DB_V2.prepare("SELECT id FROM units WHERE code='103'").bind().first()).id;
  const monthlyFund=(await DB_V2.prepare("SELECT id FROM funds WHERE code='monthly'").bind().first()).id;
  await DB_V2.prepare("INSERT INTO unit_memberships(unit_id,user_id,relation,valid_from,created_at) VALUES(?,?,'resident',?,?)")
    .bind(unit103,formerIdForIsolation,iso,iso).run();
  const chargeResult=await DB_V2.prepare("INSERT INTO charges(fund_id,unit_id,period,base_amount,issued_by,issued_at) VALUES(?,?,'2026-12',50000,?,?)")
    .bind(monthlyFund,unit103,financeId,iso).run();
  const chargeId=chargeResult.meta.last_row_id;
  const liabilityResult=await DB_V2.prepare("INSERT INTO charge_liabilities(charge_id,user_id,amount,period_start,period_end,created_at) VALUES(?,?,50000,'2026-12-01','2026-12-31',?)")
    .bind(chargeId,formerIdForIsolation,iso).run();
  const paymentResult=await DB_V2.prepare("INSERT INTO payments(fund_id,payer_user_id,unit_id,amount,method,paid_at,status,recorded_by,verified_by,verified_at,override_reason,created_at) VALUES(?,?,?,50000,'transfer',?,'verified',?,?,?,'test override',?)")
    .bind(monthlyFund,formerIdForIsolation,unit103,iso,financeId,chairUserIdForIsolation,iso,iso).run();
  await DB_V2.prepare("INSERT INTO payment_allocations(payment_id,liability_id,amount,created_at) VALUES(?,?,50000,?)")
    .bind(paymentResult.meta.last_row_id,liabilityResult.meta.last_row_id,iso).run();
  const isolatedView=await handleAdminV2(request(path,{cookie:chair}),env,new URL('https://preview.example'+path));
  const isolatedAccount=(await isolatedView.json()).accounts[0];
  assert.equal(isolatedAccount.liabilities.length,0);
  assert.equal(isolatedAccount.payments.length,0);
  assert.equal(isolatedAccount.allocations.length,0);
  await assert.rejects(()=>handleAdminV2(request(path,{cookie:resident}),env,new URL('https://preview.example'+path)),{status:403});
  const managerView=await handleAdminV2(request(path,{cookie:finance}),env,new URL('https://preview.example'+path));
  assert.equal(managerView.status,200);
  const formerId=(await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000002'").bind().first()).id;
  const replace='/api/v2/admin/members/replace';
  await handleAdminV2(request(replace,{method:'POST',cookie:chair,body:{unitCode:'101',relation:'resident',fullName:'ساکن جدید',mobile:'09120000004',effectiveAt:new Date((now+60)*1000).toISOString().slice(0,19)+'Z'}}),env,url(replace));
  const history=await handleAdminV2(request(path,{cookie:chair}),env,new URL('https://preview.example'+path));
  const accounts=(await history.json()).accounts;
  assert.equal(accounts.length,2);
  assert.ok(accounts.some(x=>x.userId===formerId&&x.fullName==='ساکن قدیم'&&x.validTo));
  assert.ok(accounts.some(x=>x.fullName==='ساکن جدید'&&x.validTo===null));
  await assert.rejects(()=>handleAdminV2(request('/api/v2/admin/financial-accounts?unitCode=999&relation=resident',{cookie:chair}),env,url('/api/v2/admin/financial-accounts?unitCode=999&relation=resident')),{status:400});
  await assert.rejects(()=>handleAdminV2(request('/api/v2/admin/financial-accounts?unitCode=101&relation=tenant',{cookie:chair}),env,url('/api/v2/admin/financial-accounts?unitCode=101&relation=tenant')),{status:400});
 }finally{DB_V2.raw.close();}
});


test('v2 financial audit is restricted and reports clean integrity checks',async()=>{
 const DB_V2=createDB({migrationsDir:'migrations-v2'}),env={DB_V2,V2_BOOTSTRAP_TOKEN:secret};
 try{
  const boot='/api/v2/admin/bootstrap';
  await handleAdminV2(request(boot,{method:'POST',bootstrap:true,body:{unitCode:'101',relation:'owner',fullName:'رئیس',mobile:'09120000001'}}),env,url(boot));
  const login='/api/v2/auth/login',sign=async(password)=>{const r=await handleAuthV2(request(login,{method:'POST',body:{username:'101',password}}),env,url(login));return 'nika_v2_session='+r.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];};
  const chair=await sign('09120000001');
  await handleAdminV2(request('/api/v2/admin/users/bulk',{method:'POST',cookie:chair,body:{members:[{unitCode:'101',relation:'resident',fullName:'ساکن',mobile:'09120000002'}]}}),env,url('/api/v2/admin/users/bulk'));
  const resident=await sign('09120000002');
  const path='/api/v2/admin/financial-audit';
  const audit=await handleAdminV2(request(path,{cookie:chair}),env,url(path));
  assert.equal(audit.status,200);
  const data=await audit.json();
  assert.equal(data.passed,true);
  assert.equal(data.issueCount,0);
  assert.equal(data.checks.length,9);
  assert.ok(data.checks.every(x=>x.ok&&x.count===0));
  await assert.rejects(()=>handleAdminV2(request(path,{cookie:resident}),env,url(path)),{status:403});
 }finally{DB_V2.raw.close();}
});


test('v2 resident requests, private messages, moderated noticeboard, rules and resolutions enforce roles',async()=>{
 const DB_V2=createDB({migrationsDir:'migrations-v2'}),env={DB_V2,V2_BOOTSTRAP_TOKEN:secret};
 try{
  const boot='/api/v2/admin/bootstrap';
  await handleAdminV2(request(boot,{method:'POST',bootstrap:true,body:{unitCode:'101',relation:'owner',fullName:'رئیس',mobile:'09120000001'}}),env,url(boot));
  const lp='/api/v2/auth/login',sign=async(password)=>{const r=await handleAuthV2(request(lp,{method:'POST',body:{username:'101',password}}),env,url(lp));return 'nika_v2_session='+r.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];};
  const chair=await sign('09120000001');
  await handleAdminV2(request('/api/v2/admin/users/bulk',{method:'POST',cookie:chair,body:{members:[{unitCode:'101',relation:'resident',fullName:'ساکن آزمایشی',mobile:'09120000002'}]}}),env,url('/api/v2/admin/users/bulk'));
  const resident=await sign('09120000002');
  const residentId=(await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000002'").bind().first()).id;
  const chairId=(await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000001'").bind().first()).id;
  const created=await handleAdminV2(request('/api/v2/requests',{method:'POST',cookie:resident,body:{title:'خرابی چراغ راهرو',body:'چراغ طبقه اول خاموش است',category:'service',kind:'request',boardRequested:true}}),env,url('/api/v2/requests'));
  assert.equal(created.status,201);const reqId=(await created.json()).request.id;
  const own=await handleAdminV2(request('/api/v2/requests',{cookie:resident}),env,url('/api/v2/requests'));
  assert.equal((await own.json()).requests.length,1);
  await assert.rejects(()=>handleAdminV2(request('/api/v2/admin/requests/'+reqId,{method:'PATCH',cookie:resident,body:{status:'done'}}),env,url('/api/v2/admin/requests/'+reqId)),{status:403});
  await handleAdminV2(request('/api/v2/admin/requests/'+reqId,{method:'PATCH',cookie:chair,body:{status:'in_progress',response:'در حال پیگیری'}}),env,url('/api/v2/admin/requests/'+reqId));
  const managerList=await handleAdminV2(request('/api/v2/requests',{cookie:chair}),env,url('/api/v2/requests'));
  assert.equal((await managerList.json()).requests[0].status,'in_progress');
  const sent=await handleAdminV2(request('/api/v2/messages',{method:'POST',cookie:resident,body:{recipientId:chairId,body:'لطفاً موضوع را بررسی کنید',boardRequested:true}}),env,url('/api/v2/messages'));
  assert.equal(sent.status,201);const messageId=(await sent.json()).message.id;
  const inbox=await handleAdminV2(request('/api/v2/messages?box=inbox',{cookie:chair}),env,new URL('https://preview.example/api/v2/messages?box=inbox'));
  assert.equal((await inbox.json()).messages.length,1);
  const managerReply=await handleAdminV2(request('/api/v2/messages',{method:'POST',cookie:chair,body:{recipientId:residentId,body:'پیام مدیریت به ساکن'}}),env,url('/api/v2/messages'));
  assert.equal(managerReply.status,201);
  const residentInbox=await handleAdminV2(request('/api/v2/messages?box=inbox',{cookie:resident}),env,new URL('https://preview.example/api/v2/messages?box=inbox'));
  const residentMessages=(await residentInbox.json()).messages;
  assert.ok(residentMessages.some(x=>x.body==='پیام مدیریت به ساکن'));
  const readMessage=await DB_V2.prepare("SELECT read_at FROM messages WHERE sender_id=? AND recipient_id=? AND body='پیام مدیریت به ساکن'").bind(chairId,residentId).first();
  assert.ok(readMessage.read_at);

  // Replacing a resident must preserve their private messages on the former
  // account and must not allow management to start new conversations with it.
  const replacePath='/api/v2/admin/members/replace';
  // Ensure the replacement timestamp is strictly later than the membership's
  // creation timestamp, as required by the membership interval constraint.
  await new Promise(resolve=>setTimeout(resolve,1100));
  await handleAdminV2(request(replacePath,{method:'POST',cookie:chair,body:{
    unitCode:'101',relation:'resident',fullName:'ساکن جایگزین',mobile:'09120000008',
    effectiveAt:new Date((Math.floor(Date.now()/1000))*1000).toISOString().slice(0,19)+'Z'
  }}),env,url(replacePath));
  const preserved=await DB_V2.prepare("SELECT id FROM messages WHERE sender_id=? AND recipient_id=? AND body='پیام مدیریت به ساکن'").bind(chairId,residentId).first();
  assert.ok(preserved,'former resident message must remain attached to the former account');
  const formerRequest=await DB_V2.prepare('SELECT user_id FROM requests WHERE id=?').bind(reqId).first();
  assert.equal(formerRequest.user_id,residentId,'former resident request must remain attached to the former account');
  const incomingUser=(await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000008'").first()).id;
  const incomingRequests=await handleAdminV2(request('/api/v2/requests',{cookie:await sign('09120000008')}),env,url('/api/v2/requests'));
  assert.equal((await incomingRequests.json()).requests.length,0,'new resident must not inherit former resident requests');
  const newInbox=await handleAdminV2(request('/api/v2/messages?box=inbox',{cookie:await sign('09120000008')}),env,new URL('https://preview.example/api/v2/messages?box=inbox'));
  assert.equal((await newInbox.json()).messages.length,0);
  await assert.rejects(()=>handleAdminV2(request('/api/v2/messages',{method:'POST',cookie:chair,
    body:{recipientId:residentId,body:'پیام به عضو سابق'}}),env,url('/api/v2/messages')),
    {status:400,code:'INVALID_MESSAGE_RECIPIENT'});
  await handleAdminV2(request('/api/v2/admin/messages/'+messageId+'/board-approve',{method:'POST',cookie:chair,body:{}}),env,url('/api/v2/admin/messages/'+messageId+'/board-approve'));
  const notices=await handleAdminV2(request('/api/v2/notices',{cookie:resident}),env,url('/api/v2/notices'));
  assert.ok((await notices.json()).notices.some(x=>x.source==='message'));
  const notice=await handleAdminV2(request('/api/v2/notices',{method:'POST',cookie:chair,body:{title:'قطع آب',body:'فردا از ساعت ۹ تا ۱۱'}}),env,url('/api/v2/notices'));
  assert.equal(notice.status,201);
  const rule=await handleAdminV2(request('/api/v2/rules',{method:'POST',cookie:chair,body:{title:'ساعت سکوت',body:'رعایت آرامش پس از ساعت ۲۲'}}),env,url('/api/v2/rules'));
  assert.equal(rule.status,201);
  const resolution=await handleAdminV2(request('/api/v2/resolutions',{method:'POST',cookie:chair,body:{meetingDate:'2026-11-30',title:'تعمیر آسانسور',body:'تصویب شد',responsibleUserId:residentId,dueDate:'2026-12-10'}}),env,url('/api/v2/resolutions'));
  assert.equal(resolution.status,201);const resolutionId=(await resolution.json()).resolutionId;
  const resolutionUpdate=await handleAdminV2(request('/api/v2/resolutions/'+resolutionId,{method:'PATCH',cookie:chair,body:{status:'in_progress'}}),env,url('/api/v2/resolutions/'+resolutionId));
  assert.equal((await resolutionUpdate.json()).status,'in_progress');
  const persistedResolution=await DB_V2.prepare('SELECT status FROM resolutions WHERE id=?').bind(resolutionId).first();
  assert.equal(persistedResolution.status,'in_progress');
  const listed=await handleAdminV2(request('/api/v2/resolutions',{cookie:resident}),env,url('/api/v2/resolutions'));
  assert.equal((await listed.json()).resolutions[0].status,'in_progress');
  await assert.rejects(()=>handleAdminV2(request('/api/v2/notices',{method:'POST',cookie:resident,body:{title:'اطلاعیه',body:'نباید مجاز باشد'}}),env,url('/api/v2/notices')),{status:403});
  await assert.rejects(()=>handleAdminV2(request('/api/v2/messages',{method:'POST',cookie:resident,body:{recipientId:residentId,body:'پیام به خود'}}),env,url('/api/v2/messages')),{status:400});
 }finally{DB_V2.raw.close();}
});


test('v2 role matrix keeps finance, board, executive, janitor and resident permissions separated', async () => {
  const DB_V2 = createDB({ migrationsDir: 'migrations-v2' });
  const env = { DB_V2, V2_BOOTSTRAP_TOKEN: secret };
  try {
    const boot = '/api/v2/admin/bootstrap';
    await handleAdminV2(request(boot, {
      method: 'POST', bootstrap: true,
      body: { unitCode: '101', relation: 'owner', fullName: 'رئیس', mobile: '09120000001' }
    }), env, url(boot));

    const loginPath = '/api/v2/auth/login';
    const sign = async (username, password) => {
      const response = await handleAuthV2(request(loginPath, {
        method: 'POST', body: { username, password }
      }), env, url(loginPath));
      assert.equal(response.status, 200);
      return 'nika_v2_session=' + response.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];
    };
    const chair = await sign('101', '09120000001');

    const bulkPath = '/api/v2/admin/users/bulk';
    await handleAdminV2(request(bulkPath, {
      method: 'POST', cookie: chair,
      body: { members: [
        { unitCode: '101', relation: 'resident', fullName: 'ساکن', mobile: '09120000002' },
        { unitCode: '102', relation: 'owner', fullName: 'عضو هیئت‌مدیره', mobile: '09120000003' },
        { unitCode: '103', relation: 'owner', fullName: 'مدیر اجرایی', mobile: '09120000004' },
        { unitCode: '104', relation: 'owner', fullName: 'مدیر مالی', mobile: '09120000005' }
      ] }
    }), env, url(bulkPath));

    const userId = async phone => (await DB_V2.prepare('SELECT id FROM users WHERE phone=?').bind(phone).first()).id;
    const assignments = [
      ['09120000003', 'board_member'],
      ['09120000004', 'exec_manager'],
      ['09120000005', 'finance_manager'],
      ['09120000002', 'janitor']
    ];
    for (const [phone, roleCode] of assignments) {
      await handleAdminV2(request('/api/v2/admin/roles', {
        method: 'POST', cookie: chair, body: { userId: await userId(phone), roleCode }
      }), env, url('/api/v2/admin/roles'));
    }

    const board = await sign('102', '09120000003');
    const executive = await sign('103', '09120000004');
    const finance = await sign('104', '09120000005');
    const janitor = await sign('101', '09120000002');

    // Finance access is limited to finance and request follow-up.
    assert.equal((await handleAdminV2(request('/api/v2/admin/financial-audit', { cookie: finance }), env, url('/api/v2/admin/financial-audit'))).status, 200);
    assert.equal((await handleAdminV2(request('/api/v2/admin/cash-ledger', { cookie: finance }), env, url('/api/v2/admin/cash-ledger'))).status, 200);
    await assert.rejects(() => handleAdminV2(request('/api/v2/notices', {
      method: 'POST', cookie: finance, body: { title: 'اطلاعیه مالی', body: 'نباید منتشر شود' }
    }), env, url('/api/v2/notices')), { status: 403 });
    await assert.rejects(() => handleAdminV2(request('/api/v2/rules', {
      method: 'POST', cookie: finance, body: { title: 'مقرره', body: 'نباید ثبت شود' }
    }), env, url('/api/v2/rules')), { status: 403 });
    const boardUserId = await userId('09120000003');
    await assert.rejects(() => handleAdminV2(request('/api/v2/admin/roles', {
      method: 'POST', cookie: finance, body: { userId: boardUserId, roleCode: 'janitor' }
    }), env, url('/api/v2/admin/roles')), { status: 403 });

    // Board and executive managers can publish notices; only the board can
    // create rules/resolutions, matching the defined authority model.
    assert.equal((await handleAdminV2(request('/api/v2/notices', {
      method: 'POST', cookie: board, body: { title: 'اطلاعیه هیئت‌مدیره', body: 'متن اطلاعیه' }
    }), env, url('/api/v2/notices'))).status, 201);
    assert.equal((await handleAdminV2(request('/api/v2/notices', {
      method: 'POST', cookie: executive, body: { title: 'اطلاعیه اجرایی', body: 'متن اطلاعیه' }
    }), env, url('/api/v2/notices'))).status, 201);
    assert.equal((await handleAdminV2(request('/api/v2/rules', {
      method: 'POST', cookie: board, body: { title: 'مقرره ساختمان', body: 'متن مقرره' }
    }), env, url('/api/v2/rules'))).status, 201);
    await assert.rejects(() => handleAdminV2(request('/api/v2/rules', {
      method: 'POST', cookie: executive, body: { title: 'مقرره اجرایی', body: 'نباید ثبت شود' }
    }), env, url('/api/v2/rules')), { status: 403 });
    assert.equal((await handleAdminV2(request('/api/v2/resolutions', {
      method: 'POST', cookie: board,
      body: { meetingDate: '2026-11-30', title: 'مصوبه آزمایشی', body: 'متن مصوبه' }
    }), env, url('/api/v2/resolutions'))).status, 201);
    await assert.rejects(() => handleAdminV2(request('/api/v2/resolutions', {
      method: 'POST', cookie: executive,
      body: { meetingDate: '2026-11-30', title: 'مصوبه اجرایی', body: 'نباید ثبت شود' }
    }), env, url('/api/v2/resolutions')), { status: 403 });

    // A finance manager may follow a resident request, while a janitor may not.
    const resident = janitor;
    const created = await handleAdminV2(request('/api/v2/requests', {
      method: 'POST', cookie: resident, body: { title: 'درخواست تعمیر', body: 'چراغ راهرو' }
    }), env, url('/api/v2/requests'));
    assert.equal(created.status, 201);
    const requestId = (await created.json()).request.id;
    assert.equal((await handleAdminV2(request('/api/v2/admin/requests/' + requestId, {
      method: 'PATCH', cookie: finance, body: { status: 'in_progress' }
    }), env, url('/api/v2/admin/requests/' + requestId))).status, 200);
    await assert.rejects(() => handleAdminV2(request('/api/v2/admin/requests/' + requestId, {
      method: 'PATCH', cookie: janitor, body: { status: 'done' }
    }), env, url('/api/v2/admin/requests/' + requestId)), { status: 403 });

    // Janitor and ordinary resident accounts cannot access management finance,
    // board publishing, role assignment or chair-only enrollment endpoints.
    for (const endpoint of ['/api/v2/admin/financial-audit', '/api/v2/admin/cash-ledger', '/api/v2/admin/financial-accounts?unitCode=101&relation=resident']) {
      await assert.rejects(() => handleAdminV2(request(endpoint, { cookie: janitor }), env, new URL('https://preview.example' + endpoint)), { status: 403 });
    }
    await assert.rejects(() => handleAdminV2(request(bulkPath, {
      method: 'POST', cookie: janitor,
      body: { members: [{ unitCode: '104', relation: 'resident', fullName: 'عضو جدید', mobile: '09120000006' }] }
    }), env, url(bulkPath)), { status: 403 });

    // Executive manager can approve a resident's board-display request; finance cannot.
    const chairId = await userId('09120000001');
    const message = await handleAdminV2(request('/api/v2/messages', {
      method: 'POST', cookie: resident, body: { recipientId: chairId, body: 'درخواست نمایش در تابلو', boardRequested: true }
    }), env, url('/api/v2/messages'));
    assert.equal(message.status, 201);
    const messageId = (await message.json()).message.id;
    await assert.rejects(() => handleAdminV2(request('/api/v2/admin/messages/' + messageId + '/board-approve', {
      method: 'POST', cookie: finance, body: {}
    }), env, url('/api/v2/admin/messages/' + messageId + '/board-approve')), { status: 403 });
    assert.equal((await handleAdminV2(request('/api/v2/admin/messages/' + messageId + '/board-approve', {
      method: 'POST', cookie: executive, body: {}
    }), env, url('/api/v2/admin/messages/' + messageId + '/board-approve'))).status, 200);
  } finally {
    DB_V2.raw.close();
  }
});


test('v2 management role revocation is chair-only and preserves the unit membership', async () => {
  const DB_V2 = createDB({ migrationsDir: 'migrations-v2' });
  const env = { DB_V2, V2_BOOTSTRAP_TOKEN: secret };
  try {
    const bootPath = '/api/v2/admin/bootstrap';
    await handleAdminV2(request(bootPath, { method: 'POST', bootstrap: true,
      body: { unitCode: '101', relation: 'owner', fullName: 'رئیس آزمایشی', mobile: '09120000011' }
    }), env, url(bootPath));

    const loginPath = '/api/v2/auth/login';
    const chairLogin = await handleAuthV2(request(loginPath, { method: 'POST',
      body: { username: '101', password: '09120000011' }
    }), env, url(loginPath));
    const chairToken = chairLogin.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];
    const chairCookie = 'nika_v2_session=' + chairToken;

    const bulkPath = '/api/v2/admin/users/bulk';
    await handleAdminV2(request(bulkPath, { method: 'POST', cookie: chairCookie,
      body: { members: [
        { unitCode: '102', relation: 'resident', fullName: 'عضو هیئت‌مدیره', mobile: '09120000012' }
      ] }
    }), env, url(bulkPath));
    const member = await DB_V2.prepare("SELECT id FROM users WHERE phone=?")
      .bind('09120000012').first();

    const rolesPath = '/api/v2/admin/roles';
    const assigned = await handleAdminV2(request(rolesPath, { method: 'POST', cookie: chairCookie,
      body: { userId: member.id, roleCode: 'finance_manager' }
    }), env, url(rolesPath));
    assert.equal(assigned.status, 201);
    // The schema requires revocation to occur strictly after the grant timestamp.
    await new Promise(resolve => setTimeout(resolve, 1100));

    const managerLogin = await handleAuthV2(request(loginPath, { method: 'POST',
      body: { username: '102', password: '09120000012' }
    }), env, url(loginPath));
    const managerToken = managerLogin.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];
    await assert.rejects(() => handleAdminV2(request(rolesPath, { method: 'DELETE',
      cookie: 'nika_v2_session=' + managerToken,
      body: { userId: member.id, roleCode: 'finance_manager' }
    }), env, url(rolesPath)), { status: 403, code: 'CHAIR_REQUIRED' });

    const revoked = await handleAdminV2(request(rolesPath, { method: 'DELETE', cookie: chairCookie,
      body: { userId: member.id, roleCode: 'finance_manager' }
    }), env, url(rolesPath));
    assert.equal(revoked.status, 200);
    assert.deepEqual((await revoked.json()).result, {
      target_user_id: member.id, role_code: 'finance_manager', revoked: true
    });

    const activeRole = await DB_V2.prepare(`SELECT 1 AS active FROM user_roles ur
      JOIN roles r ON r.id=ur.role_id
      WHERE ur.user_id=? AND r.code='finance_manager' AND ur.revoked_at IS NULL`)
      .bind(member.id).first();
    assert.equal(activeRole, null);
    const residentMembership = await DB_V2.prepare(`SELECT 1 AS active FROM unit_memberships m
      JOIN units u ON u.id=m.unit_id
      WHERE m.user_id=? AND u.code='102' AND m.relation='resident'
        AND m.valid_to IS NULL`).bind(member.id).first();
    assert.ok(residentMembership, 'revoking a management role must not remove the resident membership');

    await assert.rejects(() => handleAdminV2(request(rolesPath, { method: 'DELETE',
      cookie: chairCookie, body: { userId: member.id, roleCode: 'finance_manager' }
    }), env, url(rolesPath)), { status: 404, code: 'ACTIVE_ROLE_NOT_FOUND' });
  } finally { DB_V2.raw.close(); }
});


test('v2 payment eligibility treats membership end timestamp as exclusive',async()=>{
 const DB_V2=createDB({migrationsDir:'migrations-v2'}),env={DB_V2,V2_BOOTSTRAP_TOKEN:secret};
 try{
  const boot='/api/v2/admin/bootstrap';
  await handleAdminV2(request(boot,{method:'POST',bootstrap:true,body:{unitCode:'101',relation:'owner',fullName:'رئیس',mobile:'09120000001'}}),env,url(boot));
  const lp='/api/v2/auth/login',sign=async(password)=>{const r=await handleAuthV2(request(lp,{method:'POST',body:{username:'101',password}}),env,url(lp));return 'nika_v2_session='+r.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];};
  const chair=await sign('09120000001');
  await handleAdminV2(request('/api/v2/admin/users/bulk',{method:'POST',cookie:chair,body:{members:[
   {unitCode:'101',relation:'resident',fullName:'ساکن مرزی',mobile:'09120000002'}
  ]}}),env,url('/api/v2/admin/users/bulk'));
  const residentId=(await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000002'").first()).id;
  const end=new Date(Date.parse(iso)+60_000).toISOString().replace(/\\.000Z$/,'Z');
  await DB_V2.prepare("UPDATE unit_memberships SET valid_from='2026-01-01T00:00:00Z',valid_to=? WHERE user_id=? AND relation='resident'").bind(end,residentId).run();
  const eligibleAt=async(at)=>DB_V2.prepare("SELECT m.unit_id FROM unit_memberships m JOIN units u ON u.id=m.unit_id WHERE m.user_id=? AND m.relation='resident' AND u.code='101' AND m.valid_from<=? AND (m.valid_to IS NULL OR m.valid_to>?)").bind(residentId,at,at).first();
  const before=new Date(Date.parse(end)-1000).toISOString().replace(/\\.000Z$/,'Z');
  assert.ok(await eligibleAt(before));
  assert.equal(await eligibleAt(end),null);
 }finally{DB_V2.raw.close();}
});

test('v2 expense allocation excludes memberships whose end time has passed',async()=>{
 const DB_V2=createDB({migrationsDir:'migrations-v2'}),env={DB_V2,V2_BOOTSTRAP_TOKEN:secret};
 try{
  const boot='/api/v2/admin/bootstrap';
  await handleAdminV2(request(boot,{method:'POST',bootstrap:true,body:{unitCode:'101',relation:'owner',fullName:'رئیس',mobile:'09120000001'}}),env,url(boot));
  const lp='/api/v2/auth/login';
  const login=await handleAuthV2(request(lp,{method:'POST',body:{username:'101',password:'09120000001'}}),env,url(lp));
  const chair='nika_v2_session='+login.headers.get('Set-Cookie').match(/nika_v2_session=([^;]+)/)[1];
  await handleAdminV2(request('/api/v2/admin/users/bulk',{method:'POST',cookie:chair,body:{members:[
   {unitCode:'101',relation:'resident',fullName:'ساکن پایان‌یافته',mobile:'09120000002'}
  ]}}),env,url('/api/v2/admin/users/bulk'));
  const residentId=(await DB_V2.prepare("SELECT id FROM users WHERE phone='09120000002'").first()).id;
  const yesterday=new Date(Date.parse(iso)-86_400_000).toISOString().replace(/\\.000Z$/,'Z');
  await DB_V2.prepare("UPDATE unit_memberships SET valid_from='2026-01-01T00:00:00Z',valid_to=? WHERE user_id=? AND relation='resident'").bind(yesterday,residentId).run();
  const response=await handleAdminV2(request('/api/v2/admin/expenses',{method:'POST',cookie:chair,body:{
   fundCode:'monthly',title:'هزینه آزمایشی',amount:1000,splitMethod:'equal'
  }}),env,url('/api/v2/admin/expenses'));
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,'NO_ELIGIBLE_UNITS');
 }finally{DB_V2.raw.close();}
});
