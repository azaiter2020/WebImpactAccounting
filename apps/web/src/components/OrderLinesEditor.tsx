'use client';

import Link from 'next/link';
import { useLocale } from './LocaleProvider';
import { amountString, formatAmount } from '../lib/amounts';
import type { Warehouse } from '../lib/inventory';
import { emptyOrderLine, orderFormTotals, type OrderForm, type OrderItem, type OrderLineForm } from '../lib/orders';
import { priceForItem } from '../lib/price-lists';

/**
 * The lines of an order or quotation being entered: item, warehouse, quantity,
 * price, discount (when `discounts`), tax and line total, with add/remove and
 * the totals under them. Used inside a form with the `full-line` layout. With `listPrices`
 * (the customer's price list), choosing an item fills its price unless one was typed;
 * `priceNote` says where the prices come from.
 */
export function OrderLinesEditor({ form, lines, currency, onChange, items, warehouses, discounts, listPrices, priceNote }: {
  /** The prefix of the form's input ids, so a problem on a line can point to its field (FormProblem). */
  form: string;
  lines: OrderLineForm[]; currency: string; onChange: (lines: OrderLineForm[]) => void;
  items: OrderItem[]; warehouses: Warehouse[]; discounts: boolean;
  listPrices?: Record<string, string> | undefined; priceNote?: string | null | undefined;
}) {
  const { t: tr } = useLocale();
  const totals = orderFormTotals({ lines } as OrderForm);
  const editLine = (index: number, change: Partial<OrderLineForm>) => onChange(lines.map((l, i) => (i === index ? { ...l, ...change } : l)));
  const activeItems = items.filter((i) => i.is_active);
  const activeWarehouses = warehouses.filter((w) => w.is_active);
  return (
    <>
      <div className="table-wrap full-line">
        <table>
          <thead>
            <tr>
              <th>{tr('ord.item')}</th><th>{tr('ord.warehouse')}</th><th className="number">{tr('inv.quantity')}</th><th className="number">{tr('inv.price')}</th>
              {discounts && <th className="number">{tr('ord.discount')}</th>}
              <th className="number">{tr('inv.tax')}</th><th className="number">{tr('inv.lineTotal')}</th><th aria-label={tr('inv.actions')} />
            </tr>
          </thead>
          <tbody>
            {lines.map((line, index) => {
              const amounts = totals.lines[index];
              const label = (field: string) => tr('inv.lineField', { n: index + 1, field });
              return (
                <tr key={index}>
                  <td>
                    <select id={`${form}-line-${index + 1}-item`} aria-label={label(tr('ord.item'))} value={line.itemId} onChange={(e) => editLine(index, { itemId: e.target.value, ...(listPrices ? { unitPrice: priceForItem(line, e.target.value, listPrices) } : {}) })}>
                      <option value="">{tr('inv.choose')}</option>
                      {activeItems.map((i) => <option key={i.id} value={i.id}>{i.code} {i.name}</option>)}
                    </select>
                  </td>
                  <td>
                    <select aria-label={label(tr('ord.warehouse'))} value={line.warehouseId} onChange={(e) => editLine(index, { warehouseId: e.target.value })}>
                      <option value="">{tr('ord.noWarehouse')}</option>
                      {activeWarehouses.map((w) => <option key={w.id} value={w.id}>{w.code} {w.name}</option>)}
                    </select>
                  </td>
                  <td><input id={`${form}-line-${index + 1}-quantity`} aria-label={label(tr('inv.quantity'))} className="number" inputMode="decimal" value={line.quantity} onChange={(e) => editLine(index, { quantity: e.target.value })} /></td>
                  <td><input id={`${form}-line-${index + 1}-price`} aria-label={label(tr('inv.price'))} className="number" inputMode="decimal" value={line.unitPrice} onChange={(e) => editLine(index, { unitPrice: e.target.value })} /></td>
                  {discounts && (
                    <td><input id={`${form}-line-${index + 1}-discount`} aria-label={label(tr('ord.discount'))} className="number" inputMode="decimal" value={line.discountAmount} onChange={(e) => editLine(index, { discountAmount: e.target.value })} /></td>
                  )}
                  <td><input id={`${form}-line-${index + 1}-tax`} aria-label={label(tr('inv.tax'))} className="number" inputMode="decimal" value={line.taxAmount} onChange={(e) => editLine(index, { taxAmount: e.target.value })} /></td>
                  <td className="number">{amounts ? formatAmount(amountString(amounts.net + amounts.tax)) : '-'}</td>
                  <td className="row-actions">
                    {lines.length > 1 && (
                      <button className="button secondary" type="button" onClick={() => onChange(lines.filter((_, i) => i !== index))}>{tr('inv.remove')}</button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {priceNote && <p className="muted full-line">{priceNote}</p>}
      {items.length === 0 && <p className="muted full-line">{tr('ord.noItems')} <Link href="/inventory">{tr('ord.addItems')}</Link>.</p>}
      <div className="actions full-line">
        <button className="button secondary" type="button" onClick={() => onChange([...lines, emptyOrderLine()])}>{tr('inv.addLine')}</button>
      </div>
      <dl className="facts full-line">
        <dt>{tr('inv.subtotal')}</dt><dd>{formatAmount(amountString(totals.subtotal))} {currency}</dd>
        <dt>{tr('inv.tax')}</dt><dd>{formatAmount(amountString(totals.tax))} {currency}</dd>
        <dt>{tr('inv.total')}</dt><dd><strong>{formatAmount(amountString(totals.total))} {currency}</strong></dd>
      </dl>
    </>
  );
}
