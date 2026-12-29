/**
 * What the fixed-asset routes answer. The shapes are loose (extra fields pass through), so they document and check
 * the fields the screens rely on without changing the JSON. Timestamps come from the database as ISO text.
 */
import { z } from 'zod';
import { RefusalSchema } from '../../utils/refusal.js';

const id = z.string();
const text = z.string().nullable();
const money = z.string();

/** The refusals these routes answer with. Posting refusals (422) are left undeclared: they go out as plain JSON. */
export const AssetRefused = { 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema } as const;

export const CategoryOut = z.object({
  id, code: z.string(), name: z.string(), depreciation_method: z.string(), useful_life_months: z.number().int(),
  declining_balance_factor: money.nullable(), disposal_account_id: id.nullable(), impairment_account_id: id.nullable(), is_active: z.boolean(),
}).loose();
export const CategoryListOut = z.object({
  categories: z.array(CategoryOut.extend({
    asset_account_id: id.nullable(), accumulated_depreciation_account_id: id.nullable(), depreciation_expense_account_id: id.nullable(),
  }).loose()),
});

/** A new asset (201), or the one an earlier request with the same key made (200: id, number and status only). */
export const AssetCreatedOut = z.object({
  id, asset_number: z.string(), status: z.string(),
  name: z.string().optional(), acquisition_cost: money.optional(), current_book_value: money.optional(),
  total_units: money.nullable().optional(), journal_id: id.nullable().optional(),
}).loose();

const named = z.object({ id, name: z.string(), nameAr: text, code: text }).loose().nullable();
export const PlacementOut = z.object({
  id, effectiveDate: z.string(), note: text, createdAt: z.string(), createdBy: text,
  branch: named, department: named, costCenter: named,
  custodian: z.object({ id, number: z.string(), name: z.string() }).loose().nullable(),
}).loose();
export const PlacementListOut = z.object({ placements: z.array(PlacementOut) });

export const AssetListOut = z.object({
  assets: z.array(z.object({
    id, asset_number: z.string(), name: z.string(), acquisition_date: z.string(), acquisition_cost: money, accumulated_depreciation: money,
    accumulated_impairment: money, residual_value: money, current_book_value: money, status: z.string(),
    disposal_date: text, disposal_proceeds: money.nullable(), disposal_gain_loss: money.nullable(), placement: PlacementOut.nullable(),
  }).loose()),
});

/** One asset with its category and every month's depreciation, for its printed asset card. */
export const AssetDetailOut = z.object({
  id, number: z.string(), name: z.string(), description: text, status: z.string(), acquisitionDate: z.string(), inServiceDate: text,
  cost: money, residualValue: money, accumulatedDepreciation: money, accumulatedImpairment: money, bookValue: money, totalUnits: money.nullable(),
  category: z.object({ id, code: z.string(), name: z.string(), method: z.string(), usefulLifeMonths: z.number().int(), decliningFactor: money.nullable() }).loose(),
  journalNumber: text,
  /** Loaded as an opening balance: when, and the depreciation it brought. */
  opening: z.object({ date: z.string(), accumulatedDepreciation: money }).loose().nullable(),
  disposal: z.object({ date: z.string(), proceeds: money.nullable(), gainLoss: money.nullable(), journalNumber: text }).loose().nullable(),
  createdByName: text, createdAt: z.string(),
  depreciation: z.array(z.object({
    period: text, periodEnd: z.string(), runDate: z.string(), amount: money, opening: money, closing: money, journalNumber: text,
  }).loose()),
}).loose();

const usage = { periodId: id, units: money, note: text, recordedBy: id, recordedAt: z.string() };
export const UsageOut = z.object(usage).loose();
export const UsageListOut = z.object({
  totalUnits: money.nullable(), unitsRecorded: money,
  usage: z.array(z.object({ ...usage, periodName: text, startDate: z.string(), endDate: z.string() }).loose()),
}).loose();

/** The asset after its disposal. */
export const DisposedOut = z.object({
  id, asset_number: z.string(), name: z.string(), status: z.string(), acquisition_cost: money, accumulated_depreciation: money,
  accumulated_impairment: money, current_book_value: money, disposal_date: text, disposal_proceeds: money.nullable(),
  disposal_gain_loss: money.nullable(), disposal_journal_id: id.nullable(), disposal_journal_number: text,
}).loose();

export const ImpairmentOut = z.object({
  id, asset_id: id, kind: z.string(), impairment_date: z.string(), amount: money, book_value_before: money, book_value_after: money,
  reason: text, journal_id: id.nullable(), journal_number: text, created_by: id, created_by_email: text, created_at: z.string(),
}).loose();
export const ImpairmentListOut = z.object({ impairments: z.array(ImpairmentOut) });

const sheetHeader = {
  id, number: z.string(), date: z.string(), status: z.string(), note: text,
  branch: z.object({ id, name: z.string(), nameAr: text }).loose().nullable(),
  createdBy: z.string(), createdAt: z.string(), countedBy: text, countedAt: text, completedBy: text, completedAt: text,
};
/** An asset count sheet with its lines and totals. */
export const VerificationOut = z.object({
  ...sheetHeader,
  lines: z.array(z.object({
    lineNumber: z.number().int(), assetId: id, assetNumber: z.string(), name: z.string(), assetStatus: z.string(), bookValue: money,
    branch: z.object({ name: z.string(), nameAr: text }).loose().nullable(),
    custodian: z.object({ number: z.string(), name: z.string() }).loose().nullable(),
    result: text, note: text,
  }).loose()),
  totals: z.object({ assets: z.number().int(), found: z.number().int(), missing: z.number().int(), damaged: z.number().int(), open: z.number().int() }),
}).loose();
export const VerificationListOut = z.object({
  verifications: z.array(z.object({ ...sheetHeader, assets: z.number().int(), checked: z.number().int(), problems: z.number().int() }).loose()),
});

const skipped = z.array(z.object({ assetId: id, assetNumber: z.string(), reason: z.string() }).loose());
/** A depreciation run as posted, or (201 with only `skipped`) nothing due and no run recorded. */
export const DepreciationRunOut = z.object({
  id: id.optional(), status: z.string().optional(), periodId: id.nullish(), runDate: z.string().optional(), totalDepreciation: money.optional(),
  journalId: id.nullish(),
  lines: z.array(z.object({ assetId: id, amount: money, openingBookValue: money, closingBookValue: money }).loose()).optional(),
  skipped,
}).loose();
export const DepreciationRunListOut = z.object({
  runs: z.array(z.object({
    id, periodId: id.nullable(), periodName: text, periodNumber: z.number().int().nullable(), periodStart: text, periodEnd: text, runDate: z.string(), status: z.string(), totalDepreciation: money.nullable(), journalId: id.nullable(),
    journalNumber: text, createdBy: id.nullable(), createdByName: text, assetCount: z.number().int(), createdAt: z.string(),
  }).loose()),
});

const entry = z.object({ journalId: id, journalNumber: text, accountingDate: z.string(), source: z.string(), description: text, accountCode: z.string(), amount: money }).loose();
const reconciledSide = z.object({
  register: money, ledgerBalance: money, difference: money,
  accounts: z.array(z.object({ accountId: id, code: z.string(), name: z.string(), register: money, ledger: money, difference: money }).loose()),
  unassigned: money, otherEntries: z.array(entry), otherEntriesTotal: money,
  unpostedAssets: z.array(z.object({ assetId: id, assetNumber: z.string(), name: z.string(), acquisitionDate: z.string(), accountCode: text, amount: money }).loose()),
  unpostedTotal: money, unexplained: money,
}).loose();
export const AssetReconciliationOut = z.object({
  asOfDate: z.string(), currency: z.string(), assetCount: z.number().int(), cost: reconciledSide, accumulated: reconciledSide,
  netBookValue: z.object({ register: money, ledger: money }).loose(),
}).loose();
