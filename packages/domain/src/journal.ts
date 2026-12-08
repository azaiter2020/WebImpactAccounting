import { UUID, createUuid } from './uuid.js';
import { Money } from './money.js';
import { BusinessDate } from './date.js';
import { CurrencyCode } from './currency.js';

export interface JournalHeader {
  id: UUID;
  tenantId: UUID;
  legalEntityId: UUID;
  journalNumber: string;
  source: string;
  documentReference: { type: string; id: UUID; number: string } | null;
  accountingDate: BusinessDate;
  documentDate: BusinessDate;
  periodId: UUID;
  transactionCurrency: CurrencyCode;
  exchangeRate: number;
  functionalCurrency: CurrencyCode;
  description: string;
  descriptionAr: string | null;
  attachmentIds: UUID[];
  status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'POSTED' | 'REJECTED' | 'CANCELLED' | 'REVERSED';
  postingRuleVersion: string;
  idempotencyKey: string;
  createdBy: UUID;
  createdAt: string;
  submittedBy: UUID | null;
  submittedAt: string | null;
  approvedBy: UUID | null;
  approvedAt: string | null;
  postedBy: UUID | null;
  postedAt: string | null;
  reversedBy: UUID | null;
  reversedAt: string | null;
  reversalJournalId: UUID | null;
  /** Set on a reversal journal: the journal it reverses. */
  reversesJournalId: UUID | null;
  rejectedBy: UUID | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  cancelledBy: UUID | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  lastEditedBy: UUID | null;
  lastEditedAt: string | null;
  /** Raised by one on every change; send it back when editing (optimistic concurrency). */
  version: number;
  reversalReason: string | null;
}

export interface JournalLine {
  id: UUID;
  journalId: UUID;
  lineNumber: number;
  accountId: UUID;
  debitTxn: number | null;
  creditTxn: number | null;
  debitFunc: Money;
  creditFunc: Money;
  currency: CurrencyCode;
  exchangeRate: number;
  customerId: UUID | null;
  supplierId: UUID | null;
  employeeId: UUID | null;
  assetId: UUID | null;
  projectId: UUID | null;
  costCenterId: UUID | null;
  departmentId: UUID | null;
  profitCenterId: UUID | null;
  branchId: UUID | null;
  taxCodeId: UUID | null;
  taxAmountFunc: Money | null;
  taxClassification: string | null;
  description: string;
  descriptionAr: string | null;
  sourceLineReference: string | null;
}

export interface ExchangeRate {
  id: UUID;
  fromCurrency: CurrencyCode;
  toCurrency: CurrencyCode;
  rateType: 'SPOT' | 'CLOSING' | 'AVERAGE' | 'AGREED' | 'HISTORICAL';
  rate: number;
  effectiveAt: string;
  source: 'CENTRAL_BANK' | 'PROVIDER' | 'MANUAL' | 'CALCULATED';
  sourceReference: string | null;
  isOfficial: boolean;
  createdBy: UUID;
  createdAt: string;
}

export interface Role {
  id: UUID;
  name: string;
  description: string;
  isSystem: boolean;
}

export interface Permission {
  module: string;
  action: string;
  description: string;
}

export interface Plan {
  id: string;
  name: string;
  description: string;
  features: Record<string, boolean>;
  limits: Record<string, number | string>;
  priceMonthlyCents: number;
}

export interface Currency {
  code: CurrencyCode;
  nameEn: string;
  nameAr: string;
  symbol: string;
  minorUnits: number;
  precision: number;
  isActive: boolean;
  isBase: boolean;
}

export interface RolePermission {
  roleId: UUID;
  permissionId: Permission;
  scopeType: 'GLOBAL';
  scopeId: string | null;
  grantedBy: UUID;
  grantedAt: string;
}

export function createExchangeRate(
  id: UUID,
  fromCurrency: CurrencyCode,
  toCurrency: CurrencyCode,
  rate: number,
  effectiveAt: string
): ExchangeRate {
  return {
    id,
    fromCurrency,
    toCurrency,
    rate,
    effectiveAt,
    rateType: 'SPOT',
    source: 'MANUAL',
    sourceReference: null,
    isOfficial: true,
    createdBy: createUuid(),
    createdAt: new Date().toISOString(),
  };
}

export function convertAmount(amount: Money, rate: ExchangeRate): Money {
  return Money.round(Money.mul(amount, rate.rate));
}

export function getExchangeRateId(er: ExchangeRate): UUID {
  return er.id;
}