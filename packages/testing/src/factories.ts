import { faker } from '@faker-js/faker';
import {
  UUID,
  Money,
  BusinessDate,
  UtcDateTime,
  CurrencyCode,
  Email,
  createUuid,
  createBusinessDate,
  createUtcDateTime,
  createCurrencyCode,
  createEmail,
} from '@impact-erp/domain';

export interface Tenant {
  id: UUID;
  name: string;
  legalName: string;
  plan: string;
  status: 'ACTIVE' | 'SUSPENDED' | 'CANCELLED';
  settings: Record<string, unknown>;
  createdAt: UtcDateTime;
  updatedAt: UtcDateTime;
}

export interface LegalEntity {
  id: UUID;
  tenantId: UUID;
  name: string;
  legalName: string;
  registrationNumber: string;
  taxId: string;
  baseCurrency: CurrencyCode;
  fiscalYearStart: number;
  coaTemplate: string;
  status: 'ACTIVE' | 'INACTIVE';
  settings: Record<string, unknown>;
  createdAt: UtcDateTime;
  updatedAt: UtcDateTime;
}

export interface Account {
  id: UUID;
  chartOfAccountsId: UUID;
  parentId: UUID | null;
  code: string;
  nameEn: string;
  nameAr: string;
  accountType: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
  normalBalance: 'DEBIT' | 'CREDIT';
  isControlAccount: boolean;
  isActive: boolean;
  activeFrom: BusinessDate;
  activeTo: BusinessDate | null;
  blockedForPosting: boolean;
  reconciliationRequired: boolean;
  currencyRestriction: CurrencyCode | null;
  /** CASH (assets only) or the activity its movements belong to; null when not classified yet. */
  cashFlowClassification: 'CASH' | 'OPERATING' | 'INVESTING' | 'FINANCING' | null;
  /** Assets and liabilities only; null when not classified yet. */
  balanceSheetClassification: 'CURRENT' | 'NON_CURRENT' | null;
  /** Revenue and expense accounts only; null on an expense account when not classified yet. */
  plClassification:
    | 'REVENUE' | 'OTHER_INCOME' | 'FINANCE_INCOME'
    | 'COST_OF_SALES' | 'DISTRIBUTION' | 'ADMINISTRATIVE' | 'OTHER_EXPENSES' | 'FINANCE_COSTS' | 'INCOME_TAX'
    | null;
  /** Equity reserves holding other comprehensive income only; null otherwise. */
  ociClassification: 'NOT_RECLASSIFIED' | 'MAY_BE_RECLASSIFIED' | null;
  intercompanyDesignation: boolean;
  dimensionRequirements: Array<{ dimension: string; required: boolean }>;
  taxReportingMappings: Record<string, unknown>;
  openingBalance: Money;
  openingBalanceCurrency: CurrencyCode;
  sortOrder: number;
  createdAt: UtcDateTime;
  updatedAt: UtcDateTime;
  createdBy: UUID;
  updatedBy: UUID;
}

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
  createdAt: UtcDateTime;
  submittedBy: UUID | null;
  submittedAt: UtcDateTime | null;
  approvedBy: UUID | null;
  approvedAt: UtcDateTime | null;
  postedBy: UUID | null;
  postedAt: UtcDateTime | null;
  reversedBy: UUID | null;
  reversedAt: UtcDateTime | null;
  reversalJournalId: UUID | null;
  /** Set on a reversal journal: the journal it reverses. */
  reversesJournalId: UUID | null;
  rejectedBy: UUID | null;
  rejectedAt: UtcDateTime | null;
  rejectionReason: string | null;
  cancelledBy: UUID | null;
  cancelledAt: UtcDateTime | null;
  cancellationReason: string | null;
  lastEditedBy: UUID | null;
  lastEditedAt: UtcDateTime | null;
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
  effectiveAt: UtcDateTime;
  source: 'CENTRAL_BANK' | 'PROVIDER' | 'MANUAL' | 'CALCULATED';
  sourceReference: string | null;
  isOfficial: boolean;
  createdBy: UUID;
  createdAt: UtcDateTime;
}

export interface User {
  id: UUID;
  email: Email;
  emailVerified: boolean;
  passwordHash: string | null;
  mfaEnabled: boolean;
  mfaMethods: Array<{ type: string; secret?: string; credentialId?: string }>;
  recoveryCodes: string[];
  status: 'ACTIVE' | 'LOCKED' | 'SUSPENDED' | 'PENDING_VERIFICATION';
  profile: {
    firstName: string;
    lastName: string;
    firstNameAr: string;
    lastNameAr: string;
    language: string;
    timezone: string;
  };
  lastLoginAt: UtcDateTime | null;
  failedLoginAttempts: number;
  lockedUntil: UtcDateTime | null;
  createdAt: UtcDateTime;
  updatedAt: UtcDateTime;
}

export interface Membership {
  id: UUID;
  userId: UUID;
  tenantId: UUID;
  status: 'ACTIVE' | 'INVITED' | 'SUSPENDED' | 'REVOKED';
  invitedBy: UUID | null;
  invitedAt: UtcDateTime;
  acceptedAt: UtcDateTime | null;
  expiresAt: UtcDateTime | null;
}

export const createTenant = (overrides: Partial<Tenant> = {}): Tenant => ({
  id: createUuid(),
  name: `Test Tenant ${faker.number.int({ min: 1000, max: 9999 })}`,
  legalName: `Test Tenant ${faker.number.int({ min: 1000, max: 9999 })} LLC`,
  plan: 'PROFESSIONAL',
  status: 'ACTIVE',
  settings: {},
  createdAt: createUtcDateTime(new Date('2026-01-01T00:00:00Z')),
  updatedAt: createUtcDateTime(new Date('2026-01-01T00:00:00Z')),
  ...overrides,
});

export const createLegalEntity = (tenantId: UUID, overrides: Partial<LegalEntity> = {}): LegalEntity => ({
  id: createUuid(),
  tenantId,
  name: `Test Entity ${faker.number.int({ min: 1000, max: 9999 })}`,
  legalName: `Test Entity ${faker.number.int({ min: 1000, max: 9999 })} SAL`,
  registrationNumber: faker.string.numeric(8),
  taxId: faker.string.numeric(10),
  baseCurrency: createCurrencyCode('LBP'),
  fiscalYearStart: 1,
  coaTemplate: 'LEBANESE_STANDARD',
  status: 'ACTIVE',
  settings: {},
  createdAt: createUtcDateTime(new Date('2026-01-01T00:00:00Z')),
  updatedAt: createUtcDateTime(new Date('2026-01-01T00:00:00Z')),
  ...overrides,
});

export const createAccount = (chartOfAccountsId: UUID, overrides: Partial<Account> = {}): Account => {
  const accountType = faker.helpers.arrayElement(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']) as Account['accountType'];
  const normalBalance = accountType === 'ASSET' || accountType === 'EXPENSE' ? 'DEBIT' : 'CREDIT';
  return {
    id: createUuid(),
    chartOfAccountsId,
    parentId: null,
    code: `1${faker.string.numeric(3)}`,
    nameEn: faker.finance.accountName(),
    nameAr: `حساب ${faker.number.int({ min: 1000, max: 9999 })}`,
    accountType,
    normalBalance,
    isControlAccount: false,
    isActive: true,
    activeFrom: createBusinessDate(new Date('2026-01-01')),
    activeTo: null,
    blockedForPosting: false,
    reconciliationRequired: false,
    currencyRestriction: null,
    cashFlowClassification: 'OPERATING',
    balanceSheetClassification: null,
    plClassification: null,
    ociClassification: null,
    intercompanyDesignation: false,
    dimensionRequirements: [],
    taxReportingMappings: {},
    openingBalance: Money.ZERO,
    openingBalanceCurrency: createCurrencyCode('LBP'),
    sortOrder: faker.number.int({ min: 1, max: 1000 }),
    createdAt: createUtcDateTime(new Date('2026-01-01T00:00:00Z')),
    updatedAt: createUtcDateTime(new Date('2026-01-01T00:00:00Z')),
    createdBy: createUuid(),
    updatedBy: createUuid(),
    ...overrides,
  };
};

export const createExchangeRate = (overrides: Partial<ExchangeRate> = {}): ExchangeRate => ({
  id: createUuid(),
  fromCurrency: createCurrencyCode(faker.helpers.arrayElement(['USD', 'EUR', 'GBP', 'SAR'])),
  toCurrency: createCurrencyCode('LBP'),
  rateType: faker.helpers.arrayElement(['SPOT', 'CLOSING', 'AVERAGE', 'AGREED', 'HISTORICAL']),
  rate: faker.number.float({ min: 1000, max: 100000 }),
  effectiveAt: createUtcDateTime(new Date()),
  source: 'CENTRAL_BANK',
  sourceReference: null,
  isOfficial: true,
  createdBy: createUuid(),
  createdAt: createUtcDateTime(new Date()),
  ...overrides,
});

export const createUser = (overrides: Partial<User> = {}): User => ({
  id: createUuid(),
  email: createEmail(faker.internet.email()),
  emailVerified: true,
  passwordHash: '$argon2id$v=19$m=65536,t=3,p=4$salt$hash',
  mfaEnabled: false,
  mfaMethods: [],
  recoveryCodes: [],
  status: 'ACTIVE',
  profile: {
    firstName: faker.person.firstName(),
    lastName: faker.person.lastName(),
    firstNameAr: faker.person.firstName(),
    lastNameAr: faker.person.lastName(),
    language: 'en-US',
    timezone: 'Asia/Beirut',
  },
  lastLoginAt: null,
  failedLoginAttempts: 0,
  lockedUntil: null,
  createdAt: createUtcDateTime(new Date('2026-01-01T00:00:00Z')),
  updatedAt: createUtcDateTime(new Date('2026-01-01T00:00:00Z')),
  ...overrides,
});

export const createMembership = (userId: UUID, tenantId: UUID, overrides: Partial<Membership> = {}): Membership => ({
  id: createUuid(),
  userId,
  tenantId,
  status: 'ACTIVE',
  invitedBy: null,
  invitedAt: createUtcDateTime(new Date()),
  acceptedAt: createUtcDateTime(new Date()),
  expiresAt: null,
  ...overrides,
});

export const createBalancedJournal = (
  legalEntityId: UUID,
  lineCount: number = 2
): { header: JournalHeader; lines: JournalLine[] } => {
  // All lines belong to the header created below.
  const journalId = createUuid();
  const lines: JournalLine[] = [];
  let totalDebit: Money = Money.ZERO;
  let totalCredit: Money = Money.ZERO;

  for (let i = 0; i < lineCount - 1; i++) {
    const isDebit = faker.datatype.boolean();
    const amount = faker.number.float({ min: 1, max: 10000, fractionDigits: 2 });
    if (isDebit) {
      totalDebit = Money.add(totalDebit, amount);
      lines.push({
        id: createUuid(),
        journalId,
        lineNumber: i + 1,
        accountId: createUuid(),
        debitTxn: amount,
        creditTxn: null,
        debitFunc: Money.of(amount),
        creditFunc: Money.ZERO,
        currency: createCurrencyCode('LBP'),
        exchangeRate: 1,
        customerId: null,
        supplierId: null,
        employeeId: null,
        assetId: null,
        projectId: null,
        costCenterId: null,
        departmentId: null,
        profitCenterId: null,
        branchId: null,
        taxCodeId: null,
        taxAmountFunc: null,
        taxClassification: null,
        description: faker.lorem.sentence(),
        descriptionAr: null,
        sourceLineReference: null,
      });
    } else {
      totalCredit = Money.add(totalCredit, amount);
      lines.push({
        id: createUuid(),
        journalId,
        lineNumber: i + 1,
        accountId: createUuid(),
        debitTxn: null,
        creditTxn: amount,
        debitFunc: Money.ZERO,
        creditFunc: Money.of(amount),
        currency: createCurrencyCode('LBP'),
        exchangeRate: 1,
        customerId: null,
        supplierId: null,
        employeeId: null,
        assetId: null,
        projectId: null,
        costCenterId: null,
        departmentId: null,
        profitCenterId: null,
        branchId: null,
        taxCodeId: null,
        taxAmountFunc: null,
        taxClassification: null,
        description: faker.lorem.sentence(),
        descriptionAr: null,
        sourceLineReference: null,
      });
    }
  }

  // Exact decimal arithmetic, so the balancing line closes the journal exactly.
  const balance = Money.sub(totalDebit, totalCredit);
  const lastLineNum = lineCount;
  if (Money.isPositive(balance)) {
    lines.push({
      id: createUuid(),
      journalId,
      lineNumber: lastLineNum,
      accountId: createUuid(),
      debitTxn: null,
      creditTxn: Money.toNumber(balance),
      debitFunc: Money.ZERO,
      creditFunc: balance,
      currency: createCurrencyCode('LBP'),
      exchangeRate: 1,
      customerId: null,
      supplierId: null,
      employeeId: null,
      assetId: null,
      projectId: null,
      costCenterId: null,
      departmentId: null,
      profitCenterId: null,
      branchId: null,
      taxCodeId: null,
      taxAmountFunc: null,
      taxClassification: null,
      description: 'Balancing entry',
      descriptionAr: null,
      sourceLineReference: null,
    });
  } else if (Money.isNegative(balance)) {
    lines.push({
      id: createUuid(),
      journalId,
      lineNumber: lastLineNum,
      accountId: createUuid(),
      debitTxn: Money.toNumber(Money.abs(balance)),
      creditTxn: null,
      debitFunc: Money.abs(balance),
      creditFunc: Money.ZERO,
      currency: createCurrencyCode('LBP'),
      exchangeRate: 1,
      customerId: null,
      supplierId: null,
      employeeId: null,
      assetId: null,
      projectId: null,
      costCenterId: null,
      departmentId: null,
      profitCenterId: null,
      branchId: null,
      taxCodeId: null,
      taxAmountFunc: null,
      taxClassification: null,
      description: 'Balancing entry',
      descriptionAr: null,
      sourceLineReference: null,
    });
  }

  return {
    header: {
      id: journalId,
      tenantId: createUuid(),
      legalEntityId,
      journalNumber: `JE-${faker.number.int({ min: 100000, max: 999999 })}`,
      source: 'MANUAL',
      documentReference: null,
      accountingDate: createBusinessDate(new Date()),
      documentDate: createBusinessDate(new Date()),
      periodId: createUuid(),
      transactionCurrency: createCurrencyCode('LBP'),
      exchangeRate: 1,
      functionalCurrency: createCurrencyCode('LBP'),
      description: 'Test journal',
      descriptionAr: null,
      attachmentIds: [],
      status: 'DRAFT',
      postingRuleVersion: '1.0.0',
      idempotencyKey: createUuid(),
      createdBy: createUuid(),
      createdAt: createUtcDateTime(new Date()),
      submittedBy: null,
      submittedAt: null,
      approvedBy: null,
      approvedAt: null,
      postedBy: null,
      postedAt: null,
      reversedBy: null,
      reversedAt: null,
      reversalJournalId: null,
      reversesJournalId: null,
      rejectedBy: null,
      rejectedAt: null,
      rejectionReason: null,
      cancelledBy: null,
      cancelledAt: null,
      cancellationReason: null,
      lastEditedBy: null,
      lastEditedAt: null,
      version: 1,
      reversalReason: null,
    },
    lines,
  };
};

export const createJournalHeader = (legalEntityId: UUID, overrides: Partial<JournalHeader> = {}): JournalHeader => ({
  id: createUuid(),
  tenantId: createUuid(),
  legalEntityId,
  journalNumber: `JE-${faker.number.int({ min: 100000, max: 999999 })}`,
  source: 'MANUAL',
  documentReference: null,
  accountingDate: createBusinessDate(new Date()),
  documentDate: createBusinessDate(new Date()),
  periodId: createUuid(),
  transactionCurrency: createCurrencyCode('LBP'),
  exchangeRate: 1,
  functionalCurrency: createCurrencyCode('LBP'),
  description: faker.lorem.sentence(),
  descriptionAr: null,
  attachmentIds: [],
  status: 'DRAFT',
  postingRuleVersion: '1.0.0',
  idempotencyKey: createUuid(),
  createdBy: createUuid(),
  createdAt: createUtcDateTime(new Date()),
  submittedBy: null,
  submittedAt: null,
  approvedBy: null,
  approvedAt: null,
  postedBy: null,
  postedAt: null,
  reversedBy: null,
  reversedAt: null,
  reversalJournalId: null,
  reversesJournalId: null,
  rejectedBy: null,
  rejectedAt: null,
  rejectionReason: null,
  cancelledBy: null,
  cancelledAt: null,
  cancellationReason: null,
  lastEditedBy: null,
  lastEditedAt: null,
  version: 1,
  reversalReason: null,
  ...overrides,
});

export const createJournalLine = (journalId: UUID, accountId: UUID, overrides: Partial<JournalLine> = {}): JournalLine => {
  const isDebit = faker.datatype.boolean();
  const amount = faker.number.float({ min: 1, max: 10000 });
  return {
    id: createUuid(),
    journalId,
    lineNumber: 1,
    accountId,
    debitTxn: isDebit ? amount : null,
    creditTxn: isDebit ? null : amount,
    debitFunc: isDebit ? Money.of(amount) : Money.ZERO,
    creditFunc: isDebit ? Money.ZERO : Money.of(amount),
    currency: createCurrencyCode('LBP'),
    exchangeRate: 1,
    customerId: null,
    supplierId: null,
    employeeId: null,
    assetId: null,
    projectId: null,
    costCenterId: null,
    departmentId: null,
    profitCenterId: null,
    branchId: null,
    taxCodeId: null,
    taxAmountFunc: null,
    taxClassification: null,
    description: faker.lorem.sentence(),
    descriptionAr: null,
    sourceLineReference: null,
    ...overrides,
  };
};