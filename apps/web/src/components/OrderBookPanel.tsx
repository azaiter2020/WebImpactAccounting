'use client';

import { useEffect, useState } from 'react';
import { useLocale } from './LocaleProvider';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import type { Kind } from '../lib/ar-ap';
import { listOpenLines, type OpenOrderLine } from '../lib/orders';
import { RecordDialog } from './RecordDialog';

const quantity = (value: string) => formatAmount(value, 4).replace(/\.?0+$/, '');

/**
 * The order book: open order lines still to deliver ('ar') or receive ('ap') on a day, the soonest due
 * first, late ones marked; for sales, whether the stock on hand covers each line in turn.
 */
export function OrderBookPanel({ kind, token, entityId, today, onOpen, onClose }: {
  kind: Kind; token: string; entityId: string; today: string; onOpen: (orderId: string) => void; onClose: () => void;
}) {
  const { t } = useLocale();
  const [asOf, setAsOf] = useState(today);
  const [book, setBook] = useState<{ lines: OpenOrderLine[]; truncated: boolean } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!token || !entityId || !asOf) return;
    let current = true;
    setError('');
    listOpenLines(token, entityId, kind, asOf).then(
      (found) => { if (current) setBook(found); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadOpenLines'))); },
    );
    return () => { current = false; };
  }, [token, entityId, kind, asOf, t]);

  const sales = kind === 'ar';
  const late = book?.lines.filter((l) => (l.daysLate ?? 0) > 0).length ?? 0;
  return (
    <RecordDialog onClose={onClose}>
      <section className="panel" aria-labelledby="obook-title">
        <div className="topbar">
          <h2 id="obook-title">{t(`obook.${kind}.title`)}</h2>
          <div className="actions">
            <div className="inline-form">
              <label htmlFor="obook-as-of">{t('obook.asOf')}</label>
              <input id="obook-as-of" type="date" required value={asOf} onChange={(e) => setAsOf(e.target.value)} />
            </div>
          </div>
        </div>
        <p className="muted">{t(`obook.${kind}.intro`)}</p>
        {error && <p className="error" role="alert">{error}</p>}
        {book && book.lines.length === 0 && <p className="empty">{t(`obook.${kind}.none`)}</p>}
        {book && book.lines.length > 0 && (
          <>
            <p className="muted" role="status">{t('obook.summary', { n: book.lines.length, late })}</p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('obook.due')}</th><th>{t('obook.order')}</th><th>{t(`inv.${kind}.party`)}</th><th>{t('ord.item')}</th><th>{t('obook.warehouse')}</th>
                    <th className="number">{t('obook.ordered')}</th><th className="number">{t(`obook.${kind}.moved`)}</th>
                    <th className="number">{t(`obook.${kind}.remaining`)}</th><th className="number">{t('obook.value')}</th>
                    {sales && <th className="number">{t('obook.available')}</th>}
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {book.lines.map((l) => (
                    <tr key={`${l.orderId}-${l.lineNumber}`}>
                      <td className="nowrap"><bdi>{l.deliveryDate ?? '—'}</bdi></td>
                      <td><button type="button" className="link" onClick={() => onOpen(l.orderId)}><bdi>{l.orderNumber}</bdi></button></td>
                      <td>{l.partyName}</td>
                      <td><span className="account-code">{l.itemCode}</span> {l.itemName}</td>
                      <td>{l.warehouseCode ?? '—'}</td>
                      <td className="number">{quantity(l.ordered)}</td>
                      <td className="number">{quantity(l.moved)}</td>
                      <td className="number"><strong>{quantity(l.remaining)}</strong></td>
                      <td className="number nowrap">{formatAmount(l.remainingValue)} {l.currency}</td>
                      {sales && <td className="number">{quantity(l.available ?? '0')}</td>}
                      <td className="nowrap">
                        {(l.daysLate ?? 0) > 0 && (
                          <span className="state tone-danger">{l.daysLate === 1 ? t('obook.lateOne') : t('obook.lateMany', { n: l.daysLate! })}</span>
                        )}
                        {sales && l.covered === false && <> <span className="state tone-warning">{t('obook.short')}</span></>}
                        {sales && l.covered === true && <> <span className="state tone-success">{t('obook.covered')}</span></>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {book.truncated && <p className="muted">{t('obook.truncated')}</p>}
          </>
        )}
      </section>
    </RecordDialog>
  );
}
