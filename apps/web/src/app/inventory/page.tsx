'use client';

import { Boxes, Hash, Package, Plus, Search, Warehouse } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { EmptyState } from '../../components/EmptyState';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { useLocale } from '../../components/LocaleProvider';
import { useSession } from '../../components/SessionProvider';
import { Sidebar } from '../../components/Sidebar';
import { StatTile } from '../../components/StatTile';
import { can } from '../../lib/access';
import { formatAmount } from '../../lib/amounts';

type Item = {
  id: string;
  code: string;
  name: string;
  item_type: string;
  valuation_method: string;
  standard_cost: string | number;
  is_active: boolean;
  base_uom: string;
};

const ITEM_TYPES = ['STOCK', 'NON_STOCK', 'SERVICE'] as const;
const VALUATIONS = ['WEIGHTED_AVERAGE', 'FIFO', 'STANDARD', 'LOT'] as const;

/** Items and what is on hand. */
export default function InventoryPage() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [stockValue, setStockValue] = useState('0');
  const [onHandQuantity, setOnHandQuantity] = useState('0');
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const { token, entityId, access } = useSession();
  const { t } = useLocale();
  const mayCreate = can(access, 'createItem');
  const typeLabel = (type: string) => (ITEM_TYPES as readonly string[]).includes(type) ? t(`stk.type.${type as (typeof ITEM_TYPES)[number]}`) : type;
  const valuationLabel = (method: string) => (VALUATIONS as readonly string[]).includes(method) ? t(`stk.val.${method as (typeof VALUATIONS)[number]}`) : method;

  const loadInventory = useCallback(async () => {
    if (!entityId) return;
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const [itemsResponse, reconciliationResponse] = await Promise.all([
      fetch(`/api/v1/entities/${entityId}/items`, { headers, cache: 'no-store' }),
      fetch(`/api/v1/entities/${entityId}/inventory-reconciliation`, { headers, cache: 'no-store' }),
    ]);
    setItems(itemsResponse.ok ? (await itemsResponse.json()).items || [] : []);
    if (reconciliationResponse.ok) {
      const data = await reconciliationResponse.json();
      setStockValue(String(data.stockValue ?? 0));
      setOnHandQuantity(String(data.onHandQuantity ?? 0));
    }
  }, [entityId, token]);

  useEffect(() => { void loadInventory(); }, [loadInventory]);

  async function createItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const response = await fetch(`/api/v1/entities/${entityId}/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({
        code: form.get('code'),
        name: form.get('name'),
        barcode: form.get('barcode') || undefined,
        itemType: form.get('itemType'),
        valuationMethod: form.get('valuationMethod'),
        baseUomCode: form.get('baseUomCode'),
        standardCost: Number(form.get('standardCost') || 0),
      }),
    });
    if (!response.ok) {
      setMessage({ text: (await response.json().catch(() => ({}))).error || t('stk.createFailed'), ok: false });
      return;
    }
    formElement.reset();
    setAdding(false);
    setMessage({ text: t('stk.created', { code: String(form.get('code')) }), ok: true });
    await loadInventory();
  }

  const needle = query.trim().toLowerCase();
  const shown = (items ?? []).filter((i) => !needle || i.code.toLowerCase().includes(needle) || i.name.toLowerCase().includes(needle));
  const newButton = mayCreate && !adding
    ? <button className="button" type="button" disabled={!entityId} onClick={() => { setAdding(true); setMessage(null); }}><Plus size={16} aria-hidden="true" /> {t('stk.new')}</button>
    : undefined;

  return (
    <div className="shell">
      <Sidebar active="inventory" />
      <main className="main">
        <PageHeader screen="inventory" title="Inventory" actions={newButton} />
        <SessionNotice />
        {message && <p className={message.ok ? 'success' : 'error'} role="status">{message.text}</p>}
        <section className="kpi-row kpi-3" aria-label={t('stk.figures')}>
          <StatTile label={t('stk.items')} icon={<Package size={16} />} value={items ? String(items.length) : '—'}
            foot={<span className="muted">{items ? t('stk.activeCount', { n: items.filter((i) => i.is_active).length }) : ''}</span>} />
          <StatTile label={t('stk.onHand')} icon={<Hash size={16} />} value={formatAmount(onHandQuantity, 0)} foot={<span className="muted">{t('stk.onHandFoot')}</span>} />
          <StatTile label={t('stk.value')} icon={<Warehouse size={16} />} value={formatAmount(stockValue)} foot={<span className="muted">{t('stk.valueFoot')}</span>} />
        </section>

        {mayCreate && adding && (
          <section className="panel">
            <h2>{t('stk.new')}</h2>
            <form className="form" onSubmit={createItem}>
              <div className="field"><label htmlFor="code">{t('stk.code')}</label><input id="code" name="code" required autoFocus /></div>
              <div className="field"><label htmlFor="name">{t('stk.name')}</label><input id="name" name="name" required /></div>
              <div className="field"><label htmlFor="barcode">{t('stk.barcode')}</label><input id="barcode" name="barcode" /></div>
              <div className="field"><label htmlFor="baseUomCode">{t('stk.baseUnit')}</label><input id="baseUomCode" name="baseUomCode" defaultValue="EA" required /></div>
              <div className="field"><label htmlFor="itemType">{t('stk.itemType')}</label><select id="itemType" name="itemType">{ITEM_TYPES.map((v) => <option key={v} value={v}>{typeLabel(v)}</option>)}</select></div>
              <div className="field"><label htmlFor="valuationMethod">{t('stk.valuation')}</label><select id="valuationMethod" name="valuationMethod">{VALUATIONS.map((v) => <option key={v} value={v}>{valuationLabel(v)}</option>)}</select></div>
              <div className="field"><label htmlFor="standardCost">{t('stk.standardCost')}</label><input id="standardCost" name="standardCost" type="number" min="0" step="0.0001" defaultValue="0" /></div>
              <div className="actions">
                <button className="button" type="submit" disabled={!entityId}>{t('stk.create')}</button>
                <button className="button secondary" type="button" onClick={() => setAdding(false)}>{t('stk.cancel')}</button>
              </div>
            </form>
          </section>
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
          </div>
          {!items && entityId && <p className="empty">{t('stk.loading')}</p>}
          {items && items.length === 0 && (
            <EmptyState icon={Boxes} title={t('stk.emptyTitle')} action={newButton}>{t('stk.emptyBody')}</EmptyState>
          )}
          {items && items.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('stk.colCode')}</th><th>{t('stk.name')}</th><th>{t('stk.colType')}</th><th>{t('stk.colUnit')}</th><th>{t('stk.colValuation')}</th><th className="number">{t('stk.standardCost')}</th><th>{t('stk.colStatus')}</th></tr></thead>
                <tbody>
                  {shown.length === 0 && <tr><td colSpan={7} className="empty">{t('stk.noMatch')}</td></tr>}
                  {shown.map((item) => (
                    <tr key={item.id}>
                      <td><span className="account-code">{item.code}</span></td>
                      <td><strong className="cell-title">{item.name}</strong></td>
                      <td>{typeLabel(item.item_type)}</td>
                      <td>{item.base_uom}</td>
                      <td>{valuationLabel(item.valuation_method)}</td>
                      <td className="number">{formatAmount(item.standard_cost)}</td>
                      <td><span className={`state ${item.is_active ? 'tone-success' : 'tone-neutral'}`}>{item.is_active ? t('stk.active') : t('stk.inactive')}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
