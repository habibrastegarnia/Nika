// رابط مستقل ورود و راه‌اندازی اولیه نسخه ۲؛ بدون fallback به API قدیمی
const $ = id => document.getElementById(id);
const form = $('v2Login'), status = $('v2Config'), errorBox = $('v2Error');
let activeUser = null;
async function request(url, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      method: options.method || 'GET', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Nika-Client': '1', ...(options.headers || {}) },
      body: options.body ? JSON.stringify(options.body) : undefined
    });
  } catch { throw new Error('ارتباط با سرور برقرار نشد؛ اتصال اینترنت را بررسی کنید.'); }
  let data = {};
  try { data = await response.json(); } catch {}
  if (!response.ok) throw new Error(data.message || (data.error === 'V2_DATABASE_NOT_CONFIGURED'
    ? 'پایگاه داده مستقل نسخه آزمایشی هنوز متصل نشده است.'
    : data.error === 'BOOTSTRAP_FORBIDDEN' ? 'کلید راه‌اندازی معتبر نیست.'
    : data.error === 'BOOTSTRAP_NOT_COMPLETED' ? 'راه‌اندازی انجام نشد؛ ممکن است قبلاً انجام شده باشد.'
    : 'درخواست انجام نشد.'));
  return data;
}
const call = (path, options = {}) => request('/api/v2/auth' + path, options);
function showSession(user) {
  activeUser = user;
  form.classList.add('v2-hide');
  $('v2Session').classList.remove('v2-hide');
  $('v2Logout').classList.remove('v2-hide');
  const memberships = (user.unit_memberships || []).map(x => x.unit_code || x.unitCode).filter(Boolean);
  $('v2Session').textContent = [user.full_name || 'کاربر', 'نام کاربری: ' + user.username,
    'نقش‌ها: ' + ((user.roles || []).join('، ') || 'بدون نقش'),
    memberships.length ? 'واحد: ' + memberships.join('، ') : 'عضویت واحد ثبت نشده'].join(' | ');
  status.textContent = 'ورود به نسخه آزمایشی برقرار است.';
  const isChair = (user.roles || []).includes('chair');
  const commRoles=user.roles||[],canModerateBoard=commRoles.some(x=>['chair','board_member','exec_manager'].includes(x));
  const canWriteBoard=commRoles.some(x=>['chair','board_member'].includes(x));
  const canManageRequests=canModerateBoard||commRoles.includes('finance_manager');
  $('v2CommsPanel').classList.remove('v2-hide');
  $('v2RequestManager').classList.toggle('v2-hide',!canManageRequests);
  $('v2NoticeCompose').classList.toggle('v2-hide',!canModerateBoard);
  $('v2RulesManage').classList.toggle('v2-hide',!canWriteBoard);
  $('v2ResolutionManage').classList.toggle('v2-hide',!canWriteBoard);
  loadCommunications();
  const canReviewPayments=isChair||(user.roles||[]).includes('finance_manager');
  $('v2PaymentsPanel').classList.remove('v2-hide');
  $('v2PaymentReviewPanel').classList.toggle('v2-hide',!canReviewPayments);
  loadMyPayments();if(canReviewPayments)loadPendingPayments();
  $('v2BulkPanel').classList.toggle('v2-hide', !isChair);
  $('v2RolesPanel').classList.toggle('v2-hide', !isChair);
  $('v2ChairTransferPanel').classList.toggle('v2-hide', !isChair);
  $('v2ReplacePanel').classList.toggle('v2-hide', !isChair);
  $('v2BuildingPanel').classList.toggle('v2-hide', !isChair);
  $('v2FinancePanel').classList.toggle('v2-hide', !isChair);
  $('v2ChargePanel').classList.toggle('v2-hide', !isChair);
  $('v2ExpensesPanel').classList.toggle('v2-hide', !canReviewPayments);
  $('v2CashTransactionForm').classList.toggle('v2-hide', !isChair && !(user.roles || []).includes('finance_manager'));
  $('v2ReportsPanel').classList.toggle('v2-hide', !canReviewPayments);
  $('v2OpeningPanel').classList.toggle('v2-hide', !isChair);
  if(canReviewPayments)loadFinancialReport();
  if(canReviewPayments)loadExpenses();
  if(canReviewPayments)loadCashTransactions();
  if (isChair) loadFinanceSettings();
  if (isChair) loadBuildingProfile();
  if (isChair) loadRoleUsers();
}
function showLogin(message = '') {
  activeUser = null;
  $('v2PaymentsPanel').classList.add('v2-hide');$('v2PaymentReviewPanel').classList.add('v2-hide');$('v2CommsPanel').classList.add('v2-hide');
  $('v2Session').classList.add('v2-hide');
  $('v2Logout').classList.add('v2-hide');
  $('v2BulkPanel').classList.add('v2-hide');
  $('v2RolesPanel').classList.add('v2-hide');
  $('v2ChairTransferPanel').classList.add('v2-hide');
  $('v2ReplacePanel').classList.add('v2-hide');
  $('v2BuildingPanel').classList.add('v2-hide');
  $('v2FinancePanel').classList.add('v2-hide');
  $('v2ChargePanel').classList.add('v2-hide');$('v2ExpensesPanel').classList.add('v2-hide');$('v2ReportsPanel').classList.add('v2-hide');$('v2OpeningPanel').classList.add('v2-hide');$('v2CashTransactionForm').classList.add('v2-hide');
  form.classList.remove('v2-hide');
  errorBox.textContent = message;
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('v2Submit'); button.disabled = true; errorBox.textContent = '';
  try {
    const data = await call('/login', { method: 'POST', body: {
      username: $('v2Username').value.trim(), password: $('v2Password').value
    }});
    $('v2Password').value = ''; showSession(data.user);
  } catch (error) { errorBox.textContent = error.message; }
  finally { button.disabled = false; }
});

function normalizeDigits(value) {
  return value.replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}
function parseBulkRows() {
  const lines = $('v2BulkData').value.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  if (!lines.length || lines.length > 64) throw new Error('تعداد ردیف‌ها باید بین ۱ تا ۶۴ باشد.');
  const seen = new Set();
  return lines.map((line, index) => {
    const cells = line.split(',').map(x => x.trim());
    if (cells.length !== 4) throw new Error('ساختار ردیف ' + (index + 1) + ' درست نیست؛ چهار ستون لازم است.');
    const [unitCode, relation, fullName, mobileRaw] = cells;
    const unit = normalizeDigits(unitCode);
    const mobile = normalizeDigits(mobileRaw).replace(/[\s-]/g, '');
    if (!/^([1-8])0[1-4]$/.test(unit) || !['owner','resident'].includes(relation) ||
        fullName.length < 2 || fullName.length > 120 || !/^\d{8,15}$/.test(mobile)) {
      throw new Error('اطلاعات ردیف ' + (index + 1) + ' معتبر نیست.');
    }
    const key = unit + ':' + relation;
    if (seen.has(key)) throw new Error('برای واحد ' + unit + ' نوع عضویت تکراری است.');
    seen.add(key);
    return { unitCode: unit, relation, fullName, mobile };
  });
}
$('v2BulkSubmit').addEventListener('click', async () => {
  const button = $('v2BulkSubmit'), output = $('v2BulkStatus');
  button.disabled = true; output.style.color = '#b42318';
  try {
    const members = parseBulkRows();
    output.textContent = members.length + ' کاربر آماده ثبت است؛ در حال ارسال…';
    const data = await request('/api/v2/admin/users/bulk', {
      method: 'POST', body: { members }
    });
    output.style.color = '#16845b';
    output.textContent = 'ثبت موفق: ' + data.result.created + ' کاربر (' +
      data.result.owners + ' مالک و ' + data.result.residents + ' ساکن).';
    await loadRoleUsers();
  } catch (error) { output.textContent = error.message; }
  finally { button.disabled = false; }
});

const roleLabels = {
  board_member: 'عضو هیئت‌مدیره', exec_manager: 'مدیر اجرایی',
  finance_manager: 'مدیر مالی', janitor: 'سرایدار',
  owner: 'مالک واحد', resident: 'ساکن واحد', chair: 'رئیس هیئت‌مدیره'
};
let roleUsers = [];
async function loadRoleUsers() {
  const output = $('v2RoleStatus'), select = $('v2RoleUser');
  try {
    output.textContent = 'در حال دریافت فهرست کاربران…';
    const data = await request('/api/v2/admin/users');
    roleUsers = data.users || [];
    const successor = $('v2Successor');
    const previousSuccessor = successor.value;
    successor.replaceChildren(new Option('انتخاب جانشین', ''));
    roleUsers.forEach(user => {
      if (!(user.roles || []).includes('chair')) successor.add(new Option(user.unit_code + ' | ' + user.full_name, String(user.id)));
    });
    if (previousSuccessor) successor.value = previousSuccessor;
    select.replaceChildren(new Option('انتخاب کاربر', ''));
    roleUsers.forEach(user => {
      const relation = user.relation === 'owner' ? 'مالک' : 'ساکن';
      select.add(new Option(user.unit_code + ' | ' + user.full_name + ' (' + relation + ')', String(user.id)));
    });
    output.textContent = roleUsers.length ? roleUsers.length + ' عضویت فعال دریافت شد.' : 'هنوز کاربری ثبت نشده است.';
    showSelectedRoles();
    showReplaceCurrent();
  } catch (error) { output.textContent = error.message; }
}
function showReplaceCurrent() {
  const unitCode = normalizeDigits($('v2ReplaceUnit').value.trim());
  const relation = $('v2ReplaceRelation').value;
  const current = roleUsers.find(x => normalizeDigits(String(x.unit_code)) === unitCode && x.relation === relation);
  $('v2ReplaceCurrent').textContent = current
    ? 'عضو فعلی: ' + current.full_name + (relation === 'owner' ? ' (مالک)' : ' (ساکن)') + '، واحد ' + unitCode
    : unitCode ? 'برای این واحد و نوع عضویت، عضو فعال در فهرست فعلی پیدا نشد.' : 'با انتخاب واحد و نوع عضویت، فرد فعلی نمایش داده می‌شود.';
}
$('v2ReplaceUnit').addEventListener('input', showReplaceCurrent);
$('v2ReplaceRelation').addEventListener('change', showReplaceCurrent);

function showSelectedRoles() {
  const user = roleUsers.find(x => String(x.id) === $('v2RoleUser').value);
  $('v2RoleCurrent').textContent = user
    ? 'نقش‌های فعلی: ' + (user.roles.map(code => roleLabels[code] || code).join('، ') || 'بدون نقش مدیریتی')
    : '';
}
$('v2RoleUser').addEventListener('change', showSelectedRoles);
$('v2RoleRefresh').addEventListener('click', loadRoleUsers);
async function changeRole(revoke) {
  const userId = Number($('v2RoleUser').value), roleCode = $('v2RoleChoice').value;
  const output = $('v2RoleStatus'), buttons = [$('v2RoleAssign'), $('v2RoleRevoke')];
  if (!userId) { output.textContent = 'ابتدا یک کاربر انتخاب کنید.'; return; }
  buttons.forEach(button => button.disabled = true);
  try {
    await request('/api/v2/admin/roles', {
      method: revoke ? 'DELETE' : 'POST', body: { userId, roleCode }
    });
    output.textContent = revoke ? 'نقش انتخاب‌شده لغو شد.' : 'نقش با موفقیت واگذار شد.';
    await loadRoleUsers();
    $('v2RoleUser').value = String(userId); showSelectedRoles();
  } catch (error) { output.textContent = error.message; }
  finally { buttons.forEach(button => button.disabled = false); }
}
$('v2RoleAssign').addEventListener('click', () => changeRole(false));
$('v2RoleRevoke').addEventListener('click', () => changeRole(true));
$('v2Logout').addEventListener('click', async () => {
  try { await call('/logout', { method: 'POST' }); showLogin(); status.textContent = 'از حساب آزمایشی خارج شدید.'; }
  catch (error) { status.textContent = error.message; }
});
$('v2Bootstrap').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('v2BootstrapSubmit'), error = $('v2BootstrapError');
  button.disabled = true; error.textContent = '';
  const token = $('v2BootstrapToken').value;
  const unitCode = $('v2ChairUnit').value.trim();
  const mobile = $('v2ChairMobile').value.trim();
  try {
    await request('/api/v2/admin/bootstrap', { method: 'POST', headers: { 'X-Nika-Bootstrap': token }, body: {
      unitCode, relation: $('v2ChairRelation').value,
      fullName: $('v2ChairName').value.trim(), mobile
    }});
    $('v2BootstrapToken').value = '';
    $('v2Bootstrap').closest('details').classList.add('v2-hide');
    $('v2Username').value = unitCode; $('v2Password').value = mobile;
    error.textContent = 'حساب رئیس اولیه ساخته شد؛ اکنون وارد شوید.';
    error.style.color = '#16845b';
    form.classList.remove('v2-hide');
    $('v2Bootstrap').closest('details').open = false;
  } catch (e) { error.textContent = e.message; error.style.color = '#b42318'; }
  finally { button.disabled = false; }
});
(async () => {
  try {
    const setup = await request('/api/v2/admin/bootstrap/status');
    if (setup.initialized) $('v2Bootstrap').closest('details').classList.add('v2-hide');
  } catch {}
  try { const data = await call('/me'); showSession(data.user); }
  catch (error) { status.textContent = error.message; showLogin(error.message); }
})();

function localDateTimeValue(date) {
  const pad = value => String(value).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth()+1) + '-' + pad(date.getDate()) +
    'T' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}
$('v2ReplaceEffectiveAt').value = localDateTimeValue(new Date());
$('v2TransferSubmit').addEventListener('click', async () => {
  const button = $('v2TransferSubmit'), output = $('v2TransferStatus');
  const successorUserId = Number($('v2Successor').value);
  if (!successorUserId) { output.textContent = 'ابتدا جانشین را انتخاب کنید.'; return; }
  if (!confirm('با انتقال ریاست، دسترسی رئیس فعلی به این سمت پایان می‌یابد. ادامه می‌دهید؟')) return;
  button.disabled = true; output.textContent = 'در حال انتقال ریاست…';
  try {
    await request('/api/v2/admin/chair/transfer', { method: 'POST', body: { successorUserId } });
    output.textContent = 'ریاست با موفقیت منتقل شد.';
    const current = await call('/me');
    showSession(current.user);
  } catch (error) { output.textContent = error.message; }
  finally { button.disabled = false; }
});
$('v2ReplaceSubmit').addEventListener('click', async () => {
  const button = $('v2ReplaceSubmit'), output = $('v2ReplaceStatus');
  const unitCode = normalizeDigits($('v2ReplaceUnit').value.trim());
  const mobile = normalizeDigits($('v2ReplaceMobile').value.trim()).replace(/[\s-]/g, '');
  const fullName = $('v2ReplaceName').value.trim();
  const dateValue = $('v2ReplaceEffectiveAt').value;
  if (!/^([1-8])0[1-4]$/.test(unitCode) || fullName.length < 2 || !/^\d{8,15}$/.test(mobile) || !dateValue) {
    output.textContent = 'شماره واحد، نام، موبایل و تاریخ اجرا را درست وارد کنید.'; return;
  }
  if (!confirm('عضویت فعلی پایان می‌یابد؛ حساب و سوابق مالی فرد قبلی حفظ خواهد شد. جایگزینی انجام شود؟')) return;
  button.disabled = true; output.textContent = 'در حال ثبت جایگزینی…';
  try {
    const effectiveAt = new Date(dateValue).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const data = await request('/api/v2/admin/members/replace', { method: 'POST', body: {
      unitCode, relation: $('v2ReplaceRelation').value, fullName, mobile, effectiveAt
    }});
    output.textContent = data.result.former_account_preserved
      ? 'جایگزینی ثبت شد؛ حساب و سوابق فرد قبلی حفظ شده است.' : 'جایگزینی ثبت شد.';
    await loadRoleUsers();
  } catch (error) { output.textContent = error.message; }
  finally { button.disabled = false; }
});


async function loadBuildingProfile() {
  const output = $('v2BuildingStatus');
  try {
    const data = await request('/api/v2/admin/building');
    const b = data.building || {};
    $('v2BuildingName').value = b.building_name || '';
    $('v2BuildingAddress').value = b.address || '';
    $('v2BuildingType').value = b.building_type || 'mixed';
    $('v2BuildingNotes').value = b.notes || '';
    output.textContent = 'ساختار ساختمان: ' + b.floors + ' طبقه، هر طبقه ' + b.units_per_floor + ' واحد.';
  } catch (error) { output.textContent = error.message; }
}
$('v2BuildingSave').addEventListener('click', async () => {
  const button = $('v2BuildingSave'), output = $('v2BuildingStatus');
  button.disabled = true;
  try {
    await request('/api/v2/admin/building', { method: 'PUT', body: {
      buildingName: $('v2BuildingName').value,
      address: $('v2BuildingAddress').value,
      buildingType: $('v2BuildingType').value,
      notes: $('v2BuildingNotes').value
    }});
    output.textContent = 'مشخصات ساختمان ذخیره شد.';
    await loadBuildingProfile();
  } catch (error) { output.textContent = error.message; }
  finally { button.disabled = false; }
});
async function loadBuildingUnits() {
  const output = $('v2UnitsList');
  output.textContent = 'در حال دریافت فهرست واحدها…';
  try {
    const data = await request('/api/v2/admin/units');
    output.replaceChildren();
    (data.units || []).forEach(unit => {
      const row = document.createElement('div');
      row.style.cssText = 'border:1px solid #e4e7ec;border-radius:10px;padding:10px;margin:8px 0;background:#fff';
      const title = document.createElement('strong');
      title.textContent = 'واحد ' + unit.code + ' | طبقه ' + unit.floor + ' | ' + (unit.member_count || 0) + ' عضو';
      const details = document.createElement('div');
      details.textContent = unit.members || 'مالک یا ساکن ثبت نشده';
      const controls = document.createElement('div');
      controls.style.cssText = 'display:flex;gap:8px;align-items:center;margin-top:8px';
      const area = document.createElement('input');
      area.className = 'v2-field'; area.style.margin = '0'; area.style.width = '42%';
      area.type = 'number'; area.min = '1'; area.step = '0.1';
      area.placeholder = 'متراژ'; area.value = unit.area_sqm ?? '';
      const state = document.createElement('select');
      state.className = 'v2-field'; state.style.margin = '0'; state.style.width = '32%';
      state.add(new Option('فعال','active')); state.add(new Option('غیرفعال','inactive')); state.value = unit.status;
      const save = document.createElement('button');
      save.className = 'v2-btn'; save.style.width = '26%'; save.textContent = 'ذخیره';
      save.addEventListener('click', async () => {
        save.disabled = true;
        try {
          await request('/api/v2/admin/units/' + unit.code, { method: 'PATCH', body: {
            areaSqm: area.value === '' ? null : Number(area.value), status: state.value
          }});
          save.textContent = 'ثبت شد';
        } catch (error) { save.textContent = error.message; }
        finally { save.disabled = false; }
      });
      controls.append(area,state,save); row.append(title,details,controls); output.append(row);
    });
    if (!(data.units || []).length) output.textContent = 'واحدی یافت نشد.';
  } catch (error) { output.textContent = error.message; }
}
$('v2UnitsRefresh').addEventListener('click', loadBuildingUnits);


function formatToman(value) {
  return Number(value).toLocaleString('fa-IR') + ' تومان';
}
async function loadFinanceSettings() {
  const output = $('v2FinanceStatus');
  try {
    const data = await request('/api/v2/admin/finance-settings');
    const funds = data.funds || [];
    const monthly = funds.find(x => x.code === 'monthly');
    const owner = funds.find(x => x.code === 'owner');
    if (monthly?.amount_per_unit) $('v2MonthlyRate').value = monthly.amount_per_unit;
    if (owner?.amount_per_unit) $('v2OwnerRate').value = owner.amount_per_unit;
    if (monthly?.valid_from) $('v2MonthlyFrom').value = monthly.valid_from;
    if (owner?.valid_from) $('v2OwnerFrom').value = owner.valid_from;
    const history = $('v2FinanceHistory');
    history.replaceChildren();
    funds.forEach(fund => {
      const row = document.createElement('p');
      row.textContent = (fund.title || fund.code) + ': ' +
        (fund.amount_per_unit ? formatToman(fund.amount_per_unit) + ' از ' + fund.valid_from : 'هنوز نرخی ثبت نشده است');
      history.append(row);
    });
    output.textContent = 'نرخ‌های ثبت‌شده بارگذاری شد. هر دو صندوق مستقل هستند.';
  } catch (error) { output.textContent = error.message; }
}
async function saveFundRate(code) {
  const monthly = code === 'monthly';
  const amountInput = $(monthly ? 'v2MonthlyRate' : 'v2OwnerRate');
  const dateInput = $(monthly ? 'v2MonthlyFrom' : 'v2OwnerFrom');
  const button = $(monthly ? 'v2MonthlySave' : 'v2OwnerSave');
  const output = $('v2FinanceStatus');
  const amountPerUnit = Number(normalizeDigits(amountInput.value.trim()));
  const validFrom = dateInput.value;
  if (!Number.isSafeInteger(amountPerUnit) || amountPerUnit <= 0 || !validFrom) {
    output.textContent = 'مبلغ مثبت و تاریخ شروع را وارد کنید.'; return;
  }
  if (!confirm('نرخ جدید از تاریخ انتخاب‌شده برای هر واحد ثبت شود؟ نرخ قبلی برای سوابق حفظ می‌شود.')) return;
  button.disabled = true;
  try {
    await request('/api/v2/admin/finance-settings', { method: 'PUT', body: {
      fundCode: code, amountPerUnit, validFrom
    }});
    output.textContent = 'نرخ جدید با موفقیت ثبت شد.';
    await loadFinanceSettings();
  } catch (error) { output.textContent = error.message; }
  finally { button.disabled = false; }
}
$('v2MonthlySave').addEventListener('click', () => saveFundRate('monthly'));
$('v2OwnerSave').addEventListener('click', () => saveFundRate('owner'));

let currentChargePreview=null;
async function previewCharges(){
 const fundCode=$('v2ChargeFund').value,period=$('v2ChargePeriod').value,out=$('v2ChargePreviewResult'),button=$('v2ChargeIssue');
 button.disabled=true;currentChargePreview=null;
 if(!period){out.textContent='ماه شارژ را انتخاب کنید.';return;}
 out.textContent='در حال بررسی واحدها و نرخ معتبر…';
 try{
  const data=await request('/api/v2/admin/charges/preview?fundCode='+encodeURIComponent(fundCode)+'&period='+encodeURIComponent(period));
  currentChargePreview=data;
  out.textContent='نرخ هر واحد: '+formatToman(data.rate.amountPerUnit)+' | واحدهای فعال: '+data.activeUnitCount+' | واجد شرایط: '+data.eligibleUnitCount+' | قبلاً صادرشده: '+data.alreadyIssuedCount+' | قابل صدور: '+data.toIssueCount+' | جمع کل: '+formatToman(data.totalAmount)+(data.missingMembershipUnits.length?' | فاقد عضو واجد شرایط در تمام ماه: '+data.missingMembershipUnits.join('، '):'');
  button.disabled=data.toIssueCount===0;
 }catch(e){out.textContent=e.message;}
}
$('v2ChargePreview').addEventListener('click',previewCharges);
$('v2ChargeFund').addEventListener('change',()=>{currentChargePreview=null;$('v2ChargeIssue').disabled=true;});
$('v2ChargePeriod').addEventListener('change',()=>{currentChargePreview=null;$('v2ChargeIssue').disabled=true;});
$('v2ChargeIssue').addEventListener('click',async()=>{
 if(!currentChargePreview||!currentChargePreview.toIssueCount)return;
 const p=currentChargePreview,button=$('v2ChargeIssue'),out=$('v2ChargeStatus');
 if(!confirm('برای '+p.toIssueCount+' واحد، جمعاً '+formatToman(p.totalAmount)+' شارژ صادر شود؟'))return;
 button.disabled=true;out.textContent='در حال صدور شارژ و ثبت بدهی‌ها…';
 try{
  const result=await request('/api/v2/admin/charges/issue',{method:'POST',body:{fundCode:p.fundCode,period:p.period}});
  out.textContent='صدور انجام شد: '+result.created+' بدهی ثبت شد؛ مبلغ کل '+formatToman(result.totalAmount)+'.';
  await previewCharges();
 }catch(e){out.textContent=e.message;button.disabled=false;}
});

const paymentLabels={recorded:'در انتظار بررسی',verified:'تأیید شده',rejected:'رد شده'};
async function loadMyPayments(){
 try{
  const d=await request('/api/v2/payments/me'),out=$('v2PaymentHistory');out.replaceChildren();
  const heading=(value)=>{const h=document.createElement('strong');h.textContent=value;out.append(h);};
  const line=(value)=>{const p=document.createElement('p');p.style.cssText='margin:6px 0;padding:7px 0;border-bottom:1px solid #eaecf0';p.textContent=value;out.append(p);};
  heading('خلاصه حساب');(d.balances||[]).forEach(x=>{const net=x.billed-x.paid,state=net>0?'بدهکار '+formatToman(net):net<0?'بستانکار '+formatToman(-net):'تسویه';line((x.fund_code==='monthly'?'شارژ ماهانه: ':'شارژ مالکانه: ')+state+' | کل بدهی: '+formatToman(x.billed)+' | پرداخت تأییدشده: '+formatToman(x.paid));});
  heading('جزئیات بدهی‌ها و سهم هزینه‌ها');
  if(!(d.liabilities||[]).length)line('هنوز بدهی یا سهم هزینه‌ای برای حساب شما ثبت نشده است.');
  (d.liabilities||[]).forEach(x=>{const outstanding=x.billed_amount-x.allocated_amount;line((x.fund_code==='monthly'?'صندوق ماهانه':'صندوق مالکانه')+' | '+(x.source_type==='charge'?'شارژ دوره ':'سهم هزینه ')+x.description+' | مبلغ: '+formatToman(x.billed_amount)+' | پرداخت تخصیص‌یافته: '+formatToman(x.allocated_amount)+' | مانده: '+formatToman(outstanding));});
  heading('سوابق پرداخت‌های شما');
  if(!(d.payments||[]).length)line('پرداختی ثبت نشده است.');
  (d.payments||[]).forEach(p=>{
   line('پرداخت شماره '+p.id+' | '+(p.fund_code==='monthly'?'شارژ ماهانه':'شارژ مالکانه')+' | تاریخ: '+p.paid_at+' | مبلغ: '+formatToman(p.amount)+' | روش: '+p.method+' | وضعیت: '+paymentLabels[p.status]+' | تخصیص‌یافته: '+formatToman(p.allocated_amount));
   const parts=(d.allocations||[]).filter(a=>a.payment_id===p.id);
   if(parts.length)parts.forEach(a=>line('  ↳ '+(a.source_type==='charge'?'شارژ دوره ':'هزینه ')+a.description+': '+formatToman(a.amount)));
   else line('  ↳ هنوز به بدهی مشخصی تخصیص نیافته است.');
  });
 }catch(e){$('v2PaymentHistory').textContent=e.message;}
}
$('v2PaymentSubmit').addEventListener('click',async()=>{const b=$('v2PaymentSubmit'),o=$('v2PaymentStatus'),amount=Number($('v2PaymentAmount').value);if(!Number.isSafeInteger(amount)||amount<=0){o.textContent='مبلغ معتبر وارد کنید.';return;}b.disabled=true;try{const d=await request('/api/v2/payments',{method:'POST',body:{fundCode:$('v2PaymentFund').value,amount,method:$('v2PaymentMethod').value}});o.textContent='پرداخت شماره '+d.payment.id+' ثبت شد و در انتظار تأیید است.';$('v2PaymentAmount').value='';await loadMyPayments();}catch(e){o.textContent=e.message;}finally{b.disabled=false;}});
async function loadPendingPayments(){const o=$('v2PaymentPending');o.textContent='در حال دریافت…';try{const d=await request('/api/v2/admin/payments');o.replaceChildren();if(!d.payments.length){o.textContent='پرداخت در انتظار بررسی وجود ندارد.';return;}d.payments.forEach(p=>{const row=document.createElement('div'),label=document.createElement('span'),b=document.createElement('button');label.textContent='#'+p.id+' | واحد '+p.unit_code+' | '+p.payer_name+' | '+p.fund_code+' | '+formatToman(p.amount)+' | '+p.method;b.type='button';b.className='v2-btn';b.textContent='تأیید پرداخت';b.addEventListener('click',async()=>{if(!confirm('پرداخت شماره '+p.id+' تأیید شود؟'))return;b.disabled=true;try{const r=await request('/api/v2/admin/payments/'+p.id+'/verify',{method:'POST',body:{}});label.textContent+=' | تأیید شد؛ تخصیص '+formatToman(r.allocatedAmount)+'؛ بستانکاری '+formatToman(r.remainingCredit);b.remove();await loadPendingPayments();}catch(e){label.textContent+=' | '+e.message;b.disabled=false;}});row.append(label,b);o.append(row);});}catch(e){o.textContent=e.message;}}
$('v2PaymentRefresh').addEventListener('click',loadPendingPayments);

$('v2ExpenseSubmit').addEventListener('click',async()=>{const b=$('v2ExpenseSubmit'),o=$('v2ExpenseStatus'),amount=Number($('v2ExpenseAmount').value),title=$('v2ExpenseTitle').value.trim();if(!title||!Number.isSafeInteger(amount)||amount<=0){o.textContent='شرح و مبلغ معتبر وارد کنید.';return;}b.disabled=true;try{const d=await request('/api/v2/admin/expenses',{method:'POST',body:{fundCode:$('v2ExpenseFund').value,title,amount,splitMethod:$('v2ExpenseSplit').value}});o.textContent='هزینه شماره '+d.expense.id+' ثبت شد و در انتظار تأیید رئیس است.';$('v2ExpenseTitle').value='';$('v2ExpenseAmount').value='';await loadExpenses();}catch(e){o.textContent=e.message;}finally{b.disabled=false;}});
async function loadExpenses(){
 const o=$('v2ExpenseList');o.textContent='در حال دریافت هزینه‌ها…';
 try{
  const d=await request('/api/v2/admin/expenses');o.replaceChildren();
  if(!d.expenses.length)o.textContent='هزینه‌ای ثبت نشده است.';
  d.expenses.forEach(x=>{
   const row=document.createElement('div'),label=document.createElement('span');
   label.textContent='#'+x.id+' '+x.title+' — '+formatToman(x.total_amount)+' — '+x.status+' — پرداخت واقعی تأییدشده: '+formatToman(x.disbursed_amount||0);
   row.append(label);
   if(x.status==='pending_approval'&&(activeUser?.roles||[]).includes('chair')){
    const b=document.createElement('button');b.type='button';b.className='v2-btn';b.textContent='تأیید هزینه';
    b.addEventListener('click',async()=>{if(!confirm('هزینه «'+x.title+'» تأیید شود؟'))return;try{await request('/api/v2/admin/expenses/'+x.id+'/approve',{method:'POST',body:{}});await loadExpenses();}catch(e){label.textContent+=' — '+e.message;}});
    row.append(b);
   }
   if(x.status==='approved'){
    const b=document.createElement('button');b.type='button';b.className='v2-btn';b.textContent='ثبت پرداخت واقعی';
    b.addEventListener('click',async()=>{
     const amount=Number(prompt('مبلغ پرداخت‌شده از صندوق (تومان):',String(x.total_amount-Number(x.disbursed_amount||0))));
     if(!Number.isSafeInteger(amount)||amount<=0)return;
     const method=prompt('روش پرداخت را وارد کنید: cash / card / transfer / other','transfer');
     if(!['cash','card','transfer','other'].includes(method))return;
     try{await request('/api/v2/admin/expenses/'+x.id+'/disbursements',{method:'POST',body:{amount,method}});await loadExpenses();await loadDisbursements();}catch(e){label.textContent+=' — '+e.message;}
    });row.append(b);
   }
   o.append(row);
  });
  await loadDisbursements();
  await loadCashTransactions();
 }catch(e){o.textContent=e.message;}
}
async function loadDisbursements(){
 const o=$('v2DisbursementList');if(!o)return;o.textContent='در حال دریافت پرداخت‌های واقعی در انتظار تأیید…';
 try{
  const d=await request('/api/v2/admin/disbursements?status=recorded');o.replaceChildren();
  if(!d.disbursements.length){o.textContent='پرداخت واقعی در انتظار تأییدی وجود ندارد.';return;}
  d.disbursements.forEach(x=>{
   const row=document.createElement('div'),label=document.createElement('span');
   label.textContent='#'+x.id+' | '+x.title+' | '+x.fund_code+' | '+formatToman(x.amount)+' | ثبت‌کننده: '+x.recorder_name;
   row.append(label);
   if((activeUser?.roles||[]).includes('chair')){
    const b=document.createElement('button');b.type='button';b.className='v2-btn';b.textContent='تأیید خروج وجه';
    b.addEventListener('click',async()=>{if(!confirm('پرداخت واقعی '+formatToman(x.amount)+' تأیید شود؟'))return;try{await request('/api/v2/admin/disbursements/'+x.id+'/verify',{method:'POST',body:{}});await loadExpenses();await loadFinancialReport();}catch(e){label.textContent+=' — '+e.message;}});
    row.append(b);
   }
   o.append(row);
  });
 }catch(e){o.textContent=e.message;}
}

async function loadCashTransactions(){
 const output=$('v2CashPending');if(!output)return;output.textContent='در حال دریافت گردش‌های متفرقه…';
 try{
  const data=await request('/api/v2/admin/cash-transactions?status=recorded');output.replaceChildren();
  if(!data.transactions.length){output.textContent='گردش متفرقه در انتظار بررسی وجود ندارد.';return;}
  data.transactions.forEach(item=>{
   const row=document.createElement('div'),label=document.createElement('span');
   const direction=item.direction==='income'?'دریافت':'پرداخت';
   const fund=item.fund_code==='monthly'?'شارژ ماهانه':'شارژ مالکانه';
   label.textContent='#'+item.id+' | '+direction+' | '+fund+' | '+item.title+' | '+formatToman(item.amount)+' | '+item.occurred_at+' | ثبت‌کننده: '+item.recorder_name;
   row.append(label);
   if((activeUser?.roles||[]).includes('chair')){
    const verify=document.createElement('button');verify.type='button';verify.className='v2-btn';verify.textContent='تأیید گردش';
    verify.addEventListener('click',async()=>{if(!confirm('این گردش نقدی تأیید شود؟'))return;try{await request('/api/v2/admin/cash-transactions/'+item.id+'/verify',{method:'POST',body:{}});await loadCashTransactions();await loadFinancialReport();}catch(e){label.textContent+=' — '+e.message;}});
    const reject=document.createElement('button');reject.type='button';reject.className='v2-btn';reject.style.background='#475467';reject.textContent='رد گردش';
    reject.addEventListener('click',async()=>{const reason=prompt('دلیل رد گردش را وارد کنید:');if(!reason)return;try{await request('/api/v2/admin/cash-transactions/'+item.id+'/reject',{method:'POST',body:{reason}});await loadCashTransactions();}catch(e){label.textContent+=' — '+e.message;}});
    row.append(verify,reject);
   }
   output.append(row);
  });
 }catch(e){output.textContent=e.message;}
}
async function loadFinancialReport(){
 const status=$('v2ReportStatus'),fundsBox=$('v2ReportFunds'),accountsBox=$('v2ReportAccounts');
 status.textContent='در حال تهیه گزارش…';fundsBox.replaceChildren();accountsBox.replaceChildren();
 const params=new URLSearchParams({fundCode:$('v2ReportFund').value});
 if($('v2ReportFrom').value)params.set('from',$('v2ReportFrom').value);
 if($('v2ReportTo').value)params.set('to',$('v2ReportTo').value);
 try{
  const data=await request('/api/v2/admin/reports/financial?'+params.toString());
  const title=document.createElement('h3');title.textContent='خلاصه صندوق‌ها';fundsBox.append(title);
  (data.funds||[]).forEach(f=>{
   const card=document.createElement('div');card.style.cssText='border:1px solid #e4e7ec;border-radius:10px;padding:12px;margin:8px 0;background:#fff';
   const name=document.createElement('strong');name.textContent=f.fundCode==='monthly'?'صندوق شارژ ماهانه':'صندوق شارژ مالکانه';
   const info=document.createElement('p');info.textContent='بدهی ثبت‌شده: '+formatToman(f.billed)+' | پرداخت تأییدشده: '+formatToman(f.paid)+' | تخصیص به بدهی: '+formatToman(f.allocated);
   const net=document.createElement('p');net.textContent='خالص مطالبات: '+formatToman(f.netBalance)+' | دارای خالص بدهی: '+f.debtorCount+' | دارای خالص بستانکاری: '+f.creditorCount;
   const cash=document.createElement('p');cash.textContent='ورودی نقدی: شارژهای تأییدشده '+formatToman(f.paymentCashIn)+' + سایر دریافت‌ها '+formatToman(f.otherCashIn)+' = '+formatToman(f.cashIn);
   const cashOut=document.createElement('p');cashOut.textContent='خروجی نقدی: پرداخت هزینه‌ها '+formatToman(f.expenseCashOut)+' + سایر پرداخت‌ها '+formatToman(f.otherCashOut)+' = '+formatToman(f.cashOut);
   const movement=document.createElement('p');movement.textContent='خالص گردش نقدی بازه: '+formatToman(f.cashMovement);
   const balance=document.createElement('p');balance.textContent=f.cashBalance===null?'موجودی واقعی صندوق: برای این تاریخ موجودی افتتاحیه ثبت نشده است.':'موجودی واقعی تا '+data.to+': '+formatToman(f.cashBalance)+' (موجودی افتتاحیه '+formatToman(f.cashOpeningBalance)+' در تاریخ '+f.cashOpeningDate+')';
   card.append(name,info,net,cash,cashOut,movement,balance);fundsBox.append(card);
  });
  const heading=document.createElement('h3');heading.textContent='ریز وضعیت مالی اشخاص به تفکیک واحد';accountsBox.append(heading);
  (data.accounts||[]).forEach(a=>{
   const row=document.createElement('div');row.style.cssText='border-bottom:1px solid #eaecf0;padding:9px 2px';
   const relation=a.relation==='owner'?'مالک':'ساکن',fund=a.fundCode==='monthly'?'ماهانه':'مالکانه';
   const state=a.balance>0?'خالص بازه بدهکار '+formatToman(a.balance):a.balance<0?'خالص بازه بستانکار '+formatToman(-a.balance):'خالص بازه: تسویه';
   row.textContent='واحد '+a.unitCode+' | '+relation+' '+a.fullName+' | '+fund+' | بدهی: '+formatToman(a.billed)+' | پرداخت: '+formatToman(a.paid)+' | '+state;
   accountsBox.append(row);
  });
  if(!(data.accounts||[]).length){const empty=document.createElement('p');empty.textContent='در بازه انتخاب‌شده سابقه مالی ثبت نشده است.';accountsBox.append(empty);}
  status.textContent='گزارش به‌روزرسانی شد. بازه: '+data.from+' تا '+data.to;
 }catch(e){status.textContent=e.message;}
}

async function loadFinancialAudit(){
 const status=$('v2AuditStatus'),output=$('v2AuditResults');
 status.textContent='در حال کنترل اطلاعات مالی…';output.replaceChildren();
 try{
  const data=await request('/api/v2/admin/financial-audit');
  (data.checks||[]).forEach(check=>{
   const row=document.createElement('div');row.style.cssText='border-bottom:1px solid #eaecf0;padding:9px 2px';
   const title=document.createElement('strong');title.textContent=(check.ok?'✓ ':'⚠ ')+check.title;
   const count=document.createElement('p');count.textContent=check.count===0?'موردی پیدا نشد.':'تعداد موارد نیازمند بررسی: '+check.count;
   row.append(title,count);
   (check.samples||[]).forEach(sample=>{const detail=document.createElement('small');detail.style.display='block';detail.textContent='شناسه '+sample.reference+' | مقدار ثبت‌شده: '+sample.actual+' | مقدار مورد انتظار: '+sample.expected;row.append(detail);});
   output.append(row);
  });
  status.textContent=data.passed?'کنترل کامل شد؛ مغایرتی در موارد بررسی‌شده پیدا نشد.':'کنترل کامل شد؛ '+data.issueCount+' مورد نیازمند بررسی پیدا شد.';
 }catch(e){status.textContent=e.message;}
}
async function loadCashLedger(){
 const status=$('v2LedgerStatusText'),output=$('v2LedgerRows'),summary=$('v2LedgerCashSummary');status.textContent='در حال دریافت سوابق…';output.replaceChildren();summary.replaceChildren();
 const params=new URLSearchParams({fundCode:$('v2LedgerFund').value,direction:$('v2LedgerDirection').value,status:$('v2LedgerStatus').value});
 if($('v2LedgerFrom').value)params.set('from',$('v2LedgerFrom').value);if($('v2LedgerTo').value)params.set('to',$('v2LedgerTo').value);
 try{
  const data=await request('/api/v2/admin/cash-ledger?'+params.toString());
  (data.cashSummary||[]).forEach(fund=>{
   const card=document.createElement('div');card.style.cssText='border:1px solid #e4e7ec;border-radius:10px;padding:12px;margin:8px 0';
   const title=document.createElement('strong');title.textContent=fund.fundCode==='monthly'?'خلاصه صندوق شارژ ماهانه':'خلاصه صندوق شارژ مالکانه';card.append(title);
   [['موجودی افتتاحیه',fund.openingBalance===null?'ثبت نشده':formatToman(fund.openingBalance)+(fund.openingDate?' (از '+fund.openingDate+')':'')],['دریافت از پرداخت شارژ',formatToman(fund.paymentIn)],['سایر دریافت‌های تأییدشده',formatToman(fund.otherIn)],['پرداخت هزینه‌های مصوب',formatToman(fund.expenseOut)],['سایر برداشت‌های تأییدشده',formatToman(fund.otherOut)],['خالص گردش بازه',formatToman(fund.periodMovement)],['موجودی پایان تا '+data.to,fund.closingBalance===null?'نامشخص؛ موجودی افتتاحیه ثبت نشده':formatToman(fund.closingBalance)]].forEach(([label,value])=>{const line=document.createElement('div');line.style.cssText='display:flex;justify-content:space-between;gap:12px;padding:4px 0';const a=document.createElement('span');a.textContent=label;const b=document.createElement('strong');b.textContent=value;line.append(a,b);card.append(line);});summary.append(card);
  });
  if(!data.transactions.length){status.textContent='در این بازه گردش مالی‌ای پیدا نشد؛ خلاصه موجودی صندوق‌ها در بالا نمایش داده شده است.';return;}
  data.transactions.forEach(item=>{const row=document.createElement('div');row.style.cssText='border-bottom:1px solid #eaecf0;padding:10px 2px';const type=item.source_type==='payment'?'پرداخت شارژ':item.source_type==='expense_disbursement'?'پرداخت هزینه':'گردش متفرقه';const direction=item.direction==='income'?'دریافت':'پرداخت';const fund=item.fund_code==='monthly'?'شارژ ماهانه':'شارژ مالکانه';const state=item.status==='verified'?'تأییدشده':item.status==='rejected'?'ردشده':'در انتظار بررسی';row.textContent=item.occurred_at+' | '+fund+' | '+direction+' | '+type+' | '+item.title+' | '+formatToman(item.amount)+' | '+item.method+' | '+state+' | ثبت‌کننده: '+(item.recorder_name||'—')+' | بررسی‌کننده: '+(item.reviewer_name||'—')+' | '+item.reference;output.append(row);});
  status.textContent=data.transactions.length+' گردش نمایش داده شد (حداکثر ۵۰۰ مورد).';
 }catch(e){status.textContent=e.message;}
}
async function loadUnitFinancialAccount(){
 const status=$('v2AccountStatus'),output=$('v2AccountResults');status.textContent='در حال دریافت سوابق حساب…';output.replaceChildren();
 const unitCode=$('v2AccountUnit').value,relation=$('v2AccountRelation').value;
 try{
  const data=await request('/api/v2/admin/financial-accounts?unitCode='+encodeURIComponent(unitCode)+'&relation='+encodeURIComponent(relation));
  if(!data.accounts.length){status.textContent='برای این واحد، سابقه‌ای از این نوع عضویت ثبت نشده است.';return;}
  data.accounts.forEach(account=>{
   const card=document.createElement('section');card.style.cssText='border:1px solid #e4e7ec;border-radius:10px;padding:12px;margin:10px 0;background:#fff';
   const heading=document.createElement('strong');heading.textContent=account.fullName+' | '+(account.relation==='owner'?'مالک':'ساکن')+' واحد '+account.unitCode;card.append(heading);
   const period=document.createElement('p');period.textContent='دوره عضویت: '+account.validFrom+' تا '+(account.validTo||'اکنون')+' | وضعیت حساب: '+account.userStatus;card.append(period);
   (account.balances||[]).forEach(x=>{const p=document.createElement('p');p.textContent=(x.fundCode==='monthly'?'صندوق شارژ ماهانه':'صندوق شارژ مالکانه')+' | بدهی: '+formatToman(x.billed)+' | پرداخت تأییدشده: '+formatToman(x.paid)+' | تخصیص‌یافته: '+formatToman(x.allocated)+' | مانده بدهی: '+formatToman(x.outstanding)+' | بستانکاری: '+formatToman(x.credit);card.append(p);});
   const lh=document.createElement('strong');lh.textContent='ریز بدهی‌ها و سهم هزینه‌ها';card.append(lh);
   if(!(account.liabilities||[]).length){const p=document.createElement('p');p.textContent='بدهی ثبت‌شده‌ای وجود ندارد.';card.append(p);}
   (account.liabilities||[]).forEach(x=>{const p=document.createElement('p');p.textContent=(x.fund_code==='monthly'?'ماهانه':'مالکانه')+' | '+(x.source_type==='charge'?'شارژ ':'سهم هزینه ')+x.description+' | مبلغ '+formatToman(x.billed_amount)+' | تخصیص '+formatToman(x.allocated_amount);card.append(p);});
   const ph=document.createElement('strong');ph.textContent='سوابق پرداخت';card.append(ph);
   if(!(account.payments||[]).length){const p=document.createElement('p');p.textContent='پرداختی ثبت نشده است.';card.append(p);}
   (account.payments||[]).forEach(pmt=>{const p=document.createElement('p');p.textContent='#'+pmt.id+' | '+pmt.paid_at+' | '+(pmt.fund_code==='monthly'?'ماهانه':'مالکانه')+' | '+formatToman(pmt.amount)+' | '+paymentLabels[pmt.status]+' | تخصیص '+formatToman(pmt.allocated_amount);card.append(p);
    (account.allocations||[]).filter(a=>a.payment_id===pmt.id).forEach(a=>{const detail=document.createElement('p');detail.style.marginRight='16px';detail.textContent='↳ '+(a.source_type==='charge'?'شارژ ':'هزینه ')+a.description+': '+formatToman(a.amount);card.append(detail);});
   });
   output.append(card);
  });
  status.textContent=data.accounts.length+' سابقه عضویت و حساب نمایش داده شد؛ سوابق اشخاص قبلی حذف نشده است.';
 }catch(e){status.textContent=e.message;}
}
$('v2AccountLoad').addEventListener('click',loadUnitFinancialAccount);
$('v2ReportLoad').addEventListener('click',loadFinancialReport);
$('v2AuditLoad').addEventListener('click',loadFinancialAudit);
$('v2ReportFund').addEventListener('change',loadFinancialReport);
$('v2CashRefresh').addEventListener('click',loadCashTransactions);
$('v2CashSubmit').addEventListener('click',async()=>{
 const status=$('v2CashStatus'),rawAmount=$('v2CashAmount').value.trim(),amount=Number(rawAmount),title=$('v2CashTitle').value.trim();
 const occurredRaw=$('v2CashDate').value,occurredAt=occurredRaw?new Date(occurredRaw).toISOString():undefined;
 if(!title||title.length<3||rawAmount===''||!Number.isSafeInteger(amount)||amount<=0){status.textContent='شرح و مبلغ معتبر وارد کنید.';return;}
 if(!confirm('این گردش متفرقه برای بررسی رئیس ثبت شود؟'))return;
 status.textContent='در حال ثبت…';
 try{
  await request('/api/v2/admin/cash-transactions',{method:'POST',body:{fundCode:$('v2CashFund').value,direction:$('v2CashDirection').value,title,amount,method:$('v2CashMethod').value,occurredAt}});
  status.textContent='گردش ثبت شد و در انتظار تأیید رئیس است.';
  $('v2CashTitle').value='';$('v2CashAmount').value='';await loadCashTransactions();
 }catch(e){status.textContent=e.message;}
});
$('v2OpeningSubmit').addEventListener('click',async()=>{
 const status=$('v2OpeningStatus');
 const fundCode=$('v2OpeningFund').value,rawAmount=$('v2OpeningAmount').value.trim(),amount=Number(rawAmount),effectiveFrom=$('v2OpeningDate').value;
 if(rawAmount===''||!Number.isSafeInteger(amount)||amount<0||!effectiveFrom){status.textContent='مبلغ و تاریخ معتبر را وارد کنید.';return;}
 if(!confirm('موجودی افتتاحیه '+(fundCode==='monthly'?'صندوق شارژ ماهانه':'صندوق شارژ مالکانه')+' به مبلغ '+formatToman(amount)+' در تاریخ '+effectiveFrom+' ثبت شود؟ ثبت قابل ویرایش یا حذف نیست.'))return;
 status.textContent='در حال ثبت…';
 try{
  await request('/api/v2/admin/fund-opening-balances',{method:'POST',body:{fundCode,amount,effectiveFrom}});
  status.textContent='موجودی افتتاحیه ثبت شد.';
  $('v2OpeningAmount').value='';
  await loadFinancialReport();
 }catch(e){status.textContent=e.message;}
});

$('v2LedgerLoad').addEventListener('click',loadCashLedger);


function commLine(container,text){
 const row=document.createElement('div');row.style.cssText='border-bottom:1px solid #eaecf0;padding:9px 2px;white-space:pre-wrap;line-height:1.9';row.textContent=text;container.append(row);return row;
}
async function loadCommunications(){
 await Promise.allSettled([loadV2Requests(),loadV2Messages(),loadV2Notices(),loadV2Rules(),loadV2Resolutions(),loadMessageRecipients()]);
}
async function loadV2Requests(){
 const own=$('v2RequestList'),managed=$('v2RequestManagerList');own.replaceChildren();managed.replaceChildren();
 try{
  const data=await request('/api/v2/requests');
  const labels={open:'ثبت‌شده',in_progress:'در حال پیگیری',done:'انجام‌شده',rejected:'ردشده'};
  (data.requests||[]).forEach(item=>{
   const text='واحد '+(item.unit_code||'—')+' | '+(item.kind==='suggestion'?'پیشنهاد':'درخواست')+' | '+item.title+'\n'+(item.body||'')+'\nوضعیت: '+(labels[item.status]||item.status)+(item.response?'\nپاسخ مدیریت: '+item.response:'');
   commLine(own,text);
   if(activeUser&&(activeUser.roles||[]).some(x=>['chair','board_member','exec_manager','finance_manager'].includes(x))){
    const row=commLine(managed,'#'+item.id+' | واحد '+(item.unit_code||'—')+' | '+item.title+' | '+(labels[item.status]||item.status));
    const select=document.createElement('select');select.className='v2-field';select.innerHTML='<option value="open">ثبت‌شده</option><option value="in_progress">در حال پیگیری</option><option value="done">انجام‌شده</option><option value="rejected">ردشده</option>';select.value=item.status;
    const response=document.createElement('input');response.className='v2-field';response.placeholder='پاسخ یا توضیح برای درخواست‌دهنده';response.maxLength=2000;response.value=item.response||'';
    const save=document.createElement('button');save.className='v2-btn';save.type='button';save.textContent='ذخیره پیگیری';
    save.addEventListener('click',async()=>{save.disabled=true;try{await request('/api/v2/admin/requests/'+item.id,{method:'PATCH',body:{status:select.value,response:response.value}});await loadV2Requests();}catch(e){save.textContent=e.message;save.disabled=false;}});
    row.append(select,response,save);
   }
  });
  if(!(data.requests||[]).length){commLine(own,'هنوز درخواستی ثبت نشده است.');}
 }catch(e){commLine(own,e.message);}
}
async function loadMessageRecipients(){
 const select=$('v2MessageRecipient');if(!select)return;select.replaceChildren();
 try{
  const data=await request('/api/v2/message-recipients');
  (data.recipients||[]).forEach(x=>{const option=document.createElement('option');option.value=x.id;option.textContent=x.full_name+' — '+(x.role_code==='resident'?'واحد '+(x.unit_code||'')+' (مالک/ساکن)':({chair:'رئیس هیئت‌مدیره',board_member:'عضو هیئت‌مدیره',exec_manager:'مدیر اجرایی',finance_manager:'مدیر مالی'}[x.role_code]||'مدیر'));select.append(option);});
  if(!select.options.length){const option=document.createElement('option');option.value='';option.textContent='مدیر فعالی برای دریافت پیام ثبت نشده است';select.append(option);}
 }catch(e){const option=document.createElement('option');option.value='';option.textContent=e.message;select.append(option);}
}
async function loadV2Messages(){
 const out=$('v2MessageList');out.replaceChildren();
 try{
  const box=$('v2MessageBox').value,data=await request('/api/v2/messages?box='+box);
  (data.messages||[]).forEach(item=>{
   const incoming=item.recipient_id===activeUser.id;
   const row=commLine(out,(incoming?'از: '+item.sender_name:'به: '+item.recipient_name)+' | '+item.created_at+'\n'+item.body+(item.board_requested?'\nدرخواست انتشار در تابلو: '+(item.board_approved_at?'تأیید شده':'در انتظار تأیید'):''));
   if(item.board_requested&&!item.board_approved_at&&(activeUser.roles||[]).some(x=>['chair','board_member','exec_manager'].includes(x))){
    const approve=document.createElement('button');approve.className='v2-btn';approve.type='button';approve.textContent='تأیید انتشار در تابلو';
    approve.addEventListener('click',async()=>{approve.disabled=true;try{await request('/api/v2/admin/messages/'+item.id+'/board-approve',{method:'POST',body:{}});await loadV2Messages();await loadV2Notices();}catch(e){approve.textContent=e.message;approve.disabled=false;}});row.append(approve);
   }
  });
  if(!(data.messages||[]).length)commLine(out,'پیامی در این صندوق وجود ندارد.');
 }catch(e){commLine(out,e.message);}
}
async function loadV2Notices(){
 const out=$('v2NoticeList');out.replaceChildren();
 try{const data=await request('/api/v2/notices');(data.notices||[]).forEach(n=>commLine(out,n.created_at+' | '+n.title+'\n'+n.body));if(!data.notices.length)commLine(out,'تابلوی ساختمان هنوز اطلاعیه‌ای ندارد.');}catch(e){commLine(out,e.message);}
}
async function loadV2Rules(){
 const out=$('v2RuleList');out.replaceChildren();
 try{const data=await request('/api/v2/rules');(data.rules||[]).forEach(x=>commLine(out,x.title+'\n'+x.body));if(!data.rules.length)commLine(out,'مقرراتی ثبت نشده است.');}catch(e){commLine(out,e.message);}
}
async function loadV2Resolutions(){
 const out=$('v2ResolutionList');out.replaceChildren();const labels={open:'باز',in_progress:'در حال اجرا',done:'انجام‌شده',cancelled:'لغوشده'};
 try{
  const data=await request('/api/v2/resolutions');(data.resolutions||[]).forEach(x=>{
   const row=commLine(out,'جلسه '+x.meeting_date+' | '+x.title+'\n'+x.body+'\nمسئول: '+(x.responsible_name||'تعیین نشده')+' | مهلت: '+(x.due_date||'—')+' | وضعیت: '+(labels[x.status]||x.status));
   if((activeUser.roles||[]).some(r=>['chair','board_member'].includes(r))){
    const select=document.createElement('select');select.className='v2-field';Object.entries(labels).forEach(([v,l])=>{const o=document.createElement('option');o.value=v;o.textContent=l;select.append(o);});select.value=x.status;
    const save=document.createElement('button');save.className='v2-btn';save.type='button';save.textContent='به‌روزرسانی وضعیت';
    save.addEventListener('click',async()=>{save.disabled=true;try{await request('/api/v2/resolutions/'+x.id,{method:'PATCH',body:{status:select.value}});await loadV2Resolutions();}catch(e){save.textContent=e.message;save.disabled=false;}});row.append(select,save);
   }
  });if(!data.resolutions.length)commLine(out,'مصوبه‌ای ثبت نشده است.');
 }catch(e){commLine(out,e.message);}
}
$('v2RequestSubmit').addEventListener('click',async()=>{
 const status=$('v2RequestStatus'),title=$('v2RequestTitle').value.trim(),body=$('v2RequestBody').value.trim();
 if(title.length<3){status.textContent='عنوان درخواست را وارد کنید.';return;}status.textContent='در حال ثبت…';
 try{await request('/api/v2/requests',{method:'POST',body:{title,body,category:$('v2RequestCategory').value,kind:$('v2RequestKind').value}});status.textContent='درخواست یا پیشنهاد ثبت شد.';$('v2RequestTitle').value='';$('v2RequestBody').value='';await loadV2Requests();}catch(e){status.textContent=e.message;}
});
$('v2RequestRefresh').addEventListener('click',loadV2Requests);
$('v2MessageSend').addEventListener('click',async()=>{
 const status=$('v2MessageStatus'),recipientId=Number($('v2MessageRecipient').value),body=$('v2MessageBody').value.trim();
 if(!recipientId||!body){status.textContent='گیرنده و متن پیام را مشخص کنید.';return;}status.textContent='در حال ارسال…';
 try{await request('/api/v2/messages',{method:'POST',body:{recipientId,body,boardRequested:$('v2MessageBoard').checked}});status.textContent='پیام ارسال شد.';$('v2MessageBody').value='';$('v2MessageBoard').checked=false;await loadV2Messages();}catch(e){status.textContent=e.message;}
});
$('v2MessageRefresh').addEventListener('click',loadV2Messages);$('v2MessageBox').addEventListener('change',loadV2Messages);
$('v2NoticeRefresh').addEventListener('click',loadV2Notices);
$('v2NoticeSubmit').addEventListener('click',async()=>{const status=$('v2NoticeStatus');try{await request('/api/v2/notices',{method:'POST',body:{title:$('v2NoticeTitle').value.trim(),body:$('v2NoticeBody').value.trim()}});status.textContent='اطلاعیه منتشر شد.';$('v2NoticeTitle').value='';$('v2NoticeBody').value='';await loadV2Notices();}catch(e){status.textContent=e.message;}});
$('v2RuleRefresh').addEventListener('click',loadV2Rules);
$('v2RuleSubmit').addEventListener('click',async()=>{const status=$('v2RuleStatus');try{await request('/api/v2/rules',{method:'POST',body:{title:$('v2RuleTitle').value.trim(),body:$('v2RuleBody').value.trim()}});status.textContent='مقرره ثبت شد.';$('v2RuleTitle').value='';$('v2RuleBody').value='';await loadV2Rules();}catch(e){status.textContent=e.message;}});
$('v2ResolutionRefresh').addEventListener('click',loadV2Resolutions);
$('v2ResolutionSubmit').addEventListener('click',async()=>{const status=$('v2ResolutionStatus');try{await request('/api/v2/resolutions',{method:'POST',body:{meetingDate:$('v2ResolutionDate').value,title:$('v2ResolutionTitle').value.trim(),body:$('v2ResolutionBody').value.trim(),dueDate:$('v2ResolutionDue').value||null}});status.textContent='مصوبه ثبت شد.';$('v2ResolutionTitle').value='';$('v2ResolutionBody').value='';await loadV2Resolutions();}catch(e){status.textContent=e.message;}});
