'use client';

import { FormEvent, useEffect, useState } from 'react';
import { NotificationsLink } from '../../components/NotificationsLink';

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

export default function InventoryPage() {
  const [items, setItems] = useState<Item[]>([]);
  const [stockValue, setStockValue] = useState('0');
  const [onHandQuantity, setOnHandQuantity] = useState('0');
  const [message, setMessage] = useState('');
  const entityId = process.env['NEXT_PUBLIC_ENTITY_ID'] || '';
  const token = process.env['NEXT_PUBLIC_API_TOKEN'] || '';

  async function loadInventory() {
    if (!entityId) return;
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const [itemsResponse, reconciliationResponse] = await Promise.all([
      fetch(`/api/v1/entities/${entityId}/items`, { headers, cache: 'no-store' }),
      fetch(`/api/v1/entities/${entityId}/inventory-reconciliation`, { headers, cache: 'no-store' }),
    ]);
    if (itemsResponse.ok) setItems((await itemsResponse.json()).items || []);
    if (reconciliationResponse.ok) {
      const data = await reconciliationResponse.json();
      setStockValue(String(data.stockValue ?? 0));
      setOnHandQuantity(String(data.onHandQuantity ?? 0));
    }
  }

  useEffect(() => { void loadInventory(); }, [entityId, token]);

  async function createItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage('');
    const form = new FormData(event.currentTarget);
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
      setMessage((await response.json()).error || 'Unable to create item');
      return;
    }
    event.currentTarget.reset();
    setMessage('Item created successfully.');
    await loadInventory();
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">Impact ERP</div>
        <nav className="nav">
          <a href="/ar">Receivables</a>
          <a href="/ap">Payables</a>
          <a href="/cash">Cash</a>
          <a className="active" href="/inventory">Inventory</a>
          <NotificationsLink />
        </nav>
      </aside>
      <main className="main">
        <div className="topbar"><h1>Inventory</h1><span className="status">Stock</span></div>
        {!entityId && <p className="error">Set NEXT_PUBLIC_ENTITY_ID to use this screen.</p>}
        {message && <p className={message.includes('successfully') ? 'success' : 'error'}>{message}</p>}
        <section className="cards">
          <div className="card"><h2>Items</h2><strong>{items.length}</strong></div>
          <div className="card"><h2>On-hand quantity</h2><strong>{onHandQuantity}</strong></div>
          <div className="card"><h2>Stock value</h2><strong>{stockValue}</strong></div>
        </section>
        <section className="panel">
          <h2>New item</h2>
          <form className="form" onSubmit={createItem}>
            <div className="field"><label htmlFor="code">Item code</label><input id="code" name="code" required /></div>
            <div className="field"><label htmlFor="name">Name</label><input id="name" name="name" required /></div>
            <div className="field"><label htmlFor="barcode">Barcode</label><input id="barcode" name="barcode" /></div>
            <div className="field"><label htmlFor="baseUomCode">Base UOM</label><input id="baseUomCode" name="baseUomCode" defaultValue="EA" required /></div>
            <div className="field"><label htmlFor="itemType">Item type</label><select id="itemType" name="itemType"><option value="STOCK">Stock</option><option value="NON_STOCK">Non-stock</option><option value="SERVICE">Service</option></select></div>
            <div className="field"><label htmlFor="valuationMethod">Valuation method</label><select id="valuationMethod" name="valuationMethod"><option value="WEIGHTED_AVERAGE">Weighted average</option><option value="FIFO">FIFO</option><option value="STANDARD">Standard</option><option value="LOT">Lot</option></select></div>
            <div className="field"><label htmlFor="standardCost">Standard cost</label><input id="standardCost" name="standardCost" type="number" min="0" step="0.0001" defaultValue="0" /></div>
            <div className="actions"><button className="button" type="submit" disabled={!entityId}>Create item</button></div>
          </form>
        </section>
        <section className="panel">
          <h2>Items</h2>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Code</th><th>Name</th><th>Type</th><th>UOM</th><th>Valuation</th><th>Status</th></tr></thead>
              <tbody>{items.map((item) => <tr key={item.id}><td>{item.code}</td><td>{item.name}</td><td>{item.item_type}</td><td>{item.base_uom}</td><td>{item.valuation_method}</td><td><span className="status">{item.is_active ? 'Active' : 'Inactive'}</span></td></tr>)}</tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}
