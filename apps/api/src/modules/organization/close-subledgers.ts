import { Money } from '@impact-erp/domain';
import { reconcileReceivablesAndPayables } from '../ar-ap-cash/ar-ap-reconciliation.js';
import { reconcileGrni } from '../ar-ap-cash/goods-receipt-matching.js';
import { reconcileAssets } from '../assets-tax-payroll-projects/asset-reconciliation.js';
import { reconcilePayroll } from '../assets-tax-payroll-projects/payroll.js';
import { reconcileInventory } from '../sales-procurement-inventory/inventory-valuation.js';
import { reconcileWip } from '../sales-procurement-inventory/production-routes.js';

/**
 * For the period close: every subledger against its control accounts at the
 * period's end, from the same reconciliations the subledger screens show.
 * A subledger agrees when nothing is unexplained: what its documents say
 * matches their journals. Entries posted straight to a control account
 * (opening balances, settling deductions with the authorities) explain a
 * difference, and are counted so the reviewer sees them. Work in progress is
 * listed only once the company has set its work in progress account.
 */

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

export const SUBLEDGER_KEYS = ['ar', 'ap', 'inventory', 'grni', 'asset_cost', 'asset_depreciation', 'payroll', 'wip'] as const;
export type SubledgerKey = (typeof SUBLEDGER_KEYS)[number];

export type SubledgerAgreement = {
  key: SubledgerKey;
  subledger: string;
  ledger: string;
  /** Ledger less subledger. */
  difference: string;
  /** Entries on the control accounts that no document of the subledger made. */
  otherEntries: string;
  unexplained: string;
  agrees: boolean;
};

const row = (key: SubledgerKey, side: { ledgerBalance: string; difference: string; otherEntriesTotal: string; unexplained: string }, subledger: string): SubledgerAgreement => ({
  key, subledger, ledger: side.ledgerBalance, difference: side.difference, otherEntries: side.otherEntriesTotal, unexplained: side.unexplained,
  agrees: Money.eq(side.unexplained, '0'),
});

export async function subledgersReconciled(db: Queryable, entityId: string, asOf: string): Promise<SubledgerAgreement[]> {
  const [arAp, inventory, grni, assets, payroll, wip] = await Promise.all([
    reconcileReceivablesAndPayables(db, entityId, asOf),
    reconcileInventory(db, entityId, asOf),
    reconcileGrni(db, entityId, asOf),
    reconcileAssets(db, entityId, asOf),
    reconcilePayroll(db, entityId, asOf),
    reconcileWip(db as Parameters<typeof reconcileWip>[0], entityId, asOf),
  ]);
  return [
    row('ar', arAp.ar, arAp.ar.openBalance),
    row('ap', arAp.ap, arAp.ap.openBalance),
    row('inventory', inventory, inventory.stockValue),
    row('grni', grni, grni.register),
    row('asset_cost', assets.cost, assets.cost.register),
    row('asset_depreciation', assets.accumulated, assets.accumulated.register),
    row('payroll', payroll, payroll.register),
    ...(wip.accountId ? [row('wip', { ...wip, ledgerBalance: wip.ledger }, wip.register)] : []),
  ];
}
