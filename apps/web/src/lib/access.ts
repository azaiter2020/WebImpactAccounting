/**
 * What the signed-in user may use, for showing only those screens. The API checks
 * every request against the roles held now; the token's copy can be 15 minutes old,
 * so the app re-reads them from GET /api/v1/me (on load, on returning to the tab,
 * every minute and after each token refresh).
 */

export type Access = {
  roles: string[];
  permissions: string[];
  /** Modules switched off for the company (GET /me); unknown until /me answers. */
  modulesOff?: string[];
};

/**
 * What each module switch covers, by how a permission's name starts (API services/modules.ts): one two
 * modules cover is there while either is on. Names not covered are always on.
 */
/** The list of items is there for whoever sells or buys, with stock or without. */
const ITEMS = ['inventory.item.read', 'inventory.item.create'];
const MODULE_COVERS: Record<string, readonly string[]> = {
  ledger: ['accounting.journal', 'accounting.report', 'accounting.recurring', 'accounting.amortization', 'accounting.fx', 'accounting.postingrule', 'report'],
  receivables: ['ar', 'sales', ...ITEMS], payables: ['ap', 'purchase', ...ITEMS], crm: ['crm', 'ar.customer', 'sales.quotation', 'sales.price', ...ITEMS],
  cash: ['cash', 'accounting.reconcile'], inventory: ['inventory'], manufacturing: ['manufacturing'], assets: ['assets'], payroll: ['payroll'],
  projects: ['projects'], budgets: ['budget'], tax: ['tax'], consolidation: ['consolidation'], integrations: ['integration'],
};
const startsWith = (permission: string, start: string) => permission === start || permission.startsWith(`${start}.`);

/** The module to name when a permission is gone because every module that covers it is off, else null. */
export function switchedOff(permission: string, off: readonly string[]): string | null {
  if (startsWith(permission, 'ar.series')) return null;
  const covering = Object.keys(MODULE_COVERS).filter((key) => MODULE_COVERS[key]!.some((start) => startsWith(permission, start)));
  if (covering.length === 0 || !covering.every((key) => off.includes(key))) return null;
  const part = permission.slice(0, permission.indexOf('.'));
  return covering.find((key) => MODULE_COVERS[key]!.includes(part)) ?? covering[0]!;
}

/**
 * Why a screen is not open, or null when it is (or access is unknown): 'off' with the module
 * when every permission that opens it is in a module switched off, else 'denied'.
 */
export function screenBlocked(href: string, access: Access | null): { reason: 'off'; module: string } | { reason: 'denied' } | null {
  if (canOpen(href, access)) return null;
  const needed = SCREEN_PERMISSIONS[href] ?? [];
  const modules = needed.map((p) => switchedOff(p, access?.modulesOff ?? []));
  if (modules.length > 0 && modules.every((m) => m !== null)) return { reason: 'off', module: modules[0]! };
  return { reason: 'denied' };
}

type Fetch = typeof fetch;

/** How often the menu re-reads the user's roles while the tab is open. */
export const ACCESS_REFRESH_MS = 60_000;

/**
 * The permissions that open each screen (any one of them), by its address: the
 * permission of the list the screen loads first.
 */
export const SCREEN_PERMISSIONS: Record<string, readonly string[]> = {
  '/crm/leads': ['crm.pipeline.read'],
  '/crm/opportunities': ['crm.pipeline.read'],
  '/crm/follow-ups': ['crm.pipeline.read'],
  '/ar': ['ar.customer.read'],
  '/ap': ['ap.supplier.read'],
  '/ar/invoices': ['ar.invoice.read'],
  '/ar/invoices/print': ['ar.invoice.read'],
  '/ar/credit-notes/print': ['ar.invoice.read'],
  '/ap/credit-notes/print': ['ap.invoice.read'],
  '/ar/refunds/print': ['ar.invoice.read'],
  '/ap/refunds/print': ['ap.invoice.read'],
  '/ar/statement': ['ar.invoice.read'],
  '/ap/statement': ['ap.invoice.read'],
  '/ar/receipts/print': ['ar.invoice.read'],
  '/ap/payments/print': ['ap.invoice.read'],
  '/ar/ageing': ['ar.invoice.read'],
  '/ar/sales': ['ar.invoice.read'],
  '/ar/reminders': ['ar.invoice.read'],
  '/ar/reminders/print': ['ar.invoice.read'],
  '/ap/ageing': ['ap.invoice.read'],
  '/ap/purchases': ['ap.invoice.read'],
  '/ar/receipts': ['ar.invoice.read'],
  '/ap/invoices': ['ap.invoice.read'],
  '/ap/invoices/print': ['ap.invoice.read'],
  '/ap/payments': ['ap.invoice.read'],
  '/ar/orders': ['sales.order.read'],
  '/ar/quotations': ['sales.quotation.read'],
  '/ar/price-lists': ['sales.price.read'],
  '/ar/price-lists/print': ['sales.price.read'],
  '/ar/quotations/print': ['sales.quotation.read'],
  '/ar/recurring': ['ar.invoice.read'],
  '/ap/recurring': ['ap.invoice.read'],
  '/ap/payment-runs': ['ap.payment.create', 'ap.payment.release', 'ap.invoice.read'],
  '/ap/payment-runs/print': ['ap.payment.create', 'ap.payment.release', 'ap.invoice.read'],
  '/ap/orders': ['purchase.order.read'],
  '/ap/orders/print': ['purchase.order.read'],
  '/ar/orders/print': ['sales.order.read'],
  '/ar/orders/delivery': ['sales.order.read'],
  '/ap/orders/receipt': ['purchase.order.read'],
  '/ap/requisitions': ['purchase.requisition.read'],
  '/ap/requisitions/print': ['purchase.requisition.read'],
  '/ap/expense-claims/print': ['ap.claim.create', 'ap.claim.approve', 'ap.claim.pay', 'ap.invoice.read'],
  '/ap/expense-claims': ['ap.claim.create', 'ap.claim.approve', 'ap.claim.pay', 'ap.invoice.read'],
  '/ap/employee-advances': ['ap.claim.create', 'ap.claim.approve', 'ap.claim.pay', 'ap.invoice.read'],
  '/ap/employee-advances/print': ['ap.claim.create', 'ap.claim.approve', 'ap.claim.pay', 'ap.invoice.read'],
  '/cash': ['accounting.reconcile'],
  '/cash/reconciliation': ['accounting.reconcile'],
  '/cash/transfers/print': ['cash.transfer.create', 'cash.account.manage', 'accounting.reconcile'],
  '/cash/bank': ['accounting.reconcile', 'cash.statement.read'],
  '/cash/cheques': ['ar.invoice.read', 'ap.invoice.read'],
  '/cash/forecast': ['accounting.report.view', 'accounting.reconcile', 'cash.account.manage'],
  '/cash/bank/print': ['accounting.reconcile', 'cash.statement.read'],
  '/phase4/payslip': ['payroll.employee.pay_read'],
  '/phase4/payslips': ['payroll.employee.pay_read'],
  '/phase4/timesheet': ['projects.time.record', 'projects.time.approve', 'projects.project.read'],
  '/phase4/payroll-register': ['payroll.employee.pay_read'],
  '/phase4/pay-statement': ['payroll.employee.pay_read'],
  '/phase4/clearance': ['payroll.run.read'],
  '/phase4/remittance': ['payroll.employee.pay_read'],
  '/phase4/leave': ['payroll.leave.manage', 'payroll.leave.approve', 'payroll.run.read'],
  '/phase4/asset-count': ['assets.asset.read'],
  '/phase4/asset-card': ['assets.asset.read'],
  '/phase4/asset-register': ['assets.asset.read'],
  '/phase4/project-statement': ['projects.project.read'],
  '/phase4/budget-report': ['budget.read'],
  '/inventory': ['inventory.item.read'],
  '/inventory/stock-count': ['inventory.item.read'],
  '/inventory/movement': ['inventory.item.read'],
  '/inventory/valuation': ['inventory.item.cost_read'],
  '/inventory/items': ['inventory.item.read'],
  '/inventory/slow-stock': ['inventory.item.cost_read'],
  '/inventory/reorder': ['inventory.item.read'],
  '/manufacturing': ['manufacturing.read'],
  '/manufacturing/order': ['manufacturing.read'],
  '/manufacturing/bom': ['manufacturing.read'],
  '/assets': ['assets.asset.read'],
  '/payroll': ['payroll.run.read'],
  '/projects': ['projects.project.read'],
  '/budgets': ['budget.read'],
  '/tax': ['tax.report.read'],
  '/phase5': ['consolidation.group.read', 'integration.export.create', 'integration.import.create', 'integration.webhook.manage'],
  '/periods': ['organization.period.read'],
  '/periods/checklist': ['organization.period.read'],
  '/fiscal-years': ['organization.period.read'],
  '/journals': ['accounting.journal.read'],
  '/journals/print': ['accounting.journal.read'],
  '/journals/register': ['accounting.journal.read'],
  '/journals/recurring': ['accounting.journal.read'],
  '/journals/prepayments': ['accounting.journal.read'],
  '/journals/prepayments/print': ['accounting.journal.read'],
  '/journals/opening-balances': ['accounting.journal.read'],
  '/accounts': ['accounting.coa.read'],
  '/accounts/print': ['accounting.coa.read'],
  '/currencies': ['masterdata.currency.read'],
  '/exchange-rates': ['masterdata.exchangerate.read'],
  '/tax-codes': ['masterdata.taxcode.read'],
  '/entities': ['organization.entity.read'],
  '/structure': ['organization.branch.read', 'organization.dimension.read'],
  '/platform/exchange-rates': ['platform.exchangerate.manage'],
  '/platform/currencies': ['platform.currency.manage'],
  '/platform/tenants': ['platform.tenant.read'],
  '/fx-revaluation': ['accounting.report.view'],
  '/fx-revaluation/print': ['accounting.report.view'],
  '/reports/trial-balance': ['accounting.report.view'],
  '/reports/general-ledger': ['accounting.report.view'],
  '/reports/balance-sheet': ['accounting.report.view'],
  '/reports/profit-and-loss': ['accounting.report.view'],
  '/reports/cash-flow': ['accounting.report.view'],
  '/reports/changes-in-equity': ['accounting.report.view'],
  '/reports/kpis': ['accounting.report.view'],
  '/reports/custom': ['accounting.report.view'],
  '/reports/scheduled': ['report.schedule.manage'],
  '/settings/roles': ['identity.role.read'],
  '/settings/webhooks': ['integration.webhook.manage'],
  '/settings/sod-rules': ['identity.sod_rule.read'],
  '/settings/emails': ['notification.email.read'],
  '/settings/files': ['document.attachment.read'],
  '/settings/numbering': ['ar.series.manage'],
  '/settings/default-accounts': ['accounting.coa.read'],
  '/audit': ['audit.read'],
  // Journals to approve or post, and the other work the inbox lists (OTHER_APPROVALS in approvals.ts).
  '/approvals': ['accounting.journal.approve', 'accounting.journal.post', 'accounting.amortization.approve', 'budget.approve', 'payroll.run.approve', 'payroll.leave.approve',
    'ap.payment.release', 'ap.claim.approve', 'ap.invoice.approve', 'ar.invoice.approve', 'purchase.requisition.approve', 'inventory.count.post', 'assets.verification.complete',
    'projects.time.approve', 'organization.period.reopen_approve_controller', 'organization.period.reopen_approve_finance_director', 'organization.period.reopen_approve_cfo',
    'organization.period.reopen_approve_external_auditor'],
  '/users': ['identity.user.read'],
  '/users/print': ['identity.user.read'],
  '/external-auditors': ['identity.role.read'],
};

/** Whether to show the screen. Unknown access (not loaded yet, or a screen not listed) shows it: the API still decides. */
export function canOpen(href: string, access: Access | null): boolean {
  const needed = SCREEN_PERMISSIONS[href];
  if (!access || !needed) return true;
  return needed.some((p) => access.permissions.includes(p));
}

/**
 * The permission each action button needs (the one its API call checks). Buttons
 * the user cannot use are hidden; the API still refuses them either way.
 */
export const ACTION_PERMISSIONS = {
  createTenant: 'platform.tenant.lifecycle',
  configureTenant: 'platform.tenant.configure',
  tenantLifecycle: 'platform.tenant.lifecycle',
  createUser: 'identity.user.create',
  editUser: 'identity.user.update',
  assignRoles: 'identity.role.assign',
  resetPassword: 'identity.user.reset_password',
  removeUser: 'identity.user.delete',
  restoreUser: 'identity.user.create',
  engageAuditor: 'identity.role.assign',
  createRole: 'identity.role.create',
  editRole: 'identity.role.update',
  deleteRole: 'identity.role.delete',
  manageSodRules: 'identity.sod_rule.manage',
  exportAudit: 'audit.export',
  readAudit: 'audit.read',
  retryEmail: 'notification.email.retry',
  manageCalendar: 'organization.period.manage',
  openPeriod: 'organization.period.manage',
  closePeriod: 'organization.period.close',
  lockPeriod: 'organization.period.lock',
  signOffChecklist: 'organization.period.checklist',
  requestReopen: 'organization.period.reopen',
  yearEndClose: 'accounting.period.close',
  manageAccounts: 'accounting.coa.manage',
  createJournal: 'accounting.journal.create',
  editJournal: 'accounting.journal.update',
  submitJournal: 'accounting.journal.submit',
  approveJournal: 'accounting.journal.approve',
  cancelJournal: 'accounting.journal.delete',
  postJournal: 'accounting.journal.post',
  reverseJournal: 'accounting.journal.reverse',
  saveStatementRun: 'report.run.create',
  manageCurrencies: 'masterdata.currency.update',
  createTaxCode: 'masterdata.taxcode.create',
  editTaxCode: 'masterdata.taxcode.update',
  createRate: 'masterdata.exchangerate.create',
  deleteRate: 'masterdata.exchangerate.update',
  fxPolicy: 'accounting.fx.policy',
  fxRevalue: 'accounting.fx.revalue',
  readCrm: 'crm.pipeline.read',
  manageCrm: 'crm.pipeline.manage',
  readCustomers: 'ar.customer.read',
  readSuppliers: 'ap.supplier.read',
  createCustomer: 'ar.customer.create',
  createSupplier: 'ap.supplier.create',
  editCustomer: 'ar.customer.update',
  editSupplier: 'ap.supplier.update',
  holdSupplier: 'ap.supplier.hold',
  holdCustomer: 'ar.customer.hold',
  createArInvoice: 'ar.invoice.create',
  postArInvoice: 'ar.invoice.approve',
  overrideCreditLimit: 'ar.credit.override',
  sendReminders: 'ar.reminder.send',
  createReceipt: 'ar.receipt.create',
  createApInvoice: 'ap.invoice.create',
  postApInvoice: 'ap.invoice.approve',
  createPayment: 'ap.payment.create',
  releasePayments: 'ap.payment.release',
  createSalesOrder: 'sales.order.create',
  createQuotation: 'sales.quotation.create',
  readPrices: 'sales.price.read',
  managePrices: 'sales.price.manage',
  createPurchaseOrder: 'purchase.order.create',
  createRequisition: 'purchase.requisition.create',
  approveRequisition: 'purchase.requisition.approve',
  readPurchaseOrders: 'purchase.order.read',
  readSalesOrders: 'sales.order.read',
  manageCashAccounts: 'cash.account.manage',
  transferCash: 'cash.transfer.create',
  bookBankEntries: 'cash.entry.create',
  reconcileBank: 'accounting.reconcile',
  createItem: 'inventory.item.create',
  manageInventoryAccounts: 'inventory.accounts.manage',
  recordMovement: 'inventory.movement.create',
  postLandedCosts: 'inventory.landed_cost.create',
  manageReorderLevels: 'inventory.reorder.manage',
  manageStockCounts: 'inventory.count.manage',
  postStockCounts: 'inventory.count.post',
  readWarehouses: 'inventory.warehouse.read',
  manageWarehouses: 'inventory.warehouse.manage',
  createAsset: 'assets.asset.create',
  manageAssetCategories: 'assets.category.manage',
  disposeAsset: 'assets.asset.dispose',
  impairAsset: 'assets.asset.impair',
  moveAsset: 'assets.asset.transfer',
  manageAssetCounts: 'assets.verification.manage',
  completeAssetCounts: 'assets.verification.complete',
  runDepreciation: 'assets.depreciation.run',
  recordAssetUsage: 'assets.usage.record',
  manageCreditLoss: 'ar.allowance.manage',
  manageProjects: 'projects.project.manage',
  readProjects: 'projects.project.read',
  recordProjectTime: 'projects.time.record',
  manageSeries: 'ar.series.manage',
  approveProjectTime: 'projects.time.approve',
  readItems: 'inventory.item.read',
  readSalesInvoices: 'ar.invoice.read',
  readPurchaseInvoices: 'ap.invoice.read',
  readPayroll: 'payroll.run.read',
  managePayrollAccounts: 'payroll.accounts.manage',
  manageEmployees: 'payroll.employee.manage',
  runPayroll: 'payroll.run.create',
  payPayroll: 'payroll.run.pay',
  approvePayroll: 'payroll.run.approve',
  manageLeave: 'payroll.leave.manage',
  approveLeave: 'payroll.leave.approve',
  managePayItems: 'payroll.element.manage',
  remitPayroll: 'payroll.remittance.create',
  manageBoms: 'manufacturing.bom.manage',
  manageRecurringJournals: 'accounting.recurring.manage',
  manageAmortization: 'accounting.amortization.manage',
  approveAmortization: 'accounting.amortization.approve',
  loadOpeningBalances: 'accounting.journal.create',
  postOpeningBalances: 'accounting.journal.approve',
  createClaims: 'ap.claim.create',
  approveClaims: 'ap.claim.approve',
  payClaims: 'ap.claim.pay',
  manageRecurringInvoices: 'ar.recurring.manage',
  manageRecurringSupplierInvoices: 'ap.recurring.manage',
  createProductionOrder: 'manufacturing.order.create',
  executeProduction: 'manufacturing.order.execute',
  manageManufacturingAccounts: 'manufacturing.accounts.manage',
  readAssets: 'assets.asset.read',
  readTaxSummary: 'tax.report.read',
  readBudgets: 'budget.read',
  manageBudgets: 'budget.manage',
  approveBudgets: 'budget.approve',
  addEntity: 'organization.entity.create',
  editEntity: 'organization.entity.update',
  readBranches: 'organization.branch.read',
  readDimensions: 'organization.dimension.read',
  addBranch: 'organization.branch.create',
  editBranch: 'organization.branch.update',
  addDimension: 'organization.dimension.create',
  editDimension: 'organization.dimension.update',
  readAttachments: 'document.attachment.read',
  attachFiles: 'document.attachment.create',
  removeAttachments: 'document.attachment.delete',
  manageGroups: 'consolidation.group.manage',
  // Sensitive fields (API services/field-access.ts): left empty in what the API answers without them.
  seeCosts: 'inventory.item.cost_read',
  seeCreditLimits: 'ar.customer.credit_read',
  changeCreditLimits: 'ar.customer.credit_update',
  seeBankDetails: 'ap.supplier.bank_read',
  changeBankDetails: 'ap.supplier.bank_update',
  seePay: 'payroll.employee.pay_read',
  changePay: 'payroll.employee.pay_update',
  seePersonalDetails: 'payroll.employee.personal_read',
  changePersonalDetails: 'payroll.employee.personal_update',
} as const;

export type Action = keyof typeof ACTION_PERMISSIONS;

/** Whether to show the action. Unknown access shows it: the API still decides. */
export function can(access: Access | null, action: Action): boolean {
  return !access || access.permissions.includes(ACTION_PERMISSIONS[action]);
}

/** The permission to approve a reopen request in a capacity (CONTROLLER -> ...reopen_approve_controller). */
export function reopenApprovePermission(capacity: string): string {
  return `organization.period.reopen_approve_${capacity.toLowerCase()}`;
}

/**
 * The decisions this user may take on a reopen request, mirroring the server: approve in
 * each outstanding capacity whose permission they hold, reject if they could approve
 * it (in any capacity it needs), cancel if they asked. Nobody approves twice; the requester never approves
 * or rejects their own request. Unknown access or user shows everything.
 */
export function reopenDecisions(
  access: Access | null, userId: string | null,
  request: {
    requestedBy: { id: string }; requiredCapacities: string[]; outstandingCapacities: string[];
    approvals?: { approver: { id: string } }[];
  }
): { approve: string[]; reject: boolean; cancel: boolean } {
  if (!access || !userId) return { approve: request.outstandingCapacities, reject: true, cancel: true };
  const mine = request.requestedBy.id === userId;
  // Each approval comes from a different person.
  const approvedAlready = (request.approvals ?? []).some((a) => a.approver.id === userId);
  const holds = (capacity: string) => access.permissions.includes(reopenApprovePermission(capacity));
  return {
    approve: mine || approvedAlready ? [] : request.outstandingCapacities.filter(holds),
    reject: !mine && request.requiredCapacities.some(holds),
    cancel: mine,
  };
}

/** The roles and permissions in an access token, until /me answers. Null when the token can't be read. */
export function accessFromToken(token: string): Access | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const payload = JSON.parse(globalThis.atob(base64));
    if (!Array.isArray(payload.permissions)) return null;
    return { roles: Array.isArray(payload.roles) ? payload.roles : [], permissions: payload.permissions };
  } catch {
    return null;
  }
}

/** The roles and permissions held now. */
export async function loadAccess(token: string, fetcher: Fetch = fetch): Promise<Access> {
  const response = await fetcher('/api/v1/me', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
  if (!response.ok) throw new Error('Unable to load your access');
  const body = await response.json();
  return { roles: body.roles ?? [], permissions: body.permissions ?? [], modulesOff: body.modulesOff ?? [] };
}

/** Whether two reads differ (to avoid re-rendering the menu when nothing changed). */
export function sameAccess(a: Access | null, b: Access | null): boolean {
  if (!a || !b) return a === b;
  const key = (x: Access) => `${[...x.roles].sort().join()}|${[...x.permissions].sort().join()}|${[...(x.modulesOff ?? [])].sort().join()}`;
  return key(a) === key(b);
}
