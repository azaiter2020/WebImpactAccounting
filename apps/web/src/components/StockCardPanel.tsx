'use client';

import { forwardRef, useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import { MOVEMENT_TYPES, OTHER_MOVEMENTS, PRODUCTION_MOVEMENTS, quantityText, type Item, type Warehouse } from '../lib/inventory';
import { cardPlace, loadStockCard, stockCardCsv, cardHasValues, type StockCard } from '../lib/stock-card';
import { today } from '../lib/reconciliation';
import { useLocale } from './LocaleProvider';

const KNOWN_TYPES: readonly string[] = [...MOVEMENT_TYPES, ...PRODUCTION_MOVEMENTS, ...OTHER_MOVEMENTS];

/** What to show when the card is opened from elsewhere (a stock row); `at` makes a repeat click count. */
export type StockCardRequest = { itemId: string; warehouseId: string; at: number };

/**
 * The stock card of one item: its opening, every posted movement in the dates
 * with the running balance, and its closing. All warehouses gives values; one
 * warehouse, quantities only.
 */
export const StockCardPanel = forwardRef<globalThis.HTMLElement, {
  token: string | null; entityId: string; items: Item[]; warehouses: Warehouse[]; request: StockCardRequest | null;
}>(function StockCardPanel({ token, entityId, items, warehouses, request }, ref) {
  const { locale, t } = useLocale();
  const [itemId, setItemId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [fromDate, setFromDate] = useState(() => `${today().slice(0, 7)}-01`);
  const [toDate, setToDate] = useState(() => today());
  const [card, setCard] = useState<StockCard | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!request) return;
    setItemId(request.itemId);
    setWarehouseId(request.warehouseId);
  }, [request]);

  useEffect(() => {
    if (!itemId || !fromDate || !toDate) { setCard(null); setError(''); return; }
    let current = true;
    loadStockCard(token, entityId, { itemId, warehouseId, fromDate, toDate }).then(
      (loaded) => { if (current) { setCard(loaded); setError(''); } },
      (e: unknown) => { if (current) { setCard(null); setError(errorText(e, t, t('fail.loadTheStockCard'))); } },
    );
    return () => { current = false; };
  }, [token, entityId, itemId, warehouseId, fromDate, toDate, t]);

  const typeName = (type: string) => (KNOWN_TYPES.includes(type) ? t(`stk.mv.type.${type as (typeof MOVEMENT_TYPES)[number]}`) : type);
  const values = card !== null && cardHasValues(card);
  const itemName = card ? (locale === 'ar' ? card.item.nameAr || card.item.name : card.item.name) : '';
  const warehouseName = card?.warehouse ? `${card.warehouse.code} · ${locale === 'ar' ? card.warehouse.nameAr || card.warehouse.name : card.warehouse.name}` : '';

  function exportCsv() {
    if (!card) return;
    const head = [t('stk.mv.date'), t('stk.mv.number'), t('scard.movement'), t('stk.mv.warehouse'), t('scard.reference'),
      t('scard.in'), t('scard.out'), t('scard.valueChange'), t('scard.balance'), t('scard.balanceValue')];
    const text = stockCardCsv(card, head, typeName, { opening: t('scard.opening'), closing: t('scard.closing') });
    const blob = new globalThis.Blob([String.fromCharCode(0xfeff), text], { type: 'text/csv;charset=utf-8' });
    const url = globalThis.URL.createObjectURL(blob);
    const link = globalThis.document.createElement('a');
    link.href = url;
    link.download = `stock-card_${card.item.code}${card.warehouse ? `_${card.warehouse.code}` : ''}_${card.fromDate}_${card.toDate}.csv`;
    link.click();
    globalThis.URL.revokeObjectURL(url);
  }

  const amount = (x: string | null) => (x === null ? '' : formatAmount(x));
  const qty = (x: string) => (Number(x) === 0 ? '' : quantityText(x));

  return (
    <section className="panel stock-card" ref={ref} aria-labelledby="scard-title">
      <div className="panel-head">
        <h2 id="scard-title">{t('scard.title')}</h2>
        <div className="inline-form">
          <label htmlFor="scard-item">{t('stk.mv.item')}</label>
          <select id="scard-item" value={itemId} onChange={(e) => setItemId(e.target.value)}>
            <option value="">—</option>
            {items.filter((i) => i.item_type === 'STOCK').map((i) => <option key={i.id} value={i.id}>{i.code} · {i.name}</option>)}
          </select>
          <label htmlFor="scard-warehouse">{t('stk.mv.warehouse')}</label>
          <select id="scard-warehouse" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
            <option value="">{t('scard.allWarehouses')}</option>
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} · {locale === 'ar' ? w.name_ar || w.name : w.name}</option>)}
          </select>
          <label htmlFor="scard-from">{t('rep.from')}</label>
          <input id="scard-from" type="date" required value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          <label htmlFor="scard-to">{t('rep.to')}</label>
          <input id="scard-to" type="date" required value={toDate} onChange={(e) => setToDate(e.target.value)} />
          <button type="button" className="button secondary" disabled={!card} onClick={exportCsv}><Download size={16} aria-hidden="true" /> {t('report.exportCsv')}</button>
        </div>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {!itemId && <p className="empty">{t('scard.chooseItem')}</p>}
      {card && <>
        <p className="muted">
          <strong><span className="account-code">{card.item.code}</span> {itemName}</strong>{' — '}
          {values ? <>{t('scard.intro')} {t('cash.currency', { currency: card.currency })}</> : card.warehouse ? t('scard.introWarehouse', { warehouse: warehouseName }) : t('scard.introHidden')}
          {card.item.unit && <> {t('scard.unit', { unit: card.item.unit })}</>}
        </p>
        <div className="table-wrap">
          <table className="stock-card-table">
            <thead>
              <tr>
                <th>{t('stk.mv.date')}</th><th>{t('stk.mv.number')}</th><th>{t('scard.movement')}</th><th>{t('stk.mv.warehouse')}</th><th>{t('scard.reference')}</th>
                <th className="number">{t('scard.in')}</th><th className="number">{t('scard.out')}</th>
                {values && <th className="number">{t('scard.valueChange')}</th>}
                <th className="number">{t('scard.balance')}</th>
                {values && <th className="number">{t('scard.balanceValue')}</th>}
              </tr>
            </thead>
            <tbody>
              <tr className="card-edge">
                <td className="nowrap">{card.fromDate}</td><td colSpan={6}>{t('scard.opening')}</td>
                {values && <td />}
                <td className="number">{quantityText(card.opening.quantity)}</td>
                {values && <td className="number">{amount(card.opening.value)}</td>}
              </tr>
              {card.lines.length === 0 && <tr><td colSpan={values ? 10 : 8} className="empty">{t('scard.none')}</td></tr>}
              {card.lines.map((l) => (
                <tr key={l.movementId}>
                  <td className="nowrap">{l.date}</td>
                  <td className="nowrap">{l.number}</td>
                  <td>{typeName(l.type)}</td>
                  <td className="nowrap"><bdi>{cardPlace(l)}</bdi></td>
                  <td>{[l.orderNumber, l.journalNumber].filter(Boolean).join(' · ')}</td>
                  <td className="number">{qty(l.quantityIn)}</td>
                  <td className="number">{qty(l.quantityOut)}</td>
                  {values && <td className="number">{Number(l.valueChange) === 0 ? '' : amount(l.valueChange)}</td>}
                  <td className="number">{quantityText(l.balanceQuantity)}</td>
                  {values && <td className="number">{amount(l.balanceValue)}</td>}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="card-edge">
                <td className="nowrap">{card.toDate}</td><td colSpan={4}>{t('scard.closing')}</td>
                <td className="number">{quantityText(card.totals.quantityIn)}</td>
                <td className="number">{quantityText(card.totals.quantityOut)}</td>
                {values && <td />}
                <td className="number strong">{quantityText(card.closing.quantity)}</td>
                {values && <td className="number strong">{amount(card.closing.value)}</td>}
              </tr>
              {values && card.closing.averageCost && (
                <tr>
                  <td colSpan={9}>{t('stk.st.average')}</td>
                  <td className="number">{formatAmount(card.closing.averageCost)}</td>
                </tr>
              )}
            </tfoot>
          </table>
        </div>
      </>}
    </section>
  );
});
