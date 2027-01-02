import { expect, test } from '@playwright/test';
import { ENTITY_ID, openApp, type Call } from './support';

/** A company's own roles, the packages a customer takes, and what someone without a sensitive right sees. */
const base = `/api/v1/entities/${ENTITY_ID}`;
const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;

const PERMISSIONS = [
  ['ar', 'customer.read'], ['ar', 'customer.credit_read'], ['ar', 'customer.credit_update'], ['payroll', 'run.read'], ['payroll', 'employee.pay_read'], ['organization', 'entity.read'],
].map(([module, action], n) => ({ id: id(10 + n), module, action, description: null, grantable: true }));

test('a company makes a role of its own, down to one sensitive field', async ({ page }) => {
  const system = { id: id(1), name: 'ar_clerk', description: 'Receivables clerk: customers and invoices', isSystem: true, users: 2, permissionCount: 9 };
  let made: { name: string; description: string | null; permissions: string[] } | null = null;
  const answers = (call: Call) => {
    if (call.path === '/api/v1/permissions') return { body: { permissions: PERMISSIONS } };
    if (call.path !== '/api/v1/roles') return null;
    const own = () => ({ id: id(2), name: made!.name, description: made!.description, isSystem: false, users: 0, permissionCount: made!.permissions.length });
    if (call.method === 'POST') {
      made = call.body as typeof made;
      return { status: 201, body: { ...own(), permissions: made!.permissions } };
    }
    return { body: { roles: [system, ...(made ? [own()] : [])] } };
  };
  const app = await openApp(page, '/settings/roles', { answers });
  await expect(page.getByRole('cell', { name: 'Receivables clerk', exact: true })).toBeVisible();
  // A role of the system is looked at or copied, never changed.
  await expect(page.getByRole('button', { name: /^Change/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'New role', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill('Front desk');
  await dialog.getByLabel('Find a permission').fill('credit');
  await dialog.getByRole('checkbox', { name: /change.*credit/i }).check();
  // Changing a limit needs seeing it.
  await expect(dialog.getByRole('checkbox', { name: /see.*credit/i })).toBeChecked();
  await dialog.getByRole('button', { name: 'Save role' }).click();
  await expect(page.getByRole('cell', { name: 'Front desk', exact: true })).toBeVisible();
  expect(made!.permissions).toEqual(['ar.customer.credit_read', 'ar.customer.credit_update', 'ar.customer.read', 'organization.entity.read']);
  app.expectAllPublished();
});

test('an operator gives a customer payroll and stock only', async ({ page }) => {
  const tenant = { id: id(5), name: 'Cedar Payroll', legalName: null, status: 'ACTIVE', plan: 'standard', createdAt: '2026-12-01T00:00:00Z', members: 1, awaitingFirstAdministrator: false };
  const keys = ['ledger', 'receivables', 'payables', 'crm', 'cash', 'inventory', 'manufacturing', 'assets', 'payroll', 'projects', 'budgets', 'tax', 'consolidation', 'integrations'];
  let on = Object.fromEntries(keys.map((k) => [k, !['payroll', 'inventory', 'manufacturing', 'projects', 'consolidation', 'integrations'].includes(k)]));
  const answers = (call: Call) => {
    if (call.path === '/api/v1/platform') return { body: { tenants: [tenant], nextCursor: null } };
    if (call.path !== `/api/v1/platform/${tenant.id}/modules`) return null;
    if (call.method === 'PUT') on = { ...on, ...(call.body as { modules: Record<string, boolean> }).modules };
    return { body: { modules: keys.map((key) => ({ key, on: on[key], covers: [key], needs: key === 'manufacturing' ? ['inventory'] : [] })) } };
  };
  const app = await openApp(page, '/platform/tenants', { permissions: ['platform.tenant.read', 'platform.tenant.configure'], answers });
  await page.getByRole('button', { name: /Modules/ }).first().click();
  const packages = page.getByRole('group', { name: 'Packages' });
  await expect(packages.getByRole('checkbox', { name: /^Accounting/ })).toBeChecked();
  await packages.getByRole('checkbox', { name: /^Accounting/ }).uncheck();
  await packages.getByRole('checkbox', { name: /^CRM/ }).uncheck();
  await packages.getByRole('checkbox', { name: /^Payroll/ }).check();
  await packages.getByRole('checkbox', { name: /^Stock/ }).check();
  await page.getByRole('button', { name: 'Save modules' }).click();
  await expect(page.getByText('Modules saved for Cedar Payroll.')).toBeVisible();
  expect(keys.filter((k) => on[k])).toEqual(['inventory', 'payroll']);
  app.expectAllPublished();
});

test('someone who may not see credit limits finds them hidden, and sends none', async ({ page }) => {
  const customer = {
    id: id(33), code: 'C-2', name: 'Olive Store', name_ar: null, tax_registration: null, email: null, phone: null, currency: 'USD', account_id: null, payment_term_days: 30,
    credit_limit: null, is_active: true, sales_hold: false, sales_hold_reason: null, sales_hold_at: null, sales_hold_by_name: null,
  };
  const answers = (call: Call) => (call.path === `${base}/customers` ? { body: { customers: [customer] } } : null);
  await openApp(page, '/ar', { without: ['ar.customer.credit_read', 'ar.customer.credit_update'], answers });
  await expect(page.getByRole('row', { name: /Olive Store/ }).getByText('Hidden')).toBeVisible();
  await page.getByRole('button', { name: 'Edit C-2' }).click();
  await expect(page.getByRole('dialog').getByLabel('Name', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog').getByLabel('Credit limit')).toHaveCount(0);
});

test('a company with payroll alone has its screen only, also from the old shared address', async ({ page }) => {
  const without = ['assets.asset.read', 'tax.report.read', 'projects.project.read', 'budget.read'];
  const asked: string[] = [];
  await openApp(page, '/phase4', { permissions: ['payroll.run.read'], without, answers: (call) => { asked.push(call.path); return null; } });
  await expect(page).toHaveURL(/\/payroll$/);
  const menu = page.locator('aside.sidebar');
  await expect(menu.locator('a[href="/payroll"]')).toBeVisible();
  for (const other of ['/assets', '/projects', '/budgets', '/tax']) await expect(menu.locator(`a[href="${other}"]`)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: /^Employees/ })).toBeVisible();
  expect(asked.filter((p) => /assets|depreciation|project/.test(p))).toEqual([]);
});

test('someone in payroll who may not see pay finds the people and no amounts', async ({ page }) => {
  const employee = { id: id(41), employee_number: 'E-1', first_name: 'Maya', last_name: 'Test', name_ar: null, job_title: 'Clerk', contract_start_date: '2026-01-01', contract_end_date: null, employment_status: 'ACTIVE', gross_salary: null };
  const asked: string[] = [];
  const answers = (call: Call) => {
    asked.push(call.path);
    return call.path === `${base}/payroll-employees` ? { body: { employees: [employee] } } : null;
  };
  await openApp(page, '/payroll', { permissions: ['payroll.run.read', 'payroll.employee.manage'], without: ['payroll.employee.pay_read', 'payroll.employee.pay_update'], answers });
  await expect(page.getByText('Maya Test')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Payroll runs/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Add employee' }).click();
  await expect(page.getByRole('dialog').getByLabel('First name')).toBeVisible();
  await expect(page.getByRole('dialog').getByLabel(/salary/i)).toHaveCount(0);
  expect(asked.filter((p) => /payroll-(runs|remittances|summary|reconciliation)/.test(p))).toEqual([]);
});
