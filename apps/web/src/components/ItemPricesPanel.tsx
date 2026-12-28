'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import type { Item } from '../lib/inventory';
import { getItemPrices, invoiceHref, type ItemPrices, type PriceSide } from '../lib/item-prices';
import { useLocale } from './LocaleProvider';
import { TabList } from './TabList';

/**
 * What an item was sold or bought at lately: posted invoice lines, newest first, with the lowest,
 * highest and average unit price in the company's currency. Shows only the sides the user may read.
 */
export function ItemPricesPanel({ token, entityId, items, sides }: { token: string | null; entityId: string; items: Item[]; sides: PriceSide[] }) {
  const { locale, t } = useLocale();
  const [itemId, setItemId] = useState('');
  const [side, setSide] = useState<PriceSide>(sides[0] ?? 'sales');
  const [prices, setPrices] = useState<ItemPrices | null>(null);
  const [error, setError] = useState('');
  const allowed = sides.includes(side);

  useEffect(() => {
    setPrices(null);
    setError('');
    if (!itemId || !allowed) return;
    let current = true;
    getItemPrices(token, entityId, itemId, side).then(
      (p) => { if (current) setPrices(p); },
      (e) => { if (current) setError(errorText(e, t, t('iprice.failed'))); },
    );
    return () => { current = false; };
  }, [token, entityId, itemId, side, allowed, t]);

  if (sides.length === 0) return null;
  const cur = prices?.currency ?? '';
  return (
    <section className="panel" aria-labelledby="iprice-heading">
      <h2 id="iprice-heading">{t('iprice.title')}</h2>
      <p className="muted">{t('iprice.intro')}</p>
      <div className="inline-form">
        <label htmlFor="iprice-item">{t('inv.item')}</label>
        <select id="iprice-item" value={itemId} onChange={(e) => setItemId(e.target.value)}>
          <option value="">{t('inv.choose')}</option>
          {items.map((i) => <option key={i.id} value={i.id}>{i.code} {i.name}</option>)}
        </select>
        {sides.length > 1 && (
          <TabList className="tabs" aria-label={t('iprice.side')}>
            {sides.map((s) => (
              <button key={s} type="button" role="tab" aria-selected={side === s} className={`tab${side === s ? ' active' : ''}`} onClick={() => setSide(s)}>{t(`iprice.${s}`)}</button>
            ))}
          </TabList>
        )}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {itemId && !prices && !error && <p className="muted" role="status">{t('print.loading')}</p>}
      {prices && (prices.lines.length === 0 ? <p className="empty">{t(`iprice.none.${side}`)}</p> : (
        <>
          {prices.summary && (
            <p>{t('iprice.summary', {
              lowest: formatAmount(prices.summary.lowest), highest: formatAmount(prices.summary.highest), average: formatAmount(prices.summary.average), currency: cur,
            })}</p>
          )}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('stk.mv.date')}</th><th>{t('iprice.invoice')}</th><th>{t(side === 'sales' ? 'inv.ar.party' : 'inv.ap.party')}</th>
                  <th className="number">{t('inv.quantity')}</th><th className="number">{t('inv.price')}</th><th className="number">{t('iprice.inCurrency', { currency: cur })}</th>
                </tr>
              </thead>
              <tbody>
                {prices.lines.map((l, index) => (
                  <tr key={`${l.invoiceId}-${index}`}>
                    <td className="nowrap"><bdi>{l.date}</bdi></td>
                    <td className="nowrap"><Link href={invoiceHref(side, l.invoiceId)}>{l.invoiceNumber}</Link></td>
                    <td><span className="account-code">{l.partyCode}</span> {locale === 'ar' && l.partyNameAr ? l.partyNameAr : l.partyName}</td>
                    <td className="number">{formatAmount(l.quantity, 4)}</td>
                    <td className="number">{formatAmount(l.unitPrice, 4)} {l.currency}</td>
                    <td className="number">{formatAmount(l.unitPriceFunctional, 4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ))}
    </section>
  );
}
