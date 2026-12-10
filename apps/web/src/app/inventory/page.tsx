'use client';

import { Boxes, Hash, Package, Plus, Search, Warehouse } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { EmptyState } from '../../components/EmptyState';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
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

const ITEM_TYPES: Record<string, string> = { STOCK: 'Stock', NON_STOCK: 'Non-stock', SERVICE: 'Service' };
const VALUATIONS: Record<string, string> = { WEIGHTED_AVERAGE: 'Weighted average', FIFO: 'FIFO', STANDARD: 'Standard', LOT: 'Lot' };

/** Items and what is on hand. */
export default function InventoryPage() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [stockValue, setStockValue] = useState('0');
  const [onHandQuantity, setOnHandQuantity] = useState('0');
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const { token, entityId, access } = useSession();
  const mayCreate = can(access, 'createItem');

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
      setMessage({ text: (await response.json().catch(() => ({}))).error || 'Unable to create the item', ok: false });
      return;
    }
    formElement.reset();
    setAdding(false);
    setMessage({ text: `Item ${String(form.get('code'))} created.`, ok: true });
    await loadInventory();
  }

  const needle = query.trim().toLowerCase();
  const shown = (items ?? []).filter((i) => !needle || i.code.toLowerCase().includes(needle) || i.name.toLowerCase().includes(needle));
  const newButton = mayCreate && !adding
    ? <button className="button" type="button" disabled={!entityId} onClick={() => { setAdding(true); setMessage(null); }}><Plus size={16} aria-hidden="true" /> New item</button>
    : undefined;

  return (
    <div className="shell">
      <Sidebar active="inventory" />
      <main className="main">
        <PageHeader screen="inventory" title="Inventory" subtitle="Items you stock, sell or buy, how they are valued, and what is on hand." actions={newButton} />
        <SessionNotice />
        {message && <p className={message.ok ? 'success' : 'error'} role="status">{message.text}</p>}
        <section className="kpi-row kpi-3" aria-label="Stock figures">
          <StatTile label="Items" icon={<Package size={16} />} value={items ? String(items.length) : '—'}
            foot={<span className="muted">{items ? `${items.filter((i) => i.is_active).length} active` : ''}</span>} />
          <StatTile label="On-hand quantity" icon={<Hash size={16} />} value={formatAmount(onHandQuantity, 0)} foot={<span className="muted">All items, base units</span>} />
          <StatTile label="Stock value" icon={<Warehouse size={16} />} value={formatAmount(stockValue)} foot={<span className="muted">At each item&apos;s valuation</span>} />
        </section>

        {mayCreate && adding && (
          <section className="panel">
            <h2>New item</h2>
            <form className="form" onSubmit={createItem}>
              <div className="field"><label htmlFor="code">Item code</label><input id="code" name="code" required autoFocus /></div>
              <div className="field"><label htmlFor="name">Name</label><input id="name" name="name" required /></div>
              <div className="field"><label htmlFor="barcode">Barcode</label><input id="barcode" name="barcode" /></div>
              <div className="field"><label htmlFor="baseUomCode">Base unit</label><input id="baseUomCode" name="baseUomCode" defaultValue="EA" required /></div>
              <div className="field"><label htmlFor="itemType">Item type</label><select id="itemType" name="itemType">{Object.entries(ITEM_TYPES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
              <div className="field"><label htmlFor="valuationMethod">Valuation method</label><select id="valuationMethod" name="valuationMethod">{Object.entries(VALUATIONS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
              <div className="field"><label htmlFor="standardCost">Standard cost</label><input id="standardCost" name="standardCost" type="number" min="0" step="0.0001" defaultValue="0" /></div>
              <div className="actions">
                <button className="button" type="submit" disabled={!entityId}>Create item</button>
                <button className="button secondary" type="button" onClick={() => setAdding(false)}>Cancel</button>
              </div>
            </form>
          </section>
        )}

        <section className="panel">
          <div className="toolbar">
            <h2>Items {items && <span className="tab-count">{shown.length}</span>}</h2>
            {items && items.length > 0 && (
              <div className="search-input">
                <Search size={16} aria-hidden="true" />
                <input type="search" placeholder="Search code or name" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search items" />
              </div>
            )}
          </div>
          {!items && entityId && <p className="empty">Loading the items…</p>}
          {items && items.length === 0 && (
            <EmptyState icon={Boxes} title="No items yet" action={newButton}>Add the goods and services you stock, sell or buy.</EmptyState>
          )}
          {items && items.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Code</th><th>Name</th><th>Type</th><th>Unit</th><th>Valuation</th><th className="number">Standard cost</th><th>Status</th></tr></thead>
                <tbody>
                  {shown.length === 0 && <tr><td colSpan={7} className="empty">No item matches.</td></tr>}
                  {shown.map((item) => (
                    <tr key={item.id}>
                      <td><span className="account-code">{item.code}</span></td>
                      <td><strong className="cell-title">{item.name}</strong></td>
                      <td>{ITEM_TYPES[item.item_type] ?? item.item_type}</td>
                      <td>{item.base_uom}</td>
                      <td>{VALUATIONS[item.valuation_method] ?? item.valuation_method}</td>
                      <td className="number">{formatAmount(item.standard_cost)}</td>
                      <td><span className={`state ${item.is_active ? 'tone-success' : 'tone-neutral'}`}>{item.is_active ? 'Active' : 'Inactive'}</span></td>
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
