// رابط مستقل ورود و راه‌اندازی اولیه نسخه ۲؛ بدون fallback به API قدیمی
const $ = id => document.getElementById(id);
const form = $('v2Login'), status = $('v2Config'), errorBox = $('v2Error');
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
  form.classList.add('v2-hide');
  $('v2Session').classList.remove('v2-hide');
  $('v2Logout').classList.remove('v2-hide');
  const memberships = (user.unit_memberships || []).map(x => x.unit_code || x.unitCode).filter(Boolean);
  $('v2Session').textContent = [user.full_name || 'کاربر', 'نام کاربری: ' + user.username,
    'نقش‌ها: ' + ((user.roles || []).join('، ') || 'بدون نقش'),
    memberships.length ? 'واحد: ' + memberships.join('، ') : 'عضویت واحد ثبت نشده'].join(' | ');
  status.textContent = 'ورود به نسخه آزمایشی برقرار است.';
  const isChair = (user.roles || []).includes('chair');
  $('v2BulkPanel').classList.toggle('v2-hide', !isChair);
  $('v2RolesPanel').classList.toggle('v2-hide', !isChair);
  if (isChair) loadRoleUsers();
}
function showLogin(message = '') {
  $('v2Session').classList.add('v2-hide');
  $('v2Logout').classList.add('v2-hide');
  $('v2BulkPanel').classList.add('v2-hide');
  $('v2RolesPanel').classList.add('v2-hide');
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
  } catch (error) { output.textContent = error.message; }
  finally { button.disabled = false; }
});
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
    $('v2Username').value = unitCode; $('v2Password').value = mobile;
    error.textContent = 'حساب رئیس اولیه ساخته شد؛ اکنون وارد شوید.';
    error.style.color = '#16845b';
    form.classList.remove('v2-hide');
    $('v2Bootstrap').closest('details').open = false;
  } catch (e) { error.textContent = e.message; error.style.color = '#b42318'; }
  finally { button.disabled = false; }
});
(async () => {
  try { const data = await call('/me'); showSession(data.user); }
  catch (error) { status.textContent = error.message; showLogin(error.message); }
})();
