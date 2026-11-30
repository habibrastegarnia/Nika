import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../public/v2-preview.html', import.meta.url), 'utf8');
const js = await readFile(new URL('../public/js/v2-preview.js', import.meta.url), 'utf8');

test('v2 preview page is separate and loads its dedicated client', () => {
  assert.match(html, /ورود آزمایشی نسخه ۲/);
  assert.match(html, /\/js\/v2-preview\.js/);
  assert.doesNotMatch(html, /src="\/js\/main\.js/);
});

test('v2 preview client uses only isolated v2 auth endpoints', () => {
  assert.match(js, /\/api\/v2\/auth/);
  assert.match(js, /\/login/);
  assert.match(js, /\/me/);
  assert.match(js, /\/logout/);
  assert.doesNotMatch(js, /fetch\('\/api\/(login|me|logout)/);
  assert.match(js, /V2_DATABASE_NOT_CONFIGURED/);
  assert.match(js, /X-Nika-Client/);
});

test('initial chair bootstrap form calls only the dedicated admin bootstrap route', () => {
  assert.match(html, /v2BootstrapToken/);
  assert.match(html, /v2ChairUnit/);
  assert.match(js, /\/api\/v2\/admin\/bootstrap/);
  assert.match(js, /X-Nika-Bootstrap/);
  assert.match(js, /v2ChairRelation/);
  assert.match(js, /v2ChairMobile/);
});


test('v2 preview provides chair-only bulk enrollment UI and uses the isolated admin endpoint', () => {
  assert.match(html, /v2BulkData/);
  assert.match(html, /v2BulkSubmit/);
  assert.match(js, /\/api\/v2\/admin\/users\/bulk/);
  assert.match(js, /data\.result\.residents[\s\S]*?await loadRoleUsers\(\)/);
  assert.match(js, /roles \|\| \[\]/);
  assert.match(js, /parseBulkRows/);
  assert.match(js, /unitCode, relation, fullName, mobile/);
});

test('v2 preview exposes chair-only role management through isolated admin endpoints', () => {
  assert.match(html, /v2RolesPanel/);
  assert.match(html, /v2RoleUser/);
  assert.match(html, /v2RoleChoice/);
  assert.match(js, /\/api\/v2\/admin\/users/);
  assert.match(js, /\/api\/v2\/admin\/roles/);
  assert.match(js, /method: revoke \? 'DELETE' : 'POST'/);
  assert.match(js, /includes\('chair'\)/);
});

test('v2 preview exposes chair transfer and member replacement controls', () => {
  assert.match(html, /v2ChairTransferPanel/);
  assert.match(html, /v2Successor/);
  assert.match(html, /v2ReplacePanel/);
  assert.match(html, /v2ReplaceEffectiveAt/);
  assert.match(js, /\/api\/v2\/admin\/chair\/transfer/);
  assert.match(js, /successorUserId/);
  assert.match(js, /\/api\/v2\/admin\/members\/replace/);
  assert.match(js, /former_account_preserved/);
  assert.match(html, /v2ReplaceCurrent/);
  assert.match(js, /showReplaceCurrent/);
  assert.match(js, /عضو فعلی:/);
  assert.match(js, /includes\('chair'\)/);
});


test('v2 preview exposes separate monthly and ownership fund rate controls', () => {
  assert.match(html, /v2FinancePanel/);
  assert.match(html, /v2MonthlyRate/);
  assert.match(html, /v2OwnerRate/);
  assert.match(js, /finance-settings/);
  assert.match(js, /saveFundRate\('monthly'\)/);
  assert.match(js, /saveFundRate\('owner'\)/);
  assert.match(js, /loadFinanceSettings/);
});

test('v2 preview includes monthly and ownership charge issuance controls',()=>{
 assert.match(html,/v2ChargePanel/);assert.match(html,/v2ChargeFund/);assert.match(html,/v2ChargePeriod/);
 assert.match(js,/charges\/preview/);assert.match(js,/charges\/issue/);assert.match(js,/currentChargePreview/);
});

test('v2 preview includes personal payment and finance review controls',()=>{assert.match(html,/v2PaymentsPanel/);assert.match(html,/v2PaymentReviewPanel/);assert.match(js,/\/api\/v2\/payments/);assert.match(js,/loadPendingPayments/);});

test('v2 preview includes expense creation and approval panel',()=>{assert.match(html,/v2ExpensesPanel/);assert.match(js,/\/api\/v2\/admin\/expenses/);assert.match(js,/\/api\/v2\/admin\/expenses\//);});

test('v2 preview includes separate miscellaneous cash transaction entry and chair review controls',()=>{
 assert.match(html,/v2CashTransactionForm/);assert.match(html,/v2CashDirection/);assert.match(html,/v2CashPending/);
 assert.match(js,/cash-transactions/);assert.match(js,/otherCashIn/);assert.match(js,/otherCashOut/);
 assert.match(js,/v2CashSubmit/);assert.match(js,/v2CashRefresh/);
 assert.match(js,/v2CashTransactionForm[^\n]*!isChair/);
});

test('v2 preview provides chair-only opening cash balance entry and displays actual fund balance',()=>{
 assert.match(html,/v2OpeningPanel/);assert.match(html,/v2OpeningAmount/);assert.match(html,/v2OpeningDate/);
 assert.match(js,/fund-opening-balances/);assert.match(js,/cashBalance/);assert.match(js,/v2OpeningPanel/);
});

test('v2 preview communications UI exposes request tracking, private messages and moderated noticeboard', () => {
  for (const id of ['v2CommsPanel','v2RequestSubmit','v2RequestRefresh','v2RequestManager',
    'v2MessageSend','v2MessageBox','v2MessageBoard','v2NoticeRefresh','v2NoticeCompose',
    'v2RulesManage','v2ResolutionManage']) assert.match(html, new RegExp('id="' + id + '"'));
  assert.match(js, /\/api\/v2\/requests/);
  assert.match(js, /\/api\/v2\/messages/);
  assert.match(js, /\/api\/v2\/admin\/messages\//);
  assert.match(js, /board-approve/);
  assert.match(js, /\/api\/v2\/notices/);
  assert.match(js, /\/api\/v2\/rules/);
  assert.match(js, /\/api\/v2\/resolutions/);
  assert.match(js, /canModerateBoard/);
  assert.match(js, /canWriteBoard/);
  assert.match(js, /canManageRequests/);
});

test('v2 preview financial audit and cash ledger controls use their dedicated admin endpoints', () => {
  for (const id of ['v2AuditLoad','v2AuditStatus','v2AuditResults','v2LedgerDirection',
    'v2LedgerStatus','v2LedgerFrom','v2LedgerTo']) assert.match(html, new RegExp('id="' + id + '"'));
  assert.match(js, /\/api\/v2\/admin\/financial-audit/);
  assert.match(js, /\/api\/v2\/admin\/cash-ledger/);
  assert.match(js, /loadFinancialAudit/);
  assert.match(js, /loadCashLedger/);
});

test('v2 preview hides one-time chair bootstrap after it has already been completed', () => {
  assert.match(js, /\/api\/v2\/admin\/bootstrap\/status/);
  assert.match(js, /setup\.initialized/);
  assert.match(js, /v2Bootstrap'\)\.closest\('details'\)\.classList\.add\('v2-hide'\)/);
  assert.match(js, /BOOTSTRAP_FORBIDDEN/);
});
