'use client';

import { Archive, ArchiveRestore, Boxes, Download, Hash, Package, Pencil, Plus, Printer, RefreshCw, Search, Upload, Warehouse } from 'lucide-react';
import { errorText, readApiError } from '../../lib/api-error';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { FormDialog } from '../../components/FormDialog';
import { RenameDialog } from '../../components/RenameDialog';
import { ScreenMessage } from '../../components/ScreenMessage';
import { CsvImportPanel } from '../../components/CsvImportPanel';
import { EmptyState } from '../../components/EmptyState';
import { LandedCostsPanel } from '../../components/LandedCostsPanel';
import { ReorderPanel } from '../../components/ReorderPanel';
import { StockCountsPanel } from '../../components/StockCountsPanel';
import { StockCardPanel, type StockCardRequest } from '../../components/StockCardPanel';
import { ItemPricesPanel } from '../../components/ItemPricesPanel';
import { CategorySelect, ItemCategoriesPanel } from '../../components/ItemCategoriesPanel';
import { categoryPath, inCategory, listCategories, type ItemCategory } from '../../lib/item-categories';
import { itemListHref } from '../../lib/item-list-print';
import Link from 'next/link';
import { priceSides } from '../../lib/item-prices';
import { WhenNear } from '../../components/WhenNear';
import { ItemAccountFields, ItemAccountsEditor, MovementsPanel, ProductionRoleField, SlowStockPanel, StockPanel, StockValuationPanel, WarehousesPanel } from '../../components/InventoryWork';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { LoadProblem } from '../../components/LoadProblem';
import { useLocale } from '../../components/LocaleProvider';
import { useSession } from '../../components/SessionProvider';
import { useSeries } from '../../components/useSeries';
import { Sidebar } from '../../components/Sidebar';
import { StatTile } from '../../components/StatTile';
import { can } from '../../lib/access';
import { NO_DEFAULT_ACCOUNTS } from '../../lib/default-accounts';
import { useDefaultAccounts } from '../../lib/use-default-accounts';
import { useTaxCodes } from '../../lib/use-tax-codes';
import { formatAmount, sumAmounts } from '../../lib/amounts';
import { accountLabel, accountName, listAccounts, postableAccounts, type Account } from '../../lib/fx-revaluation';
import {
  ADJUSTMENT_ACCOUNT_TYPES, GRNI_ACCOUNT_TYPES, PRICE_VARIANCE_ACCOUNT_TYPES, getInventoryAccounts, inventoryState, itemMatches, listLinesToDeliver, listLinesToReceive, listLinesToReturn, listIssueCustomers, listReturnableReceipts, updateItem, listMovements, listStock, listWarehouses,
  loadGrniReconciliation, loadInventoryReconciliation, saveInventoryAccounts,
  type GrniReconciliation, type InventoryAccounts, type InventoryAccountsInput, type InventoryReconciliation, type IssueCustomer, type Item, type ItemAccountsInput, type Movement,
  type OrderLineToDeliver, type OrderLineToReceive, type OrderLineToReturn, type ReturnableReceipt, type StockRow, type Warehouse as WarehouseRecord,
} from '../../lib/inventory';
import { exportItems, importItems, sampleItemCsv, type ImportedItem } from '../../lib/item-import';
import { saveText } from '../../lib/audit';
import { localToday } from '../../lib/periods';
import { describeSource } from '../../lib/journals';
import { today } from '../../lib/reconciliation';
import { listEntities } from '../../lib/session';
import { useLatest, useLoads } from '../../lib/use-loads';
import { RecordDialog } from '../../components/RecordDialog';

const STATE_TONE = { agrees: 'tone-success', explained: 'tone-info', unexplained: 'tone-danger' } as const;


const ITEM_TYPES = ['STOCK', 'NON_STOCK', 'SERVICE'] as const;
const VALUATIONS = ['WEIGHTED_AVERAGE', 'FIFO', 'STANDARD', 'LOT'] as const;

/** Items, what is on hand as of a date, and how that stock agrees with the ledger. */
export default function InventoryPage() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [asOf, setAsOf] = useState(today);
  const [reconciliation, setReconciliation] = useState<InventoryReconciliation | null>(null);
  const [grni, setGrni] = useState<GrniReconciliation | null>(null);
  /** The goods received not invoiced are far down the screen: asked for once the reader gets there. */
  const [grniNear, setGrniNear] = useState(false);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [query, setQuery] = useState('');
  const [categories, setCategories] = useState<ItemCategory[] | null>(null);
  /** The category the items list is narrowed to; '' is all. */
  const [categoryFilter, setCategoryFilter] = useState('');
  const [warehouses, setWarehouses] = useState<WarehouseRecord[] | null>(null);
  const [movements, setMovements] = useState<Movement[] | null>(null);
  const [stock, setStock] = useState<StockRow[] | null>(null);
  const [cardRequest, setCardRequest] = useState<StockCardRequest | null>(null);
  const openCard = (itemId: string, warehouseId: string) => setCardRequest({ itemId, warehouseId, at: Date.now() });
  const [orderLines, setOrderLines] = useState<OrderLineToReceive[]>([]);
  const [deliveryLines, setDeliveryLines] = useState<OrderLineToDeliver[]>([]);
  const [returnLines, setReturnLines] = useState<OrderLineToReturn[]>([]);
  const [returnableReceipts, setReturnableReceipts] = useState<ReturnableReceipt[]>([]);
  const [issueCustomers, setIssueCustomers] = useState<IssueCustomer[]>([]);
  const [baseCurrency, setBaseCurrency] = useState('');
  const [newItemAccounts, setNewItemAccounts] = useState<ItemAccountsInput>(NO_DEFAULT_ACCOUNTS);
  const [editingItem, setEditingItem] = useState<Item | null>(null);
  /** The item being renamed, and the name typed so far. */
  const [renamingItem, setRenamingItem] = useState<{ id: string; name: string } | null>(null);
  const { token, entityId, access } = useSession();
  const { t, locale } = useLocale();
  const mayCreate = can(access, 'createItem');
  // What an item without accounts of its own takes, shown beside each choice.
  const choosing = adding || editingItem !== null;
  const defaults = useDefaultAccounts(token, entityId, choosing);
  const taxCodes = useTaxCodes(token ?? '', entityId, choosing);
  // The item series: an item added without a code takes its next code.
  const [itemsAdded, setItemsAdded] = useState(0);
  const itemSeries = useSeries(token, entityId, 'ITEM', mayCreate, itemsAdded);
  const sides = priceSides(can(access, 'readSalesInvoices'), can(access, 'readPurchaseInvoices'));
  /** Without stock (the company sells or buys, and keeps none), this is the list of items and their prices. */
  const hasStock = access?.modulesOff ? !access.modulesOff.includes('inventory') : can(access, 'readWarehouses');
  /** What stock costs and is worth: without it, quantities only. */
  const seesCosts = can(access, 'seeCosts');
  const mayManageAccounts = can(access, 'manageInventoryAccounts');
  const mayRecord = can(access, 'recordMovement');
  const mayLand = can(access, 'postLandedCosts');
  const mayManageReorder = can(access, 'manageReorderLevels');
  const mayDraftOrders = can(access, 'createPurchaseOrder');
  const mayCount = can(access, 'manageStockCounts');
  const mayPostCounts = can(access, 'postStockCounts');
  const mayManageWarehouses = can(access, 'manageWarehouses');
  const mayReadOrders = can(access, 'readPurchaseOrders');
  const mayReadSalesOrders = can(access, 'readSalesOrders');
  const notify = (text: string, ok: boolean) => setMessage(text ? { text, ok } : null);
  const typeLabel = (type: string) => (ITEM_TYPES as readonly string[]).includes(type) ? t(`stk.type.${type as (typeof ITEM_TYPES)[number]}`) : type;
  const valuationLabel = (method: string) => (VALUATIONS as readonly string[]).includes(method) ? t(`stk.val.${method as (typeof VALUATIONS)[number]}`) : method;

  async function changeItem(item: Item, patch: { name?: string; isActive?: boolean }, done: 'stk.item.renamed' | 'stk.item.retired' | 'stk.item.restored') {
    setBusy(true);
    try {
      await updateItem(token, entityId, item.id, patch);
      setRenamingItem(null);
      setMessage({ text: t(done, { code: item.code }), ok: true });
      await loadInventory();
    } catch (e) {
      setMessage({ text: errorText(e, t, t('stk.item.changeFailed')), ok: false });
    } finally {
      setBusy(false);
    }
  }

  // A list that fails to load is an empty one, so this always comes to an end.
  const listsLoading = !items || !stock;

  const loads = useLoads();
  const { settle, watch } = loads;

  const loadInventory = useCallback(async () => {
    if (!entityId) return;
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    setItems(await settle('items', fetch(`/api/v1/entities/${entityId}/items`, { headers, cache: 'no-store' }).then(async (response): Promise<Item[]> => {
      if (!response.ok) throw await readApiError(response, 'Unable to load the items');
      return (await response.json()).items || [];
    }), []));
    setCategories(await settle('listCategories', listCategories(token, entityId), []));
  }, [entityId, token, settle]);

  const loadStock = useCallback(async () => {
    if (!entityId) return;
    if (!hasStock) { setStock([]); return; }
    const [w, m, st, lines, deliveries, returnable, receipts, customers] = await Promise.all([
      settle('listWarehouses', listWarehouses(token, entityId), []),
      settle('listMovements', listMovements(token, entityId), []),
      settle('listStock', listStock(token, entityId), []),
      mayReadOrders ? settle('listLinesToReceive', listLinesToReceive(token, entityId), []) : Promise.resolve([]),
      mayReadSalesOrders ? settle('listLinesToDeliver', listLinesToDeliver(token, entityId), []) : Promise.resolve([]),
      mayReadSalesOrders ? settle('listLinesToReturn', listLinesToReturn(token, entityId), []) : Promise.resolve([]),
      settle('listReturnableReceipts', listReturnableReceipts(token, entityId), []),
      mayRecord ? settle('listIssueCustomers', listIssueCustomers(token, entityId), []) : Promise.resolve([]),
    ]);
    setWarehouses(w);
    setMovements(m);
    setStock(st);
    setOrderLines(lines);
    setDeliveryLines(deliveries);
    setReturnLines(returnable);
    setReturnableReceipts(receipts);
    setIssueCustomers(customers);
  }, [entityId, token, hasStock, mayReadOrders, mayReadSalesOrders, mayRecord, settle]);

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    watch('listEntities', listEntities(token).then((list) => { if (current) setBaseCurrency(list.find((e) => e.id === entityId)?.baseCurrency ?? ''); }));
    return () => { current = false; };
  }, [token, entityId, watch]);

  const begin = useLatest();
  const loadReconciliation = useCallback(async (): Promise<InventoryReconciliation | null> => {
    if (!entityId || !asOf || !seesCosts) return null;
    const latest = begin();
    const data = await settle('loadInventoryReconciliation', loadInventoryReconciliation(token, entityId, asOf), null);
    if (latest()) setReconciliation(data);
    return data;
  }, [entityId, token, asOf, seesCosts, settle, begin]);

  const beginGrni = useLatest();
  const loadGrni = useCallback(async () => {
    if (!entityId || !asOf || !grniNear || !seesCosts) return;
    const latest = beginGrni();
    const goods = await settle('loadGrniReconciliation', loadGrniReconciliation(token, entityId, asOf), null);
    if (latest()) setGrni(goods);
  }, [entityId, token, asOf, grniNear, seesCosts, settle, beginGrni]);

  useEffect(() => { void loadInventory(); }, [loadInventory]);
  useEffect(() => { void loadReconciliation(); }, [loadReconciliation]);
  useEffect(() => { void loadGrni(); }, [loadGrni]);
  useEffect(() => { void loadStock(); }, [loadStock]);

  async function afterMovement() {
    await Promise.all([loadStock(), loadReconciliation(), loadGrni(), loadInventory()]);
  }
  useEffect(() => {
    if (!entityId || !token) return;
    let current = true;
    watch('listAccounts', listAccounts(token, entityId).then((loaded) => { if (current) setAccounts(loaded); }, (e: unknown) => { if (current) setAccounts([]); throw e; }));
    return () => { current = false; };
  }, [entityId, token, watch]);

  async function refresh() {
    setBusy(true);
    setMessage(null);
    const [data] = await Promise.all([loadReconciliation(), loadGrni(), ...(seesCosts ? [] : [loadStock()])]);
    if (!data && seesCosts) setMessage({ text: t('stk.loadFailed'), ok: false });
    setBusy(false);
  }

  async function createItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setBusy(true);
    try {
      const response = await fetch(`/api/v1/entities/${entityId}/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({
          code: form.get('code'),
          name: form.get('name'),
          barcode: form.get('barcode') || undefined,
          itemType: form.get('itemType'),
          valuationMethod: form.get('valuationMethod'),
          ...(form.get('itemType') === 'STOCK' && form.get('productionRole') ? { productionRole: form.get('productionRole') } : {}),
          baseUomCode: form.get('baseUomCode'),
          ...(form.get('categoryId') ? { categoryId: form.get('categoryId') } : {}),
          standardCost: String(form.get('standardCost') || '0').trim() || '0',
          ...Object.fromEntries(Object.entries(newItemAccounts).filter(([, id]) => id)),
        }),
      });
      if (!response.ok) throw await readApiError(response, 'Unable to add the item');
      const made = await response.json() as { code: string };
      formElement.reset();
      setNewItemAccounts(NO_DEFAULT_ACCOUNTS);
      setAdding(false);
      setItemsAdded((n) => n + 1);
      setMessage({ text: t('stk.created', { code: made.code }), ok: true });
    } catch (e) {
      setMessage({ text: errorText(e, t, t('stk.createFailed')), ok: false });
      return;
    } finally {
      setBusy(false);
    }
    await loadInventory();
  }

  async function downloadItems() {
    if (!entityId) return;
    try {
      saveText(`items-${localToday(new Date())}.csv`, (await exportItems(token, entityId)).csv);
    } catch (e) {
      setMessage({ text: errorText(e, t, t('exp.failed')), ok: false });
    }
  }

  const shown = (items ?? []).filter((i) => itemMatches(i, query)
    && (!categoryFilter || inCategory(categories ?? [], i.category_id, categoryFilter)));
  const newButton = mayCreate && !importing
    ? (
      <>
        <button className="button secondary" type="button" disabled={!entityId} onClick={() => { setImporting(true); setMessage(null); }}><Upload size={16} aria-hidden="true" /> {t('jimp.open')}</button>
        <button className="button" type="button" disabled={!entityId} onClick={() => { setAdding(true); setMessage(null); }}><Plus size={16} aria-hidden="true" /> {t('stk.new')}</button>
      </>
    )
    : undefined;
  const r = reconciliation;

  return (
    <div className="shell">
      <Sidebar active="inventory" />
      <main className="main">
        <PageHeader screen="inventory" title="Inventory"
          actions={<div className="inline-form">
            {hasStock && <label htmlFor="stock-as-of">{t('cash.asOf')}</label>}
            {hasStock && <input id="stock-as-of" type="date" required value={asOf} onChange={(e) => setAsOf(e.target.value)} />}
            {hasStock && <button className="button secondary" type="button" onClick={() => void refresh()} disabled={!entityId || busy}>
              <RefreshCw size={16} aria-hidden="true" className={busy ? 'spin' : undefined} /> {t('cash.refresh')}
            </button>}
            {items && items.length > 0 && (
              <button className="button secondary" type="button" onClick={() => void downloadItems()}><Download size={16} aria-hidden="true" /> {t('exp.button')}</button>
            )}
            {newButton}
          </div>} />
        <SessionNotice />
        <LoadProblem loads={loads} />
        <ScreenMessage ok={message?.ok} text={message?.text} />
        <section className="kpi-row kpi-3" aria-label={t('stk.figures')}>
          <StatTile label={t('stk.items')} icon={<Package size={16} />} value={items ? String(items.length) : '—'}
            foot={<span className="muted">{items ? t('stk.activeCount', { n: items.filter((i) => i.is_active).length }) : ''}</span>} />
          {hasStock && <StatTile label={t('stk.onHand')} icon={<Hash size={16} />} value={r ? formatAmount(r.onHandQuantity, 0) : !seesCosts && stock ? formatAmount(sumAmounts(stock.map((s) => s.quantity)), 0) : '—'} foot={<span className="muted">{t('stk.onHandFoot')}</span>} />}
          {seesCosts && <StatTile label={t('stk.value')} icon={<Warehouse size={16} />} value={r ? formatAmount(r.stockValue) : '—'} foot={<span className="muted">{t('stk.valueFoot')}</span>} />}
        </section>

        {mayCreate && importing && entityId && (
          <CsvImportPanel<ImportedItem> id="iimp" t={t} title={t('iimp.title')} sub={t('iimp.sub')} columns={t('iimp.columns')}
            run={(file, dryRun) => importItems(token, entityId, file, dryRun)}
            sample={() => sampleItemCsv(token, entityId)} sampleName="items-sample.csv"
            head={<tr><th>{t('stk.code')}</th><th>{t('stk.name')}</th><th>{t('iimp.type')}</th><th>{t('iimp.unit')}</th><th>{t('stk.role')}</th></tr>}
            rowKey={(i) => i.code}
            row={(i) => (
              <>
                <td><span className="account-code">{i.code}</span></td>
                <td>{locale === 'ar' && i.nameAr ? i.nameAr : i.name}</td>
                <td>{t(`stk.type.${i.itemType as 'STOCK' | 'NON_STOCK' | 'SERVICE'}`)}</td>
                <td>{i.unit}{i.newUnit && <span className="tag">{t('iimp.newUnit')}</span>}</td>
                <td>{i.productionRole ? t(`stk.role.${i.productionRole as 'RAW_MATERIAL' | 'FINISHED_GOOD'}`) : '—'}</td>
              </>
            )}
            summary={(n) => t(n === 1 ? 'iimp.readyOne' : 'iimp.readyMany', { n })}
            saveLabel={(n) => t(n === 1 ? 'iimp.saveOne' : 'iimp.saveMany', { n })}
            onCancel={() => setImporting(false)}
            onDone={(outcome) => {
              setImporting(false);
              setMessage({ ok: true, text: outcome.existed ? t('pimp.addedBefore') : t(outcome.rows.length === 1 ? 'iimp.addedOne' : 'iimp.addedMany', { n: outcome.rows.length }) });
              void loadInventory();
            }} />
        )}

        {mayCreate && adding && (
          <FormDialog title={t('stk.new')} onClose={() => setAdding(false)}>
            <form className="form" onSubmit={createItem}>
              <div className="field"><label htmlFor="code">{t('stk.code')}</label><input id="code" name="code" required={!itemSeries} autoFocus
                placeholder={itemSeries?.next} aria-describedby={itemSeries ? 'code-hint' : undefined} />
                {itemSeries && <span className="muted" id="code-hint">{t('dseries.leaveEmpty', { next: itemSeries.next })}</span>}</div>
              <div className="field"><label htmlFor="name">{t('stk.name')}</label><input id="name" name="name" required /></div>
              <div className="field"><label htmlFor="barcode">{t('stk.barcode')}</label><input id="barcode" name="barcode" /></div>
              <div className="field"><label htmlFor="baseUomCode">{t('stk.baseUnit')}</label><input id="baseUomCode" name="baseUomCode" defaultValue="EA" required /></div>
              <div className="field"><label htmlFor="itemType">{t('stk.itemType')}</label><select id="itemType" name="itemType">{ITEM_TYPES.map((v) => <option key={v} value={v}>{typeLabel(v)}</option>)}</select></div>
              <div className="field"><label htmlFor="valuationMethod">{t('stk.valuation')}</label><select id="valuationMethod" name="valuationMethod">{VALUATIONS.map((v) => <option key={v} value={v}>{valuationLabel(v)}</option>)}</select></div>
              <ProductionRoleField id="productionRole" name="productionRole" />
              <CategorySelect id="categoryId" name="categoryId" categories={categories ?? []} />
              {seesCosts && <div className="field"><label htmlFor="standardCost">{t('stk.standardCost')}</label><input id="standardCost" name="standardCost" type="number" min="0" step="0.0001" defaultValue="0" /></div>}
              <ItemAccountFields accounts={accounts} value={newItemAccounts} onChange={setNewItemAccounts} idPrefix="new-item" defaults={defaults} taxCodes={taxCodes} />
              <div className="actions">
                <button className="button" type="submit" disabled={!entityId || busy}>{t('stk.create')}</button>
                <button className="button secondary" type="button" onClick={() => setAdding(false)}>{t('stk.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {editingItem && entityId && (
          <ItemAccountsEditor key={editingItem.id} defaults={defaults} taxCodes={taxCodes} token={token} entityId={entityId} item={editingItem} accounts={accounts} categories={categories ?? []} notify={notify}
            onDone={async (saved) => { setEditingItem(null); if (saved) await loadInventory(); }} />
        )}

        <section className="panel">
          <div className="toolbar">
            <h2>{t('stk.items')} {items && <span className="tab-count">{shown.length}</span>}</h2>
            {items && items.length > 0 && (
              <div className="search-input">
                <Search size={16} aria-hidden="true" />
                <input type="search" placeholder={t('stk.search')} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('stk.searchLabel')} />
              </div>
            )}
            {items && items.length > 0 && (
              <Link className="button secondary" href={itemListHref(false)}><Printer size={16} aria-hidden="true" /> {t('itlprint.link')}</Link>
            )}
            {items && items.length > 0 && (categories ?? []).length > 0 && (
              <select aria-label={t('icat.filter')} value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
                <option value="">{t('icat.all')}</option>
                {(categories ?? []).map((c) => <option key={c.id} value={c.id}>{categoryPath(categories ?? [], c.id, locale)}</option>)}
              </select>
            )}
          </div>
          {!items && entityId && <p className="empty">{t('stk.loading')}</p>}
          {items && items.length === 0 && (
            <EmptyState icon={Boxes} title={t('stk.emptyTitle')} action={newButton}>{t('stk.emptyBody')}</EmptyState>
          )}
          {items && items.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('stk.colCode')}</th><th>{t('stk.name')}</th><th>{t('icat.category')}</th><th>{t('stk.colType')}</th><th>{t('stk.colUnit')}</th><th>{t('stk.colValuation')}</th>{seesCosts && <th className="number">{t('stk.standardCost')}</th>}<th>{t('dacc.inventoryAccountId')}</th><th>{t('stk.colStatus')}</th>{mayCreate && <th aria-label={t('stk.ia.edit')} />}</tr></thead>
                <tbody>
                  {shown.length === 0 && <tr><td colSpan={(mayCreate ? 10 : 9) - (seesCosts ? 0 : 1)} className="empty">{t('stk.noMatch')}</td></tr>}
                  {shown.map((item) => (
                    <tr key={item.id}>
                      <td><span className="account-code">{item.code}</span></td>
                      <td>
                        <strong className="cell-title">{item.name}</strong>{item.name_ar && <div className="muted" dir="rtl">{item.name_ar}</div>}
                        {renamingItem?.id === item.id && (
                          <RenameDialog code={item.code} label={t('stk.name')} name={renamingItem.name} busy={busy} onChange={(name) => setRenamingItem({ id: item.id, name })}
                            onSave={(name) => void changeItem(item, { name }, 'stk.item.renamed')} onClose={() => setRenamingItem(null)} />
                        )}
                      </td>
                      <td>{item.category_id ? categoryPath(categories ?? [], item.category_id, locale) : <span className="muted">—</span>}</td>
                      <td>{typeLabel(item.item_type)}{item.production_role && <span className="muted"> · {t(`stk.role.${item.production_role}`)}</span>}</td>
                      <td>{item.base_uom}</td>
                      <td>{valuationLabel(item.valuation_method)}</td>
                      {seesCosts && <td className="number">{formatAmount(item.standard_cost)}</td>}
                      <td>{item.inventory_account_id
                        ? accounts ? accountLabel(accounts, item.inventory_account_id, locale) : '…'
                        : <span className="state tone-warning">{t('stk.ia.notSet')}</span>}</td>
                      <td><span className={`state ${item.is_active ? 'tone-success' : 'tone-neutral'}`}>{item.is_active ? t('stk.active') : t('stk.inactive')}</span></td>
                      {mayCreate && (
                        <td className="row-actions item-actions">
                            <>
                              <button className="button secondary" type="button" onClick={() => { setEditingItem(item); setMessage(null); }}>{t('stk.ia.edit')}</button>
                              <span className="nowrap"><button className="icon-button" type="button" disabled={busy} title={t('stk.wh.rename')} aria-label={`${t('stk.wh.rename')} ${item.code}`}
                                onClick={() => setRenamingItem({ id: item.id, name: item.name })}><Pencil size={16} aria-hidden="true" /></button>
                              <button className="icon-button" type="button" disabled={busy}
                                title={t(item.is_active ? 'stk.wh.retire' : 'stk.wh.restore')} aria-label={`${t(item.is_active ? 'stk.wh.retire' : 'stk.wh.restore')} ${item.code}`}
                                onClick={() => void changeItem(item, { isActive: !item.is_active }, item.is_active ? 'stk.item.retired' : 'stk.item.restored')}>
                                {item.is_active ? <Archive size={16} aria-hidden="true" /> : <ArchiveRestore size={16} aria-hidden="true" />}
                              </button></span>
                            </>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {entityId && hasStock && (
          <MovementsPanel token={token} entityId={entityId} items={items} warehouses={warehouses} movements={movements}
            orderLines={orderLines} deliveryLines={deliveryLines} returnLines={returnLines} returnableReceipts={returnableReceipts} issueCustomers={issueCustomers} baseCurrency={baseCurrency} canRecord={mayRecord} onRecorded={afterMovement} notify={notify} />
        )}
        {entityId && seesCosts && <WhenNear title={t('lc.title')}><LandedCostsPanel token={token} entityId={entityId} canPost={mayLand} onPosted={afterMovement} /></WhenNear>}
        {entityId && hasStock && <WhenNear title={t('stc.title')}><StockCountsPanel token={token} entityId={entityId} items={items ?? []} warehouses={warehouses ?? []} canManage={mayCount} canPost={mayPostCounts} onPosted={afterMovement} /></WhenNear>}
        {hasStock && <StockPanel stock={stock} onCard={entityId ? openCard : undefined} items={items ?? []} categories={categories ?? []} />}
        {/* Opened from an item, its card comes in a window; the panel on the page is for choosing one. */}
        {entityId && hasStock && (cardRequest
          ? <RecordDialog onClose={() => setCardRequest(null)}><StockCardPanel token={token} entityId={entityId} items={items ?? []} warehouses={warehouses ?? []} request={cardRequest} /></RecordDialog>
          : <StockCardPanel token={token} entityId={entityId} items={items ?? []} warehouses={warehouses ?? []} request={null} />)}
        {entityId && sides.length > 0 && <WhenNear hold={listsLoading} title={t('iprice.title')}><ItemPricesPanel token={token} entityId={entityId} items={items ?? []} sides={sides} /></WhenNear>}
        {entityId && seesCosts && <WhenNear hold={listsLoading} title={t('stk.val.title')}><StockValuationPanel token={token} entityId={entityId} /></WhenNear>}
        {entityId && seesCosts && <WhenNear hold={listsLoading} title={t('stk.slow.title')}><SlowStockPanel token={token} entityId={entityId} /></WhenNear>}
        {entityId && hasStock && <WhenNear hold={listsLoading} title={t('rord.title')}><ReorderPanel token={token} entityId={entityId} items={items ?? []} warehouses={warehouses ?? []} baseCurrency={baseCurrency} canManage={mayManageReorder} canOrder={mayDraftOrders} /></WhenNear>}
        {entityId && <ItemCategoriesPanel token={token} entityId={entityId} categories={categories} canManage={mayCreate} onChanged={loadInventory} notify={notify} />}
        {entityId && hasStock && <WarehousesPanel token={token} entityId={entityId} warehouses={warehouses} canManage={mayManageWarehouses} onChanged={loadStock} notify={notify} />}

        {r && <StockLedgerPanel r={r} />}
        {entityId && seesCosts && <WhenNear hold={listsLoading} title={t('stk.grni.title')} onNear={() => setGrniNear(true)}>{grni && <GrniPanel g={grni} />}</WhenNear>}
        {entityId && hasStock && <WhenNear hold={listsLoading} title={t('stk.acc.title')}><InventoryAccountsPanel token={token} entityId={entityId} accounts={accounts} canEdit={mayManageAccounts} onSaved={() => { void loadReconciliation(); void loadGrni(); }} /></WhenNear>}
      </main>
    </div>
  );
}

/** The stock value against the inventory accounts in the ledger, and the entries no movement made. */
function StockLedgerPanel({ r }: { r: InventoryReconciliation }) {
  const { t, locale } = useLocale();
  const state = inventoryState(r);
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('stk.ledgerTitle')}</h2>
        <span className={`state ${STATE_TONE[state]}`}>{t(`cash.state.${state}`)}</span>
      </div>
      <p className="muted">{t('stk.ledgerIntro')} {t('cash.currency', { currency: r.currency })}</p>
      <div className="table-wrap">
        <table>
          <tbody>
            <tr><th scope="row">{t('stk.stockRow')}</th><td className="number">{formatAmount(r.stockValue)}</td></tr>
            <tr><th scope="row">{t('stk.ledgerRow')}</th><td className="number">{formatAmount(r.ledgerBalance)}</td></tr>
            <tr><th scope="row">{t('cash.difference')}</th><td className="number">{formatAmount(r.difference)}</td></tr>
            <tr><th scope="row">{t('stk.otherTotal')}</th><td className="number">{formatAmount(r.otherEntriesTotal)}</td></tr>
            <tr><th scope="row">{t('cash.unexplained')}</th><td className="number"><strong>{formatAmount(r.unexplained)}</strong></td></tr>
          </tbody>
        </table>
      </div>
      {Number(r.unassignedStockValue) !== 0 && <p className="error">{t('stk.unassigned', { amount: formatAmount(r.unassignedStockValue) })}</p>}
      {r.accounts.length > 0 && (
        <>
          <h3>{t('stk.byAccount')}</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('cash.col.account')}</th><th className="number">{t('stk.value')}</th>
                  <th className="number">{t('stk.colLedger')}</th><th className="number">{t('cash.difference')}</th>
                </tr>
              </thead>
              <tbody>
                {r.accounts.map((a) => (
                  <tr key={a.accountId}>
                    <td><span className="account-code">{a.code}</span> {a.name}</td>
                    <td className="number">{formatAmount(a.stockValue)}</td><td className="number">{formatAmount(a.ledger)}</td>
                    <td className="number">{formatAmount(a.difference)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <h3>{t('stk.otherEntries')}</h3>
      {r.otherEntries.length === 0
        ? <p className="muted">{t('stk.noOther')}</p>
        : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('cash.col.date')}</th><th>{t('cash.col.journal')}</th><th>{t('cash.col.source')}</th>
                  <th>{t('cash.col.description')}</th><th>{t('cash.col.account')}</th><th className="number">{t('cash.col.amount')}</th>
                </tr>
              </thead>
              <tbody>
                {r.otherEntries.map((e) => (
                  <tr key={`${e.journalId}-${e.accountCode}`}>
                    <td>{e.accountingDate}</td><td>{e.journalNumber}</td><td>{describeSource(e.source, locale)}</td><td>{e.description ?? ''}</td>
                    <td><span className="account-code">{e.accountCode}</span></td><td className="number">{formatAmount(e.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </section>
  );
}

/** Goods receipts not yet invoiced against the GRNI account, and the entries no receipt or matched invoice made. */
function GrniPanel({ g }: { g: GrniReconciliation }) {
  const { t, locale } = useLocale();
  const state = inventoryState(g);
  const account = g.grniAccount ? `${g.grniAccount.code} ${locale === 'ar' && g.grniAccount.nameAr ? g.grniAccount.nameAr : g.grniAccount.name}` : '';
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('stk.grni.title')}</h2>
        {g.grniAccount && <span className={`state ${STATE_TONE[state]}`}>{t(`cash.state.${state}`)}</span>}
      </div>
      <p className="muted">{t('stk.grni.intro')} {t('cash.currency', { currency: g.currency })}</p>
      {!g.grniAccount ? <p className="empty">{t('stk.grni.notSet')}</p> : (
        <>
          <div className="table-wrap">
            <table>
              <tbody>
                <tr><th scope="row">{t('stk.grni.registerRow')}</th><td className="number">{formatAmount(g.register)}</td></tr>
                <tr><th scope="row">{t('stk.grni.ledgerRow', { account })}</th><td className="number">{formatAmount(g.ledgerBalance)}</td></tr>
                <tr><th scope="row">{t('cash.difference')}</th><td className="number">{formatAmount(g.difference)}</td></tr>
                <tr><th scope="row">{t('stk.grni.otherTotal')}</th><td className="number">{formatAmount(g.otherEntriesTotal)}</td></tr>
                <tr><th scope="row">{t('cash.unexplained')}</th><td className="number"><strong>{formatAmount(g.unexplained)}</strong></td></tr>
              </tbody>
            </table>
          </div>
          <h3>{t('stk.grni.open')}</h3>
          {g.openReceipts.length === 0 ? <p className="muted">{t('stk.grni.noOpen')}</p> : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('cash.col.date')}</th><th>{t('stk.grni.colReceipt')}</th><th>{t('stk.grni.colItem')}</th>
                    <th className="number">{t('stk.grni.colQuantity')}</th><th className="number">{t('stk.grni.colValue')}</th><th>{t('stk.grni.colInvoice')}</th>
                  </tr>
                </thead>
                <tbody>
                  {g.openReceipts.map((r) => (
                    <tr key={r.receiptId}>
                      <td>{r.movementDate}</td><td>{r.movementNumber}</td><td><span className="account-code">{r.itemCode}</span></td>
                      <td className="number">{formatAmount(r.quantity, 4)}</td><td className="number">{formatAmount(r.value)}</td>
                      <td>{r.matchedBy ? t('stk.grni.notPosted', { number: `\u2068${r.matchedBy}\u2069` }) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {(g.returnsAwaitingCredit ?? []).length > 0 && (
            <>
              <h3>{t('stk.grni.awaitingCredit')}</h3>
              <p className="muted">{t('stk.grni.awaitingCreditHelp')}</p>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t('cash.col.date')}</th><th>{t('stk.grni.colReturn')}</th><th>{t('stk.grni.colReceipt')}</th><th>{t('stk.grni.colItem')}</th>
                      <th className="number">{t('stk.grni.colQuantity')}</th><th className="number">{t('stk.grni.colValue')}</th><th>{t('stk.grni.colInvoice')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(g.returnsAwaitingCredit ?? []).map((r) => (
                      <tr key={r.returnId}>
                        <td>{r.movementDate}</td><td>{r.movementNumber}</td><td>{r.receiptNumber}</td><td><span className="account-code">{r.itemCode}</span></td>
                        <td className="number">{formatAmount(r.quantity, 4)}</td><td className="number">{formatAmount(r.value)}</td><td>{r.invoiceNumber}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <h3>{t('stk.grni.otherEntries')}</h3>
          {g.otherEntries.length === 0 ? <p className="muted">{t('stk.grni.noOther')}</p> : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('cash.col.date')}</th><th>{t('cash.col.journal')}</th><th>{t('cash.col.source')}</th>
                    <th>{t('cash.col.description')}</th><th className="number">{t('cash.col.amount')}</th>
                  </tr>
                </thead>
                <tbody>
                  {g.otherEntries.map((e) => (
                    <tr key={e.journalId}>
                      <td>{e.accountingDate}</td><td>{e.journalNumber}</td><td>{describeSource(e.source, locale)}</td><td>{e.description ?? ''}</td>
                      <td className="number">{formatAmount(e.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}

const EMPTY_ACCOUNTS: InventoryAccountsInput = { grniAccountId: '', adjustmentAccountId: '', priceVarianceAccountId: null };

/** The goods received not invoiced and stock adjustment accounts. */
function InventoryAccountsPanel({ token, entityId, accounts, canEdit, onSaved }: {
  token: string | null; entityId: string; accounts: Account[] | null; canEdit: boolean; onSaved: () => void;
}) {
  // undefined: loading; null: none set.
  const [saved, setSaved] = useState<InventoryAccounts | null | undefined>(undefined);
  const [form, setForm] = useState<InventoryAccountsInput>(EMPTY_ACCOUNTS);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { locale, t } = useLocale();

  useEffect(() => {
    let current = true;
    getInventoryAccounts(token, entityId).then(
      (loaded) => { if (current) setSaved(loaded); },
      () => { if (current) setError(t('stk.acc.loadFailed')); },
    );
    return () => { current = false; };
  }, [token, entityId, t]);

  const grniCandidates = (accounts ?? []).filter((a) => GRNI_ACCOUNT_TYPES.includes(a.accountType));
  const adjustmentCandidates = (accounts ?? []).filter((a) => ADJUSTMENT_ACCOUNT_TYPES.includes(a.accountType));
  const varianceCandidates = (accounts ?? []).filter((a) => PRICE_VARIANCE_ACCOUNT_TYPES.includes(a.accountType));

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.grniAccountId || !form.adjustmentAccountId) { setError(t('stk.acc.choose')); return; }
    setBusy(true);
    setError('');
    try {
      setSaved(await saveInventoryAccounts(token, entityId, { ...form, priceVarianceAccountId: form.priceVarianceAccountId || null }));
      setEditing(false);
      onSaved();
    } catch (e) {
      setError(errorText(e, t, t('stk.acc.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <h2>{t('stk.acc.title')}</h2>
      <p className="muted">{t('stk.acc.intro')}</p>
      <ScreenMessage text={error} />
      {saved === undefined && !error && <p className="empty">{t('stk.acc.loading')}</p>}
      {saved === null && <p className="empty">{t('stk.acc.none')}</p>}
      {saved && (
        <dl className="facts">
          <dt>{t('stk.acc.grni')}</dt><dd>{accounts ? accountLabel(accounts, saved.grniAccountId, locale) : '…'}</dd>
          <dt>{t('stk.acc.adjustment')}</dt><dd>{accounts ? accountLabel(accounts, saved.adjustmentAccountId, locale) : '…'}</dd>
          <dt>{t('stk.acc.variance')}</dt>
          <dd>{saved.priceVarianceAccountId ? (accounts ? accountLabel(accounts, saved.priceVarianceAccountId, locale) : '…') : <span className="muted">{t('stk.acc.varianceNone')}</span>}</dd>
        </dl>
      )}
      {canEdit && saved !== undefined && (
        <div className="actions">
          <button className="button secondary" type="button" onClick={() => { setForm(saved ?? EMPTY_ACCOUNTS); setError(''); setEditing(true); }}>
            {saved ? t('stk.acc.change') : t('stk.acc.set')}
          </button>
        </div>
      )}
      {editing && (
        <FormDialog title={t('stk.acc.title')} onClose={() => setEditing(false)}>
          <form className="form" onSubmit={(e) => void save(e)}>
            <div className="field">
              <label htmlFor="stock-grni">{t('stk.acc.grni')}</label>
              <select id="stock-grni" required value={form.grniAccountId} onChange={(e) => setForm({ ...form, grniAccountId: e.target.value })}>
                <option value="">{t('fx.chooseAccount')}</option>
                {postableAccounts(grniCandidates, undefined, form.grniAccountId).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
              </select>
              {accounts !== null && grniCandidates.length === 0 && <p className="error">{t('stk.acc.noGrni')}</p>}
            </div>
            <div className="field">
              <label htmlFor="stock-adjustment">{t('stk.acc.adjustment')}</label>
              <select id="stock-adjustment" required value={form.adjustmentAccountId} onChange={(e) => setForm({ ...form, adjustmentAccountId: e.target.value })}>
                <option value="">{t('fx.chooseAccount')}</option>
                {postableAccounts(adjustmentCandidates, undefined, form.adjustmentAccountId).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
              </select>
              {accounts !== null && adjustmentCandidates.length === 0 && <p className="error">{t('stk.acc.noAdjustment')}</p>}
            </div>
            <div className="field">
              <label htmlFor="stock-variance">{t('stk.acc.variance')}</label>
              <select id="stock-variance" value={form.priceVarianceAccountId ?? ''} onChange={(e) => setForm({ ...form, priceVarianceAccountId: e.target.value || null })}>
                <option value="">{t('stk.acc.noVarianceOption')}</option>
                {postableAccounts(varianceCandidates, undefined, form.priceVarianceAccountId).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
              </select>
              {accounts !== null && varianceCandidates.length === 0 && <p className="error">{t('stk.acc.noVariance')}</p>}
            </div>
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('stk.acc.save')}</button>
              <button className="button secondary" type="button" onClick={() => setEditing(false)}>{t('fx.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
    </section>
  );
}
