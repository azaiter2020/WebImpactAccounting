/**
 * Files attached to a journal or document (GET/POST /entities/:entityId/attachments,
 * GET/DELETE …/attachments/:id). Uploads are the raw file with its name in the query;
 * the API checks the kind by content too, keeps at most 50 files a record, and lets a
 * file be removed only while its record is a draft (a journal also when rejected).
 * A customer's or supplier's files can be removed at any time (its status is 'OPEN').
 */
import { readApiError, type ApiError } from './api-error';
import type { Locale } from './i18n';
import { toCsv } from './reports';

type Fetch = typeof fetch;

export type OwnerType = 'journal' | 'ar_invoice' | 'ap_invoice' | 'ar_receipt' | 'ap_payment' | 'fixed_asset' | 'expense_claim'
  | 'customer' | 'supplier' | 'sales_order' | 'purchase_order'
  | 'sales_quotation' | 'purchase_requisition' | 'ar_credit_note' | 'ap_credit_note' | 'project' | 'bank_statement' | 'cash_transaction';

export type Attachment = {
  id: string;
  ownerType: OwnerType;
  ownerId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  checksum: string;
  uploadedBy: string;
  uploadedByEmail: string | null;
  uploadedAt: string;
};

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_EXTENSIONS = ['pdf', 'png', 'jpg', 'jpeg', 'csv', 'xlsx', 'docx'] as const;
/** For the file picker. */
export const ATTACHMENT_ACCEPT = ATTACHMENT_EXTENSIONS.map((e) => `.${e}`).join(',');

const REMOVABLE_WHILE: Record<OwnerType, readonly string[]> = {
  journal: ['DRAFT', 'REJECTED'],
  ar_invoice: ['DRAFT'],
  ap_invoice: ['DRAFT'],
  ar_receipt: [],
  ap_payment: [],
  fixed_asset: [],
  expense_claim: ['DRAFT', 'REJECTED'],
  customer: ['OPEN'],
  supplier: ['OPEN'],
  sales_order: ['DRAFT'],
  purchase_order: ['DRAFT'],
  sales_quotation: ['DRAFT'],
  purchase_requisition: ['DRAFT', 'REJECTED'],
  ar_credit_note: ['DRAFT'],
  ap_credit_note: ['DRAFT'],
  project: ['ACTIVE'],
  bank_statement: ['OPEN'],
  cash_transaction: [],
};

/** Whether the record's files can still be removed (the API decides too). */
export function attachmentsRemovable(ownerType: OwnerType, status: string): boolean {
  return REMOVABLE_WHILE[ownerType].includes(status);
}

/** Why the file can't be attached, before sending it: 'empty', 'tooLarge', 'kind', or null. */
export function attachmentProblem(file: { name: string; size: number }): 'empty' | 'tooLarge' | 'kind' | null {
  if (file.size === 0) return 'empty';
  if (file.size > MAX_ATTACHMENT_BYTES) return 'tooLarge';
  const dot = file.name.lastIndexOf('.');
  const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : '';
  return (ATTACHMENT_EXTENSIONS as readonly string[]).includes(ext) ? null : 'kind';
}

/** A size for people: 812 B, 14.2 KB, 3.4 MB (Latin digits in both languages, like the amounts). */
export function fileSize(bytes: number, locale: Locale = 'en'): string {
  const units = locale === 'ar' ? ['بايت', 'ك.ب', 'م.ب'] : ['B', 'KB', 'MB'];
  if (bytes < 1024) return `${bytes} ${units[0]}`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} ${units[1]}`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} ${units[2]}`;
}

const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/attachments`;
const auth = (token: string | null): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});

const failure = (response: Response, fallback: string): Promise<ApiError> => readApiError(response, fallback);

export async function listAttachments(token: string | null, entityId: string, ownerType: OwnerType, ownerId: string, fetcher: Fetch = fetch): Promise<Attachment[]> {
  const query = new globalThis.URLSearchParams({ ownerType, ownerId });
  const response = await fetcher(`${base(entityId)}?${query}`, { headers: auth(token) });
  if (!response.ok) throw await failure(response, 'The files could not be loaded');
  return (await response.json()).attachments;
}

/** Every kind of record that takes files, in the order the register's filter lists them. */
export const OWNER_TYPES: readonly OwnerType[] = [
  'journal', 'ar_invoice', 'ap_invoice', 'ar_receipt', 'ap_payment', 'ar_credit_note', 'ap_credit_note', 'sales_quotation', 'sales_order',
  'purchase_requisition', 'purchase_order', 'customer', 'supplier', 'expense_claim', 'fixed_asset', 'project', 'bank_statement', 'cash_transaction',
];

/** A file in the company's register, with the record it belongs to as a person names it (null: the record is gone). */
export type RegisterFile = Attachment & {
  reference: string | null;
  /** A cash entry's journal, where the entry is opened (null for other records). */
  journalId?: string | null;
};
export type FileRegister = { attachments: RegisterFile[]; more: boolean };

/** The company's files, newest first: by kind of record and by part of the file name; `before` pages on. */
export async function listFileRegister(
  token: string | null, entityId: string, options: { ownerType?: OwnerType | ''; q?: string; limit?: number; before?: string } = {}, fetcher: Fetch = fetch
): Promise<FileRegister> {
  const query = new globalThis.URLSearchParams();
  if (options.ownerType) query.set('ownerType', options.ownerType);
  if (options.q) query.set('q', options.q);
  if (options.limit) query.set('limit', String(options.limit));
  if (options.before) query.set('before', options.before);
  const response = await fetcher(`${base(entityId)}/register${query.size ? `?${query}` : ''}`, { headers: auth(token) });
  if (!response.ok) throw await failure(response, 'The files could not be loaded');
  return response.json();
}

/** The screen that opens a file's record, where there is one. */
export function ownerHref(ownerType: OwnerType, ownerId: string): string | null {
  const id = encodeURIComponent(ownerId);
  switch (ownerType) {
    case 'journal': return `/journals?id=${id}`;
    case 'ar_invoice': return `/ar/invoices?id=${id}`;
    case 'ap_invoice': return `/ap/invoices?id=${id}`;
    case 'sales_order': return `/ar/orders?id=${id}`;
    case 'purchase_order': return `/ap/orders?id=${id}`;
    case 'expense_claim': return `/ap/expense-claims?id=${id}`;
    case 'customer': return `/ar?id=${id}`;
    case 'supplier': return `/ap?id=${id}`;
    case 'project': return `/phase4?section=projects&project=${id}`;
    case 'purchase_requisition': return `/ap/requisitions?id=${id}`;
    // Records whose own screen is their printed copy.
    case 'ar_receipt': return `/ar/receipts/print?id=${id}`;
    case 'ap_payment': return `/ap/payments/print?id=${id}`;
    case 'ar_credit_note': return `/ar/credit-notes/print?id=${id}`;
    case 'ap_credit_note': return `/ap/credit-notes/print?id=${id}`;
    case 'sales_quotation': return `/ar/quotations/print?id=${id}`;
    case 'fixed_asset': return `/phase4/asset-card?id=${id}`;
    case 'bank_statement': return `/cash/bank/print?id=${id}`;
    default: return null;
  }
}

/** At most this many register pages (of 200) go into one download. */
export const REGISTER_EXPORT_PAGES = 50;

/**
 * Every register file matching the filters, newest first, page by page.
 * `complete` is false when there were more than the cap allows.
 */
export async function allRegisterFiles(
  token: string | null, entityId: string, options: { ownerType?: OwnerType | ''; q?: string } = {}, fetcher: Fetch = fetch, pages = REGISTER_EXPORT_PAGES
): Promise<{ files: RegisterFile[]; complete: boolean }> {
  const files: RegisterFile[] = [];
  for (let page = 0; page < pages; page++) {
    const next = await listFileRegister(token, entityId, { ...options, limit: 200, ...(files.length ? { before: files[files.length - 1]!.id } : {}) }, fetcher);
    files.push(...next.attachments);
    if (!next.more || next.attachments.length === 0) return { files, complete: true };
  }
  return { files, complete: false };
}

/** Typed text a spreadsheet would run as a formula starts with an apostrophe instead. */
const cellText = (v: string | null | undefined) => (v && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v ?? '');

/**
 * The register as CSV, for an auditor: file, kind of record, the record, size
 * in bytes, its SHA-256 checksum (to show a copy is the same file), who
 * attached it and when (ISO time).
 */
export function registerCsv(files: readonly RegisterFile[], headers: readonly string[], kindOf: (ownerType: OwnerType) => string): string {
  return toCsv([
    [...headers],
    ...files.map((f) => [
      cellText(f.fileName), kindOf(f.ownerType), cellText(f.reference), f.fileSize, f.checksum, cellText(f.uploadedByEmail), f.uploadedAt,
    ]),
  ]);
}

/** Where a register file's record opens: its own screen, or a cash entry's journal. */
export function registerHref(file: Pick<RegisterFile, 'ownerType' | 'ownerId' | 'journalId'>): string | null {
  return ownerHref(file.ownerType, file.ownerId) ?? (file.journalId ? `/journals?id=${encodeURIComponent(file.journalId)}` : null);
}

export async function uploadAttachment(
  token: string | null, entityId: string, ownerType: OwnerType, ownerId: string, file: globalThis.Blob & { name: string }, fetcher: Fetch = fetch
): Promise<Attachment> {
  const query = new globalThis.URLSearchParams({ ownerType, ownerId, fileName: file.name });
  const response = await fetcher(`${base(entityId)}?${query}`, {
    method: 'POST',
    headers: { ...auth(token), 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  if (!response.ok) throw await failure(response, 'The file could not be attached');
  return response.json();
}

export async function downloadAttachment(token: string | null, entityId: string, id: string, fetcher: Fetch = fetch): Promise<globalThis.Blob> {
  const response = await fetcher(`${base(entityId)}/${encodeURIComponent(id)}`, { headers: auth(token) });
  if (!response.ok) throw await failure(response, 'The file could not be downloaded');
  return response.blob();
}

export async function deleteAttachment(token: string | null, entityId: string, id: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`${base(entityId)}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: auth(token) });
  if (!response.ok) throw await failure(response, 'The file could not be removed');
}

/** A list with one record's file count set (after its files panel loaded): the same list when nothing changes. */
export function withFileCount<T extends { id: string; fileCount?: number | undefined }>(rows: T[] | null, id: string | null, count: number): T[] | null {
  if (!rows || !id || !rows.some((r) => r.id === id && (r.fileCount ?? 0) !== count)) return rows;
  return rows.map((r) => (r.id === id ? { ...r, fileCount: count } : r));
}
