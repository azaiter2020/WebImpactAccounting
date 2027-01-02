import { SEES_PAY } from '../../services/field-access.js';

/**
 * Who may see what an employee is paid. Net pay sits in the ledger as lines on the net pay account
 * tagged with the employee, so screens open to people without payroll access (employee balances, a
 * journal's lines) must leave out those lines, or whose they are.
 */
export { SEES_PAY };

export const seesPay = (user: { permissions: string[] } | null | undefined): boolean => Boolean(user?.permissions.includes(SEES_PAY));

/** SQL: the accounts a company's net pay is or was posted to; `entity` is the parameter holding its id. */
export const netPayAccountsSql = (entity: string): string =>
  `(SELECT net_pay_account_id FROM payroll_accounts WHERE legal_entity_id = ${entity}
    UNION SELECT payroll_liability_account_id FROM payroll_run WHERE legal_entity_id = ${entity} AND payroll_liability_account_id IS NOT NULL)`;
