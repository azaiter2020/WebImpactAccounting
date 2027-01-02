'use client';

import { FileInput, FileOutput, Paperclip, Plus, Printer } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { withFileCount } from '../lib/attachments';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { AttachmentsPanel } from './AttachmentsPanel';
import { CreditNotesPanel } from './CreditNotesPanel';
import { ApplyCreditsPanel } from './ApplyCreditsPanel';
import { RecordHistory } from './RecordHistory';
import { EmptyState } from './EmptyState';
import { LoadProblem } from './LoadProblem';
import { useLocale } from './LocaleProvider';
import { RecordDialog } from './RecordDialog';
import { PartyHoldNote } from './PartyHold';
import { PageHeader } from './PageHeader';
import { can } from '../lib/access';
import { ApiError, errorText } from '../lib/api-error';
import { amountString, formatAmount } from '../lib/amounts';
import {
  KIND_TEXT, STATUS_TEXT, canPostInvoice, paymentTerms, termsDueDate, getCustomerCredit, type CreditPosition, invoiceStatusLabel, createInvoice, deleteInvoice, functionalTotal, getInvoice,
  invoiceEditForm, invoiceFormProblem, invoiceRequest, invoiceTotals, isEditableInvoice, listInvoices, listParties, listUnmatchedReceipts, matchLineToReceipt, newInvoiceForm, noRate,
  postInvoice, rateProblem, receiptsForSupplier, invoiceFilterFromAddress, statedRate, updateInvoice, lineWithItem, fillInvoicePrices, lineWithWarehouse, startingWarehouse, itemGroups, movesStock, STOCK_SEPARATE, STOCK_UNSAID,
  type Invoice, type InvoiceDetail, type InvoiceFilter, type InvoiceForm, type InvoiceLineForm, type Kind, type Party, type RateField as Rate, type UnmatchedReceipt,
} from '../lib/ar-ap';
import { listCurrencies, type Currency } from '../lib/currencies';
import { priceMap, priceNote } from '../lib/price-lists';
import { usePriceLookup } from './usePriceLookup';
import { useLastPrices } from './useLastPrices';
import { lastPriceMap } from '../lib/item-prices';
import { getOrder, invoiceFromOrder, listOrderItems, type OrderItem } from '../lib/orders';
import { listStock, listWarehouses, type StockRow, type Warehouse } from '../lib/inventory';
import { movementPrintHref } from '../lib/movement-print';
import { invoicePrintHref } from '../lib/invoice-print';
import { purchaseVoucherHref } from '../lib/purchase-invoice-print';
import { emailStatusKey } from '../lib/payment-reminders';
import { listAccounts, postableAccounts, type Account } from '../lib/fx-revaluation';
import { localToday } from '../lib/periods';
import { activeChoices, itemLabel, listProjectTags, type StructureItem } from '../lib/structure';
import { listEntities } from '../lib/session';
import { RateField } from './RateField';
import { seriesFor, type Series } from '../lib/document-series';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { Sidebar } from './Sidebar';
import { useLoads } from '../lib/use-loads';
import { lineTaxCodes, withLineTax, withOrderTaxCodes } from '../lib/invoice-tax';
import { useTaxCodes } from '../lib/use-tax-codes';
import { invoiceFiller } from '../lib/default-accounts';
import { useDefaultAccounts } from '../lib/use-default-accounts';
import { FormProblem } from './FormProblem';
import type { Problem } from '../lib/form-problem';

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `inv-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const LINE_TYPES: Record<Kind, string[]> = { ar: ['REVENUE'], ap: ['EXPENSE', 'ASSET'] };
const TAX_TYPES = ['LIABILITY', 'ASSET'];
const INVOICE_TONE: Record<string, string> = { DRAFT: 'tone-neutral', POSTED: 'tone-info', PAID: 'tone-success' };

/** Customer invoices (kind 'ar') or supplier invoices ('ap'): enter drafts, post them, see what settled them. */
export function InvoicesScreen({ kind }: { kind: Kind }) {
  const t = KIND_TEXT[kind];
  const { token, entityId, access, session } = useSession();
  const { locale, t: tr } = useLocale();
  const userId = session?.user?.id ?? null;
  const allowed = {
    create: can(access, kind === 'ar' ? 'createArInvoice' : 'createApInvoice'),
    post: can(access, kind === 'ar' ? 'postArInvoice' : 'postApInvoice'),
    apply: can(access, kind === 'ar' ? 'createReceipt' : 'createPayment'),
    overrideCredit: kind === 'ar' && can(access, 'overrideCreditLimit'),
  };
  const [baseCurrency, setBaseCurrency] = useState('');
  const [parties, setParties] = useState<Party[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [filter, setFilter] = useState<InvoiceFilter>({});
  // A filter in the address (a link from the close checklist) applies before the first load.
  const [addressRead, setAddressRead] = useState(false);
  useEffect(() => {
    setFilter(invoiceFilterFromAddress(globalThis.location.search));
    setAddressRead(true);
  }, []);
  const ranged = !!(filter.booked || filter.from || filter.to);
  const [invoices, setInvoices] = useState<Invoice[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [form, setForm] = useState<InvoiceForm | null>(null);
  /** The draft the form edits, or null for a new invoice. */
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [formKey, setFormKey] = useState(newKey);
  const [selected, setSelected] = useState<InvoiceDetail | null>(null);
  // The list's paperclip count follows uploads and removals in the open record's files panel.
  const openId = selected?.id ?? null;
  const countFiles = useCallback((count: number) => setInvoices((rows) => withFileCount(rows, openId, count)), [openId]);
  const [postRate, setPostRate] = useState<Rate>(noRate());
  /** A customer invoice draft: the customer's credit position, and whether posting was refused over the limit. */
  const [credit, setCredit] = useState<CreditPosition | null>(null);
  const [overLimit, setOverLimit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem | string>('');
  const [notice, setNotice] = useState('');
  /** Supplier invoices: goods receipts a line can be matched to, and the GRNI account it is then coded to. */
  const [receipts, setReceipts] = useState<UnmatchedReceipt[]>([]);
  const [grniAccountId, setGrniAccountId] = useState<string | null>(null);
  /** Customer invoices: the sales order the form bills, when opened from one. */
  const [billing, setBilling] = useState<{ number: string; inexact: boolean } | null>(null);

  // Opened from a sales order (/ar/invoices?fromOrder=<id>): the form starts with what is left to invoice on it.
  // The company's invoice series, read again after each save so the next number shown is current.
  const [series, setSeries] = useState<Series | null>(null);
  const seriesDate = form?.invoiceDate;
  useEffect(() => {
    if (!token || !entityId || !allowed.create) return;
    let current = true;
    void seriesFor(token, entityId, kind === 'ar' ? 'AR_INVOICE' : 'AP_INVOICE', seriesDate).then((s) => { if (current) setSeries(s); });
    return () => { current = false; };
  }, [kind, token, entityId, allowed.create, formKey, seriesDate]);

  useEffect(() => {
    if (kind !== 'ar' || !token || !entityId || !allowed.create) return;
    const orderId = new globalThis.URLSearchParams(globalThis.location.search).get('fromOrder');
    if (!orderId) return;
    let current = true;
    getOrder(token, entityId, 'ar', orderId).then((order) => {
      if (!current) return;
      const { form: filled, inexact } = invoiceFromOrder(order, localToday(new Date()));
      setForm(filled);
      setEditingId(null);
      setSubmitted(false);
      setBilling({ number: order.order_number, inexact });
      globalThis.history.replaceState(null, '', globalThis.location.pathname);
    }, (e: unknown) => { if (current) setError(errorText(e, tr, tr('fail.loadTheOrder'))); });
    return () => { current = false; };
  }, [kind, token, entityId, allowed.create, tr]);

  // Tax codes a line can take. Every change to the form goes through changeForm, so a coded line's tax follows its amount.
  const taxCodes = useTaxCodes(token, entityId, form !== null);
  const retax = useRef((_before: InvoiceForm, after: InvoiceForm) => after);
  const decimalsOf = (currency: string) => currencies.find((c) => c.code === currency)?.minorUnits ?? 2;
  // The accounts and tax codes a line takes by itself: its item's own, else the company's.
  const [items, setItems] = useState<OrderItem[]>([]);
  const defaults = useDefaultAccounts(token, entityId, form !== null);
  const filler = useMemo(() => invoiceFiller(kind, defaults, accounts, taxCodes, items), [kind, defaults, accounts, taxCodes, items]);
  retax.current = (before, after) => filler.withTaxAccount(before, withLineTax(before, after, taxCodes, decimalsOf(after.currency)));
  const changeForm = useCallback((change: (f: InvoiceForm) => InvoiceForm) => setForm((f) => (f ? retax.current(f, change(f)) : f)), []);
  // A new invoice's empty lines are filled once the lists they are filled from are here. An invoice being changed stays as it was saved.
  useEffect(() => {
    if (!editingId) changeForm(filler.start);
  }, [filler, editingId, changeForm]);
  // A sales order holds its tax without a code: its lines take the code that gives that tax once the codes are here.
  const billedDecimals = billing && form ? decimalsOf(form.currency) : 2;
  useEffect(() => {
    if (billing && taxCodes.length > 0) setForm((f) => (f ? withOrderTaxCodes(f, taxCodes, billedDecimals) : f));
  }, [billing, taxCodes, billedDecimals]);

  // Projects a line can be income or cost of (none offered to someone who may not read projects).
  const [projects, setProjects] = useState<StructureItem[]>([]);
  const mayReadProjects = can(access, 'readProjects');
  useEffect(() => {
    if (!token || !entityId || !mayReadProjects) return;
    let current = true;
    listProjectTags(token, entityId).then((p) => { if (current) setProjects(p); }, () => { /* Then lines are not tagged. */ });
    return () => { current = false; };
  }, [token, entityId, mayReadProjects]);
  const projectName = (id: string) => { const p = projects.find((x) => x.id === id); return p ? itemLabel(p, locale) : '…'; };

  // A customer's price list: an item chosen on a line takes its price (a price arriving late fills lines still without one).
  const lookup = usePriceLookup(token, entityId, kind === 'ar' && form ? { customerId: form.partyId, date: form.invoiceDate, currency: form.currency } : null, can(access, 'readPrices'));
  // A supplier's last prices: an item chosen on a supplier invoice line takes what was last paid to them in the invoice's currency.
  const last = useLastPrices(token, entityId, kind === 'ap' && form ? { supplierId: form.partyId, currency: form.currency } : null, can(access, 'readPurchaseInvoices'));
  const listPrices = kind === 'ap' ? lastPriceMap(last) : priceMap(lookup);
  const pricesKey = JSON.stringify(listPrices);
  useEffect(() => {
    const prices = JSON.parse(pricesKey) as Record<string, string>;
    if (Object.keys(prices).length > 0) changeForm((f) => ({ ...f, lines: fillInvoicePrices(f.lines, prices) }));
  }, [pricesKey, changeForm]);

  // Items a line can name (none offered to someone who may not read items).
  // Where a stock item can be sold from or bought into, and how much is there.
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [stock, setStock] = useState<StockRow[]>([]);
  const mayReadItems = can(access, 'readItems');
  const hasStock = mayReadItems && !access?.modulesOff?.includes('inventory');
  useEffect(() => {
    if (!token || !entityId || !mayReadItems || !form) return;
    let current = true;
    // The warehouses arrive with the items, so that an item chosen at once is asked where it moves.
    void Promise.all([
      listOrderItems(token, entityId).catch((): OrderItem[] => [] /* Then lines name no item. */),
      !hasStock ? [] : listWarehouses(token, entityId).catch((): Warehouse[] => [] /* Then the invoice moves no stock. */),
      !hasStock ? [] : listStock(token, entityId).catch((): StockRow[] => [] /* Then what is there is not shown. */),
    ]).then(([offered, places, there]) => {
      if (!current) return;
      setItems(offered);
      setWarehouses(places);
      setStock(there);
    });
    return () => { current = false; };
  }, [token, entityId, mayReadItems, hasStock, !!form]); // eslint-disable-line react-hooks/exhaustive-deps
  const inStock = (itemId: string | undefined, warehouseId: string) => stock.find((s) => s.item_id === itemId && s.warehouse_id === warehouseId)?.quantity ?? '0';

  // A customer invoice waiting to be posted: what the customer owes against their limit.
  const creditFor = kind === 'ar' && can(access, 'seeCreditLimits') && selected?.status === 'DRAFT' ? selected.partyId : null;
  useEffect(() => {
    setCredit(null);
    if (!token || !entityId || !creditFor) return;
    let current = true;
    getCustomerCredit(token, entityId, creditFor).then((c) => { if (current) setCredit(c); }, () => { /* The post still checks. */ });
    return () => { current = false; };
  }, [token, entityId, creditFor, selected?.id]);

  // Opened on one invoice (/ar/invoices?id=<id>, e.g. from the ageing): show it.
  useEffect(() => {
    if (!token || !entityId) return;
    const id = new globalThis.URLSearchParams(globalThis.location.search).get('id');
    if (!id) return;
    globalThis.history.replaceState(null, '', globalThis.location.pathname);
    getInvoice(token, entityId, kind, id).then(setSelected, (e: unknown) => setError(errorText(e, tr, tr('fail.loadTheInvoice'))));
  }, [token, entityId, kind, tr]);

  const loads = useLoads();
  const { watch } = loads;

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    const keep = <T,>(set: (v: T) => void) => (v: T) => { if (current) set(v); };
    watch('listEntities', listEntities(token).then((entities) => { if (current) setBaseCurrency(entities.find((e) => e.id === entityId)?.baseCurrency ?? ''); }));
    watch('listParties', listParties(token, entityId, kind).then(keep(setParties)));
    watch('listAccounts', listAccounts(token, entityId).then(keep(setAccounts)));
    watch('listCurrencies', listCurrencies(token).then(keep(setCurrencies)));
    return () => { current = false; };
  }, [token, entityId, kind, watch]);

  useEffect(() => {
    if (!token || !entityId || !addressRead) return;
    let current = true;
    listInvoices(token, entityId, kind, filter).then(
      (page) => { if (current) { setInvoices(page.invoices); setNextCursor(page.nextCursor); } },
      (e: unknown) => { if (current) setError(errorText(e, tr, tr('fail.loadTheInvoices'))); },
    );
    return () => { current = false; };
  }, [token, entityId, kind, filter, tr, addressRead]);

  async function reload() {
    const page = await listInvoices(token, entityId, kind, filter);
    setInvoices(page.invoices);
    setNextCursor(page.nextCursor);
  }

  async function loadMore() {
    if (!nextCursor) return;
    setBusy(true);
    try {
      const page = await listInvoices(token, entityId, kind, filter, nextCursor);
      setInvoices((list) => [...(list ?? []), ...page.invoices.filter((i) => !list?.some((k) => k.id === i.id))]);
      setNextCursor(page.nextCursor);
    } catch (e) {
      setError(errorText(e, tr, tr('fail.loadTheInvoices')));
    } finally {
      setBusy(false);
    }
  }

  async function open(id: string) {
    setError('');
    setPostRate(noRate());
    setOverLimit(false);
    setConfirmDelete(false);
    try {
      setSelected(await getInvoice(token, entityId, kind, id));
    } catch (e) {
      setError(errorText(e, tr, tr('fail.loadTheInvoice')));
    }
  }

  /** The receipts a line of this form can name: those on no invoice, plus the ones on the draft being edited. */
  function loadReceipts(invoiceId: string | null) {
    if (kind !== 'ap') return;
    setReceipts([]);
    listUnmatchedReceipts(token, entityId, invoiceId).then(
      (r) => { setReceipts(r.receipts); setGrniAccountId(r.grniAccountId); },
      () => { setReceipts([]); setGrniAccountId(null); },
    );
  }

  function chooseReceipt(index: number, receiptId: string) {
    const receipt = receipts.find((r) => r.id === receiptId) ?? null;
    if (grniAccountId) changeForm((f) => ({ ...f, lines: f.lines.map((l, i) => (i === index ? matchLineToReceipt(l, receipt, grniAccountId) : l)) }));
  }

  const numbered = !editingId && series !== null;
  const problem = form ? invoiceFormProblem(form, kind, parties, baseCurrency, locale, numbered) : null;
  const totals = form ? invoiceTotals(form) : null;
  const edit = (change: Partial<InvoiceForm>) => changeForm((f) => ({ ...f, ...change }));
  const editLine = (index: number, change: Partial<InvoiceLineForm>) =>
    changeForm((f) => ({ ...f, lines: f.lines.map((l, i) => (i === index ? { ...l, ...change } : l)) }));

  function chooseParty(partyId: string) {
    const party = parties.find((p) => p.id === partyId);
    const usual = party?.currency && currencies.some((c) => c.code === party.currency) ? party.currency : null;
    const due = form ? termsDueDate(form.invoiceDate, party) : null;
    edit({ partyId, ...(usual ? { currency: usual, rate: noRate() } : {}), ...(due ? { dueDate: due } : {}) });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    setSubmitted(true);
    if (problem) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const saved = editingId
        ? await updateInvoice(token, entityId, kind, editingId, invoiceRequest(form, kind, parties, baseCurrency, null))
        : await createInvoice(token, entityId, kind, invoiceRequest(form, kind, parties, baseCurrency, formKey));
      setNotice(editingId
        ? tr('inv.savedEdit', { number: saved.invoice_number })
        : tr('inv.savedNew', { number: saved.invoice_number, who: tr(allowed.post ? 'inv.anotherUser' : 'inv.anApprover') }));
      setForm(null);
      setEditingId(null);
      setBilling(null);
      setSubmitted(false);
      setFormKey(newKey());
      await reload();
      await open(saved.id);
    } catch (e) {
      setError(errorText(e, tr, tr('fail.saveTheInvoice')));
    } finally {
      setBusy(false);
    }
  }

  function startEdit(invoice: InvoiceDetail) {
    setForm(invoiceEditForm(invoice));
    setEditingId(invoice.id);
    loadReceipts(invoice.id);
    setSubmitted(false);
    setSelected(null);
    setError('');
    setNotice('');
  }

  function closeForm() {
    setForm(null);
    setEditingId(null);
    setBilling(null);
  }

  async function remove(invoice: InvoiceDetail) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await deleteInvoice(token, entityId, kind, invoice.id);
      setNotice(tr('inv.deleted', { number: invoice.invoiceNumber }));
      setSelected(null);
      setConfirmDelete(false);
      await reload();
    } catch (e) {
      setError(errorText(e, tr, tr('fail.deleteTheInvoice')));
    } finally {
      setBusy(false);
    }
  }

  async function post(invoice: InvoiceDetail, overrideCreditLimit = false) {
    const needsRate = invoice.currency !== baseCurrency && invoice.exchangeRate === null;
    const rateIssue = needsRate ? rateProblem(postRate, invoice.currency, baseCurrency, true, locale) : null;
    if (rateIssue) { setError(rateIssue); return; }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const posted = await postInvoice(token, entityId, kind, invoice.id, needsRate ? statedRate(postRate, invoice.currency, baseCurrency) : {}, fetch,
        overrideCreditLimit ? { overrideCreditLimit: true } : {});
      setOverLimit(false);
      setNotice(invoice.currency !== baseCurrency ? tr('inv.postedAt', { number: invoice.invoiceNumber, rate: posted.exchangeRate ?? '' }) : tr('inv.posted', { number: invoice.invoiceNumber }));
      await reload();
      await open(invoice.id);
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'credit_limit_exceeded' || e.code === 'credit_limit_exceeded_hidden')) setOverLimit(true);
      setError(errorText(e, tr, tr('fail.postTheInvoice')));
    } finally {
      setBusy(false);
    }
  }

  const lineAccounts = accounts.filter((a) => LINE_TYPES[kind].includes(a.accountType));
  const taxAccounts = accounts.filter((a) => TAX_TYPES.includes(a.accountType));
  const accountName = (id: string | null) => {
    const a = accounts.find((x) => x.id === id);
    return a ? `${a.code} ${locale === 'ar' && a.nameAr ? a.nameAr : a.nameEn}` : (id ?? '');
  };
  const functional = form && totals ? functionalTotal(totals.total, form, baseCurrency) : null;
  const accountLabel = (a: Account) => `${a.code} ${locale === 'ar' && a.nameAr ? a.nameAr : a.nameEn}`;
  const startNew = () => { setForm(filler.start(newInvoiceForm(localToday(new Date()), baseCurrency))); setEditingId(null); setSubmitted(false); loadReceipts(null); };
  const matching = kind === 'ap' && grniAccountId !== null && (receipts.length > 0 || !!form?.lines.some((l) => l.goodsReceiptId));
  const grniAccount = accounts.find((a) => a.id === grniAccountId);
  const receiptLabel = (r: UnmatchedReceipt) => tr('inv.receiptOption', {
    number: r.movement_number, date: r.movement_date, item: r.item_name, quantity: formatAmount(r.quantity, 4), cost: formatAmount(r.unit_cost),
  }) + (r.order_number ? ` · ${tr('inv.receiptOrder', { order: r.order_number })}` : '');
  const supplierReceipts = form ? receiptsForSupplier(receipts, form.partyId) : receipts;
  const detailReceipts = !!selected?.lines.some((l) => l.goodsReceiptNumber);
  const detailOrders = !!selected?.lines.some((l) => l.salesOrderNumber);
  const detailProjects = !!selected?.lines.some((l) => l.projectId);
  const tagging = projects.some((p) => p.isActive) || !!form?.lines.some((l) => l.projectId);
  const naming = items.some((i) => i.is_active) || !!form?.lines.some((l) => l.itemId);
  const coding = !!form && (lineTaxCodes(taxCodes, form.invoiceDate, undefined).length > 0 || form.lines.some((l) => l.taxCodeId));
  const detailTaxCodes = !!selected?.lines.some((l) => l.taxCode);
  const pricesNote = !naming ? null : kind === 'ap'
    ? (last && last.prices.length > 0 ? tr('ord.lastPrices', { currency: last.currency }) : null)
    : priceNote(lookup, locale);
  const detailItems = !!selected?.lines.some((l) => l.itemCode);
  const detailStock = !!selected?.lines.some((l) => l.warehouseCode);
  const detailDiscounts = !!selected?.lines.some((l) => Number(l.discountAmount ?? 0) !== 0);
  const linked = (line: InvoiceLineForm) => !!line.goodsReceiptId || !!line.salesOrderLineId;
  function chooseItem(index: number, itemId: string) {
    const item = items.find((i) => i.id === itemId);
    changeForm((f) => ({ ...f, lines: f.lines.map((l, i) => (i === index
      ? filler.afterItem(l, lineWithWarehouse(lineWithItem(l, itemId, items, kind, listPrices), startingWarehouse(item, warehouses), item, kind), f.invoiceDate) : l)) }));
  }
  function chooseWarehouse(index: number, warehouseId: string) {
    changeForm((f) => ({ ...f, lines: f.lines.map((l, i) => (i === index
      ? filler.afterItem(l, lineWithWarehouse(l, warehouseId, items.find((x) => x.id === l.itemId), kind), f.invoiceDate) : l)) }));
  }
  /** Whether the line can say where its goods move: it names a stock item. */
  const asksWarehouse = (line: InvoiceLineForm) => !linked(line) && (movesStock(line) || (warehouses.some((w) => w.is_active) && items.find((i) => i.id === line.itemId)?.item_type === 'STOCK'));
  const stockAccount = (line: InvoiceLineForm) => (kind === 'ap' && movesStock(line) ? accounts.find((a) => a.id === line.accountId) : undefined);

  return (
    <div className="shell">
      <Sidebar active={kind === 'ar' ? 'ar-invoices' : 'ap-invoices'} />
      <main className="main">
        <PageHeader screen={kind === 'ar' ? 'ar-invoices' : 'ap-invoices'} title={t.invoices} actionsClassName="no-print"
          actions={<>
            <button className="button secondary" type="button" disabled={!invoices || invoices.length === 0} onClick={() => globalThis.print()}>
              <Printer size={16} aria-hidden="true" /> {tr('report.print')}
            </button>
            <Link className="button secondary" href={kind === 'ar' ? '/ar' : '/ap'}>{tr(`party.${kind}.list`)}</Link>
            <Link className="button secondary" href={kind === 'ar' ? '/ar/receipts' : '/ap/payments'}>{tr(`inv.${kind}.settlements`)}</Link>
            <Link className="button secondary" href={`/${kind}/recurring`}>{tr(`ri.${kind}.listTitle`)}</Link>
            {allowed.create && (
              <button className="button" type="button" disabled={!entityId || !baseCurrency} onClick={startNew}>
                <Plus size={16} aria-hidden="true" /> {tr('inv.new')}
              </button>
            )}
          </>} />

        <SessionNotice />
        <LoadProblem loads={loads} />
        <FormProblem problem={error} form="post" className="error" />
        <ScreenMessage ok text={notice} />

        {form && totals && (
          <FormDialog title={editingId ? tr('inv.editTitle', { number: form.invoiceNumber }) : tr(`inv.${kind}.newTitle`)} onClose={closeForm}>
            {billing && !editingId && (
              <p className="muted">
                {tr('inv.fromOrder', { order: billing.number })}{billing.inexact ? ` ${tr('inv.fromOrderRounded')}` : ''}
                {coding && form.lines.some((l) => l.taxAmount.trim() && !l.taxCodeId) ? ` ${tr('inv.fromOrderNoCode')}` : ''}
              </p>
            )}
            <form className="form" onSubmit={(e) => void save(e)}>
              <div className="field">
                <label htmlFor="inv-party">{tr(`inv.${kind}.party`)}</label>
                <select id="inv-party" required value={form.partyId} onChange={(e) => chooseParty(e.target.value)}>
                  <option value="">{tr(`inv.${kind}.chooseParty`)}</option>
                  {parties.filter((p) => p.is_active).map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
                </select>
                <PartyHoldNote party={parties.find((p) => p.id === form.partyId)} kind={kind} />
                {parties.length === 0 && <span className="muted">{tr(`inv.${kind}.noParties`)} <Link href={kind === 'ar' ? '/ar' : '/ap'}>{tr('inv.addOne')}</Link>.</span>}
              </div>
              <div className="field">
                <label htmlFor="inv-number">{tr('inv.number')}</label>
                <input id="inv-number" required={!numbered} maxLength={100} value={form.invoiceNumber} onChange={(e) => edit({ invoiceNumber: e.target.value })}
                  placeholder={numbered && series ? series.next : undefined} aria-describedby={numbered ? 'inv-number-hint' : undefined} />
                {numbered && series && <span className="muted" id="inv-number-hint">{tr('dseries.leaveEmpty', { next: series.next })}</span>}
              </div>
              {kind === 'ap' && (
                <div className="field">
                  <label htmlFor="inv-ref">{tr('inv.supplierRef')}</label>
                  <input id="inv-ref" maxLength={255} value={form.supplierReference} onChange={(e) => edit({ supplierReference: e.target.value })} />
                </div>
              )}
              <div className="field">
                <label htmlFor="inv-date">{tr('inv.date')}</label>
                <input id="inv-date" type="date" required value={form.invoiceDate} onChange={(e) => {
                  // The customer's (supplier's) payment terms move the due date with the invoice date.
                  const due = termsDueDate(e.target.value, parties.find((p) => p.id === form.partyId));
                  edit({ invoiceDate: e.target.value, ...(due ? { dueDate: due } : {}) });
                }} />
              </div>
              <div className="field">
                <label htmlFor="inv-due">{tr('inv.due')}</label>
                <input id="inv-due" type="date" required value={form.dueDate} onChange={(e) => edit({ dueDate: e.target.value })} />
                {paymentTerms(parties.find((p) => p.id === form.partyId)) !== null && (
                  <span className="muted">{tr('inv.termsHint', { days: paymentTerms(parties.find((p) => p.id === form.partyId))! })}</span>
                )}
              </div>
              <div className="field">
                <label htmlFor="inv-currency">{tr('inv.currency')}</label>
                <select id="inv-currency" value={form.currency} onChange={(e) => edit({ currency: e.target.value, rate: noRate() })}>
                  {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} {c.nameEn}</option>)}
                </select>
              </div>
              <RateField id="inv-rate" token={token} currency={form.currency} baseCurrency={baseCurrency} date={form.invoiceDate}
                value={form.rate} onChange={(rate) => edit({ rate })} />

              <div className="table-wrap full-line">
                <table>
                  <thead>
                    <tr>
                      {matching && <th>{tr('inv.receipt')}</th>}
                      {naming && <th>{tr('inv.item')}</th>}
                      <th>{tr('inv.description')}</th><th className="number">{tr('inv.quantity')}</th><th className="number">{tr('inv.price')}</th>{kind === 'ar' && <th className="number">{tr('inv.discount')}</th>}{coding && <th>{tr('inv.taxCode')}</th>}<th className="number">{tr('inv.tax')}</th>
                      <th>{tr(`inv.${kind}.lineAccount`)}</th>{tagging && <th>{tr('jr.dim.projects')}</th>}<th className="number">{tr('inv.lineTotal')}</th><th aria-label={tr('inv.actions')} />
                    </tr>
                  </thead>
                  <tbody>
                    {form.lines.map((line, index) => {
                      const amounts = totals.lines[index];
                      return (
                        <tr key={index}>
                          {matching && (
                            <td>
                              <select id={`inv-line-${index + 1}-receipt`} aria-label={tr('inv.lineField', { n: index + 1, field: tr('inv.receipt') })} value={line.goodsReceiptId} onChange={(e) => chooseReceipt(index, e.target.value)}>
                                <option value="">{tr('inv.noReceipt')}</option>
                                {receipts.filter((r) => r.id === line.goodsReceiptId || supplierReceipts.includes(r)).map((r) => <option key={r.id} value={r.id}>{receiptLabel(r)}</option>)}
                              </select>
                            </td>
                          )}
                          {naming && (
                            <td>
                              {linked(line)
                                ? <span className="muted">{tr('inv.itemLinked')}</span>
                                : (
                                  <>
                                  <select style={{ width: '15rem' }} aria-label={tr('inv.lineField', { n: index + 1, field: tr('inv.item') })} value={line.itemId ?? ''} onChange={(e) => chooseItem(index, e.target.value)}>
                                    <option value="">—</option>
                                    {itemGroups(items.filter((i) => i.is_active || i.id === line.itemId)).map((g) => (
                                      <optgroup key={g.group} label={tr(`inv.itemGroup.${g.group}`)}>
                                        {g.items.map((i) => <option key={i.id} value={i.id}>{i.code} {i.name}</option>)}
                                      </optgroup>
                                    ))}
                                  </select>
                                  {asksWarehouse(line) && (
                                    <select className="line-warehouse" style={{ width: '15rem', marginBlockStart: '0.375rem' }} id={`inv-line-${index + 1}-warehouse`} value={line.warehouseId ?? STOCK_SEPARATE}
                                      aria-label={tr('inv.lineField', { n: index + 1, field: tr(`inv.${kind}.warehouse`) })} onChange={(e) => chooseWarehouse(index, e.target.value)}>
                                      {line.warehouseId === STOCK_UNSAID && <option value={STOCK_UNSAID}>{tr(`inv.${kind}.chooseWarehouse`)}</option>}
                                      {warehouses.filter((w) => w.is_active || w.id === line.warehouseId).map((w) => (
                                        <option key={w.id} value={w.id}>{tr(`inv.${kind}.warehouseOption`, { warehouse: w.code, quantity: formatAmount(inStock(line.itemId, w.id), 0) })}</option>
                                      ))}
                                      <option value={STOCK_SEPARATE}>{tr(`inv.${kind}.separately`)}</option>
                                    </select>
                                  )}
                                  </>
                                )}
                            </td>
                          )}
                          <td><input aria-label={tr('inv.lineField', { n: index + 1, field: tr('inv.description') })} value={line.description} onChange={(e) => editLine(index, { description: e.target.value })} /></td>
                          <td><input id={`inv-line-${index + 1}-quantity`} aria-label={tr('inv.lineField', { n: index + 1, field: tr('inv.quantity') })} className="number" inputMode="decimal" value={line.quantity} readOnly={!!line.goodsReceiptId} onChange={(e) => editLine(index, { quantity: e.target.value })} /></td>
                          <td><input id={`inv-line-${index + 1}-price`} aria-label={tr('inv.lineField', { n: index + 1, field: tr('inv.price') })} className="number" inputMode="decimal" value={line.unitPrice} onChange={(e) => editLine(index, { unitPrice: e.target.value })} /></td>
                          {kind === 'ar' && <td><input id={`inv-line-${index + 1}-discount`} aria-label={tr('inv.lineField', { n: index + 1, field: tr('inv.discount') })} className="number" inputMode="decimal" value={line.discount ?? ''} onChange={(e) => editLine(index, { discount: e.target.value })} /></td>}
                          {coding && (
                            <td>
                              <select aria-label={tr('inv.lineField', { n: index + 1, field: tr('inv.taxCode') })} value={line.taxCodeId ?? ''} onChange={(e) => editLine(index, { taxCodeId: e.target.value })}>
                                <option value="">—</option>
                                {lineTaxCodes(taxCodes, form.invoiceDate, line.taxCodeId).map((c) => <option key={c.id} value={c.id}>{c.code} ({c.rate}%)</option>)}
                              </select>
                            </td>
                          )}
                          <td><input id={`inv-line-${index + 1}-tax`} aria-label={tr('inv.lineField', { n: index + 1, field: tr('inv.tax') })} className="number" inputMode="decimal" value={line.taxAmount} onChange={(e) => editLine(index, { taxAmount: e.target.value })} /></td>
                          <td>
                            <select id={`inv-line-${index + 1}-account`} aria-label={tr('inv.lineField', { n: index + 1, field: tr('inv.account') })} value={line.accountId} disabled={!!line.goodsReceiptId || !!stockAccount(line)} onChange={(e) => editLine(index, { accountId: e.target.value })}>
                              <option value="">{tr('inv.choose')}</option>
                              {line.goodsReceiptId && grniAccount && <option value={grniAccount.id}>{accountLabel(grniAccount)}</option>}
                              {stockAccount(line) && !postableAccounts(lineAccounts, form.invoiceDate, line.accountId).some((a) => a.id === line.accountId) && <option value={line.accountId}>{accountLabel(stockAccount(line)!)}</option>}
                              {postableAccounts(lineAccounts, form.invoiceDate, line.accountId).map((a) => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                            </select>
                          </td>
                          {tagging && (
                            <td>
                              <select aria-label={tr('inv.lineField', { n: index + 1, field: tr('jr.dim.projects') })} value={line.projectId ?? ''} onChange={(e) => editLine(index, { projectId: e.target.value })}>
                                <option value="">—</option>
                                {activeChoices(projects, line.projectId ?? '').map((p) => <option key={p.id} value={p.id}>{itemLabel(p, locale)}{p.isActive ? '' : ` (${tr('jr.dim.retired')})`}</option>)}
                              </select>
                            </td>
                          )}
                          <td className="number">{amounts ? formatAmount(amountString(amounts.net + amounts.tax)) : '-'}</td>
                          <td className="row-actions">
                            {form.lines.length > 1 && (
                              <button className="button secondary" type="button" onClick={() => edit({ lines: form.lines.filter((_, i) => i !== index) })}>{tr('inv.remove')}</button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {matching && <p className="muted full-line">{tr('inv.receiptHint')}</p>}
              {form.lines.some((l) => !linked(l) && l.warehouseId) && <p className="muted full-line">{tr(`inv.${kind}.stockHint`)}</p>}
              {coding && <p className="muted full-line">{tr('inv.taxCodeHint')}</p>}
              {pricesNote && <p className="muted full-line">{pricesNote}</p>}
              <div className="actions full-line">
                <button className="button secondary" type="button" onClick={() => edit({ lines: [...form.lines, filler.newLine(form.invoiceDate)] })}>{tr('inv.addLine')}</button>
              </div>
              {totals.tax > BigInt(0) && (
                <div className="field">
                  <label htmlFor="inv-tax">{tr('inv.taxAccount')}</label>
                  <select id="inv-tax" required value={form.taxAccountId} onChange={(e) => edit({ taxAccountId: e.target.value })}>
                    <option value="">{tr('inv.chooseTax')}</option>
                    {postableAccounts(taxAccounts, form.invoiceDate, form.taxAccountId).map((a) => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                  </select>
                  {filler.taxAccounts(form).length > 1 && <span className="warning-text">{tr('inv.taxAccountsDiffer')}</span>}
                </div>
              )}
              <dl className="facts full-line">
                <dt>{tr('inv.subtotal')}</dt><dd>{formatAmount(amountString(totals.subtotal))} {form.currency}</dd>
                <dt>{tr('inv.tax')}</dt><dd>{formatAmount(amountString(totals.tax))} {form.currency}</dd>
                <dt>{tr('inv.total')}</dt><dd><strong>{formatAmount(amountString(totals.total))} {form.currency}</strong></dd>
                {form.currency !== baseCurrency && (
                  <>
                    <dt>{tr('inv.inBase', { currency: baseCurrency })}</dt>
                    <dd>{functional !== null ? `${formatAmount(amountString(functional))} ${baseCurrency}` : tr('inv.approverRate')}</dd>
                  </>
                )}
              </dl>
              <FormProblem problem={submitted && problem} form="inv" />
              <div className="actions">
                <button className="button" type="submit" disabled={busy}>{editingId ? tr('inv.saveChanges') : tr('inv.saveDraft')}</button>
                <button className="button secondary" type="button" onClick={closeForm}>{tr('inv.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {selected && (
          <RecordDialog recordId={selected.id} onClose={() => setSelected(null)}>
            <section className="panel no-print">
              <div className="topbar">
                <h2>{tr('inv.title', { number: selected.invoiceNumber })}</h2>
                <div className="actions">
                  <Link className="button secondary" href={kind === 'ar' ? invoicePrintHref(selected.id) : purchaseVoucherHref(selected.id)}><Printer size={16} aria-hidden="true" /> {tr('print.open')}</Link>
                </div>
              </div>
              <dl className="facts">
                <dt>{tr(`inv.${kind}.party`)}</dt><dd>{selected.partyName}</dd>
                {selected.supplierReference && (<><dt>{tr('inv.supplierRef')}</dt><dd>{selected.supplierReference}</dd></>)}
                {selected.recurringInvoice && (
                  <>
                    <dt>{tr('ri.madeFrom')}</dt>
                    <dd>
                      <Link href={`/ar/recurring?id=${encodeURIComponent(selected.recurringInvoice.id)}`}>
                        {selected.recurringInvoice.code} · {selected.recurringInvoice.name}
                      </Link>{' '}({selected.recurringInvoice.date})
                    </dd>
                  </>
                )}
                <dt>{tr('inv.dates')}</dt><dd>{tr('inv.datesValue', { date: selected.originalDate ?? selected.invoiceDate, due: selected.dueDate })}</dd>
                {selected.originalDate && (<><dt>{tr('inv.opening')}</dt><dd>{tr('inv.openingValue', { date: selected.invoiceDate })}</dd></>)}
                <dt>{tr('inv.total')}</dt><dd>{tr('inv.totalValue', { amount: formatAmount(selected.total), currency: selected.currency, tax: formatAmount(selected.taxAmount) })}</dd>
                <dt>{tr('inv.stillOwed')}</dt><dd>{formatAmount(selected.open)} {selected.currency}</dd>
                {selected.email && (
                  <>
                    <dt>{tr('inv.emailed')}</dt>
                    <dd>{tr('print.mail.state', { email: selected.email.to, date: selected.email.at.slice(0, 10), name: selected.email.by.name, status: tr(emailStatusKey(selected.email.status)) })}</dd>
                  </>
                )}
                {selected.currency !== baseCurrency && (
                  <>
                    <dt>{tr('inv.rate')}</dt>
                    <dd>{selected.exchangeRate ?? tr('inv.rateNotGiven')}{selected.exchangeRateId ? tr('inv.recordedRate') : ''}</dd>
                  </>
                )}
                {selected.totalFunc && (<><dt>{tr('inv.inBase', { currency: baseCurrency })}</dt><dd>{formatAmount(selected.totalFunc)} {baseCurrency}</dd></>)}
                {selected.creditOverride && (
                  <>
                    <dt>{tr('credit.overridden')}</dt>
                    <dd className="warning-text">{tr('credit.overriddenValue', {
                      over: formatAmount(selected.creditOverride.over), limit: formatAmount(selected.creditOverride.limit), currency: selected.creditOverride.currency,
                    })}</dd>
                  </>
                )}
                {selected.possibleDuplicates && selected.possibleDuplicates.length > 0 && (
                  <>
                    <dt>{tr('inv.possibleDuplicates')}</dt>
                    <dd>
                      <span className="warning-text">{tr('inv.possibleDuplicatesText')}</span>
                      <ul className="step-facts duplicate-list">
                        {selected.possibleDuplicates.map((d) => (
                          <li key={d.id}>
                            <button className="link-button" type="button" onClick={() => void open(d.id)}>{d.number}</button>
                            {' '}{tr('inv.possibleDuplicateValue', { reference: d.supplierReference ?? '—', date: d.date, amount: formatAmount(d.total), currency: selected.currency, status: invoiceStatusLabel(d.status, locale) })}
                          </li>
                        ))}
                      </ul>
                    </dd>
                  </>
                )}
                <dt>{tr('inv.status')}</dt>
                <dd>
                  {invoiceStatusLabel(selected.status, locale)}
                  {selected.journalId && <> · <Link href={`/journals?id=${encodeURIComponent(selected.journalId)}`}>{tr('inv.journal')}</Link></>}
                </dd>
              </dl>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>#</th>{detailItems && <th>{tr('inv.item')}</th>}{detailStock && <th>{tr(`inv.${kind}.warehouse`)}</th>}<th>{tr('inv.description')}</th><th className="number">{tr('inv.quantity')}</th><th className="number">{tr('inv.price')}</th>{detailDiscounts && <th className="number">{tr('inv.discount')}</th>}{detailTaxCodes && <th>{tr('inv.taxCode')}</th>}<th className="number">{tr('inv.tax')}</th><th>{tr('inv.account')}</th>{detailProjects && <th>{tr('jr.dim.projects')}</th>}{detailReceipts && <th>{tr('inv.receipt')}</th>}{detailOrders && <th>{tr('inv.order')}</th>}<th className="number">{tr('inv.total')}</th></tr></thead>
                  <tbody>
                    {selected.lines.map((l) => (
                      <tr key={l.lineNumber}>
                        <td>{l.lineNumber}</td>{detailItems && <td className="nowrap">{l.itemCode ?? ''}</td>}{detailStock && (
                          <td className="nowrap">{l.warehouseCode ?? ''}{l.stockMovement && mayReadItems && <> · <Link href={movementPrintHref(l.stockMovement.id)}>{l.stockMovement.number}</Link></>}</td>
                        )}<td>{l.description ?? ''}</td><td className="number">{formatAmount(l.quantity, 4)}</td>
                        <td className="number">{formatAmount(l.unitPrice)}</td>{detailDiscounts && <td className="number">{Number(l.discountAmount ?? 0) === 0 ? '' : formatAmount(l.discountAmount!)}</td>}{detailTaxCodes && <td className="nowrap">{l.taxCode ?? ''}</td>}<td className="number">{formatAmount(l.taxAmount)}</td>
                        <td>{accountName(l.accountId)}</td>{detailProjects && <td>{l.projectId ? projectName(l.projectId) : ''}</td>}{detailReceipts && <td>{l.goodsReceiptNumber ?? ''}</td>}{detailOrders && <td className="nowrap">{l.salesOrderNumber ?? ''}</td>}<td className="number">{formatAmount(l.lineTotal)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {selected.settlements.length > 0 && (
                <>
                  <h3>{tr(`inv.${kind}.settlements`)}</h3>
                  <ul>
                    {selected.settlements.map((s) => (
                      <li key={s.id}>
                        {tr(s.type === 'CREDIT_NOTE' ? 'inv.creditUsedLine' : `inv.${kind}.settlementLine`, { date: s.date, number: s.number, amount: formatAmount(s.amount), currency: selected.currency })}
                        {s.bouncedOn && <> <span className="state tone-danger">{tr(kind === 'ar' ? 'chq.bouncedOn' : 'chq.voidedOn', { date: s.bouncedOn })}</span></>}
                        {Number(s.realizedFx) !== 0 && tr(Number(s.realizedFx) > 0 ? 'inv.realizedGain' : 'inv.realizedLoss', { amount: formatAmount(s.realizedFx.replace('-', '')), currency: baseCurrency })}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {entityId && allowed.apply && selected.status === 'POSTED' && (
                <ApplyCreditsPanel kind={kind} token={token} entityId={entityId} invoice={selected} onApplied={async () => { await reload(); await open(selected.id); }} />
              )}
              {entityId && selected.status !== 'DRAFT' && (
                <CreditNotesPanel kind={kind} token={token} entityId={entityId} invoice={selected} accounts={lineAccounts} userId={userId}
                  canCreate={allowed.create} canPost={allowed.post} canRefund={allowed.apply} canWriteOff={kind === 'ar' && can(access, 'manageCreditLoss')} baseCurrency={baseCurrency} projects={projects} onChanged={async () => { await reload(); await open(selected.id); }} />
              )}
              {selected.status === 'DRAFT' && credit?.limit && (
                <p className={credit.available !== null && credit.available.startsWith('-') ? 'warning-text' : 'muted'}>
                  {tr(credit.owed.startsWith('-') ? 'credit.positionInFavour' : 'credit.position', { owed: formatAmount(credit.owed.replace(/^-/, '')), limit: formatAmount(credit.limit), available: formatAmount(credit.available ?? '0'), currency: credit.currency })}
                </p>
              )}
              {selected.status === 'DRAFT' && <p className="muted">{tr('inv.draftNotBooked')}</p>}
              {detailStock && selected.status === 'DRAFT' && <p className="muted">{tr(`inv.${kind}.stockOnPost`)}</p>}
              {allowed.post && selected.status === 'DRAFT' && (
                canPostInvoice(selected, userId) ? (
                  <div className="form">
                    {kind === 'ap' && can(access, 'readAttachments') && invoices?.find((i) => i.id === selected.id)?.fileCount === 0 && (
                      <p className="warning-text" role="note">{tr('inv.noSupplierDoc')}</p>
                    )}
                    {selected.currency !== baseCurrency && selected.exchangeRate === null && (
                      <RateField id="post-rate" token={token} currency={selected.currency} baseCurrency={baseCurrency} date={selected.invoiceDate}
                        value={postRate} onChange={setPostRate} required />
                    )}
                    <div className="actions">
                      <button className="button" type="button" disabled={busy} onClick={() => void post(selected)}>{tr('inv.post')}</button>
                      {overLimit && allowed.overrideCredit && (
                        <button className="button danger" type="button" disabled={busy} onClick={() => void post(selected, true)}>{tr('credit.postOver')}</button>
                      )}
                    </div>
                    {overLimit && !allowed.overrideCredit && <p className="muted">{tr('credit.askOverride')}</p>}
                  </div>
                ) : (
                  <p className="muted">{tr('inv.ownWork')}</p>
                )
              )}
              {allowed.create && isEditableInvoice(selected) && (
                <div className="actions">
                  <button className="button secondary" type="button" disabled={busy} onClick={() => startEdit(selected)}>{tr('inv.edit')}</button>
                  {confirmDelete ? (
                    <>
                      <span className="warning-text">{tr('inv.confirmDelete', { number: selected.invoiceNumber })}</span>
                      <button className="button danger" type="button" disabled={busy} onClick={() => void remove(selected)}>{tr('inv.deleteIt')}</button>
                      <button className="button secondary" type="button" onClick={() => setConfirmDelete(false)}>{tr('inv.keepIt')}</button>
                    </>
                  ) : (
                    <button className="button secondary" type="button" disabled={busy} onClick={() => setConfirmDelete(true)}>{tr('inv.delete')}</button>
                  )}
                </div>
              )}
              {entityId && (
                <AttachmentsPanel token={token} entityId={entityId} ownerType={kind === 'ar' ? 'ar_invoice' : 'ap_invoice'} ownerId={selected.id} onCount={countFiles} status={selected.status}
                  canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} />
              )}
              <RecordHistory token={token} subjectType={kind === 'ar' ? 'ar_invoice' : 'ap_invoice'} subjectId={selected.id} canRead={can(access, 'readAudit')} />
            </section>
          </RecordDialog>
        )}

        <section className="panel">
          <div className="toolbar">
            <h2>{tr('inv.list')}</h2>
            <div className="toolbar-end inline-form no-print">
              <label htmlFor="inv-status">{tr('inv.status')}</label>
              <select id="inv-status" value={filter.status ?? ''} onChange={(e) => { setInvoices(null); setFilter({ ...filter, status: e.target.value || undefined }); }}>
                <option value="">{tr('inv.any')}</option>
                {Object.keys(STATUS_TEXT).map((value) => <option key={value} value={value}>{invoiceStatusLabel(value, locale)}</option>)}
              </select>
              <label htmlFor="inv-filter-party">{tr(`inv.${kind}.party`)}</label>
              <select id="inv-filter-party" value={filter.partyId ?? ''} onChange={(e) => { setInvoices(null); setFilter({ ...filter, partyId: e.target.value || undefined }); }}>
                <option value="">{tr('inv.any')}</option>
                {parties.map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
              </select>
              {can(access, 'readAttachments') && (
                <>
                  <label htmlFor="inv-filter-files">{tr('inv.files')}</label>
                  <select id="inv-filter-files" value={filter.files ?? ''}
                    onChange={(e) => { setInvoices(null); setFilter({ ...filter, files: (e.target.value || undefined) as InvoiceFilter['files'] }); }}>
                    <option value="">{tr('inv.any')}</option>
                    <option value="with">{tr('inv.filesWith')}</option>
                    <option value="without">{tr('inv.filesWithout')}</option>
                  </select>
                </>
              )}
            </div>
          </div>
          {ranged && (
            <p className="muted no-print">
              {tr('inv.range', { from: filter.from ?? '…', to: filter.to ?? '…' })}{' '}
              <button className="link-button" type="button" onClick={() => { setInvoices(null); setFilter({ ...filter, booked: undefined, from: undefined, to: undefined }); }}>
                {tr('inv.rangeClear')}
              </button>
            </p>
          )}
          {invoices && invoices.length > 0 && (
            <p className="print-only muted">
              {[
                filter.status ? `${tr('inv.status')}: ${invoiceStatusLabel(filter.status, locale)}` : null,
                filter.partyId ? `${tr(`inv.${kind}.party`)}: ${parties.find((p) => p.id === filter.partyId)?.name ?? ''}` : null,
                filter.files ? `${tr('inv.files')}: ${tr(filter.files === 'with' ? 'inv.filesWith' : 'inv.filesWithout')}` : null,
                ranged ? tr('inv.range', { from: filter.from ?? '…', to: filter.to ?? '…' }) : null,
              ].filter(Boolean).join(' · ') || tr('inv.printAll')}
              {' · '}{tr(nextCursor ? 'inv.printSomeCount' : 'inv.printCount', { count: String(invoices.length) })}
            </p>
          )}
          {entityId && !invoices && !error && <p className="empty">{tr('inv.loading')}</p>}
          {invoices && invoices.length === 0 && (filter.status || filter.partyId || filter.files || ranged
            ? <p className="empty">{tr('inv.noMatch')}</p>
            : (
              <EmptyState icon={kind === 'ar' ? FileOutput : FileInput} title={tr('inv.none')}
                action={allowed.create ? <button className="button" type="button" disabled={!entityId || !baseCurrency} onClick={startNew}><Plus size={16} aria-hidden="true" /> {tr('inv.new')}</button> : undefined}>
                {tr(`inv.${kind}.emptyText`)}
              </EmptyState>
            ))}
          {invoices && invoices.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>{tr('inv.colDate')}</th><th>{tr('inv.colNumber')}</th><th>{tr(`inv.${kind}.party`)}</th><th className="number">{tr('inv.total')}</th><th className="number">{tr('inv.stillOwed')}</th><th>{tr('inv.colRate')}</th><th>{tr('inv.status')}</th><th className="no-print" aria-label={tr('inv.actions')} /></tr>
                </thead>
                <tbody>
                  {invoices.map((i) => (
                    <tr key={i.id}>
                      <td>{i.invoiceDate}</td>
                      <td>
                        <strong className="cell-title">{i.invoiceNumber}</strong>
                        {(i.fileCount ?? 0) > 0 && (
                          <span className="file-count" title={tr('inv.fileCount', { count: String(i.fileCount) })} aria-label={tr('inv.fileCount', { count: String(i.fileCount) })}>
                            {' '}<Paperclip size={13} aria-hidden="true" />{i.fileCount}
                          </span>
                        )}
                      </td>
                      <td>{i.partyName}</td>
                      <td className="number">{formatAmount(i.total)} {i.currency}</td>
                      <td className="number">{formatAmount(i.open)}</td>
                      <td>{i.currency === baseCurrency ? '' : i.exchangeRate ?? tr('inv.notGiven')}</td>
                      <td><span className={`state ${INVOICE_TONE[i.status] ?? 'tone-neutral'}`}>{invoiceStatusLabel(i.status, locale)}</span></td>
                      <td className="row-actions no-print"><button className="button secondary" type="button" onClick={() => void open(i.id)}>{tr('inv.open')}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {nextCursor && (
            <div className="actions no-print"><button className="button secondary" type="button" disabled={busy} onClick={() => void loadMore()}>{tr('inv.showMore')}</button></div>
          )}
        </section>
      </main>
    </div>
  );
}
