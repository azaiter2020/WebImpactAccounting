'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';
import { errorText } from '../lib/api-error';
import { cashAccountActivity, movementIn, movementParty, paymentMethodLabel, type CashAccount, type CashAccountActivity as Activity, type CashMovement } from '../lib/ar-ap';
import { formatAmount } from '../lib/amounts';
import { receiptPrintHref } from '../lib/receipt-print';
import { RecordDialog } from './RecordDialog';

const incoming = (e: CashMovement) => movementIn(e.kind);
/** A receipt or payment opens its voucher; a transfer, bank entry or refund, its journal. */
const movementHref = (e: CashMovement) => (e.kind === 'receipt' || e.kind === 'payment'
  ? receiptPrintHref(e.id, e.kind === 'receipt' ? 'ar' : 'ap')
  : `/journals?id=${encodeURIComponent(e.journalId ?? '')}`);

/**
 * What went through one cash or bank account: receipts taken into it, payments
 * made from it (salaries and assets too) and transfers to and from the company's other accounts, in its currency. Other journals entered straight to its
 * ledger account are not tied to a cash account, so they are not here.
 */
export function CashAccountActivity({ account, onClose }: { account: CashAccount; onClose: () => void }) {
  const { token, entityId } = useSession();
  const { t, locale } = useLocale();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [activity, setActivity] = useState<Activity | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!token || !entityId) return;
    if (from && to && from > to) { setError(t('cashact.reversed')); return; }
    let current = true;
    cashAccountActivity(token, entityId, account.id, { from: from || undefined, to: to || undefined }).then(
      (data) => { if (current) { setActivity(data); setError(''); } },
      (e) => { if (current) setError(errorText(e, t, t('cashact.failed'))); },
    );
    return () => { current = false; };
  }, [token, entityId, account.id, from, to, t]);

  const money = (value: string) => `${formatAmount(value)} ${account.currency}`;
  return (
    <RecordDialog onClose={onClose}>
      <div className="cash-activity" role="region" aria-labelledby="cash-activity-title">
        <div className="panel-head">
          <h3 id="cash-activity-title">{t('cashact.title', { code: account.code, name: account.name })}</h3>
        </div>
        <p className="muted">{t('cashact.intro')}</p>
        <div className="inline-form">
          <label htmlFor="cash-activity-from">{t('cashact.from')}</label>
          <input id="cash-activity-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <label htmlFor="cash-activity-to">{t('cashact.to')}</label>
          <input id="cash-activity-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {activity && !error && (
          <>
            <div className="table-wrap">
              <table>
                <tbody>
                  {activity.from && <tr><th scope="row">{t('cashact.broughtForward', { date: activity.from })}</th><td className="number">{money(activity.broughtForward)}</td></tr>}
                  <tr><th scope="row">{t('cashact.in')}</th><td className="number">{money(activity.totalIn)}</td></tr>
                  <tr><th scope="row">{t('cashact.out')}</th><td className="number">{money(activity.totalOut)}</td></tr>
                  <tr><th scope="row">{activity.to ? t('cashact.closingOn', { date: activity.to }) : t('cashact.closing')}</th><td className="number"><strong>{money(activity.closing)}</strong></td></tr>
                </tbody>
              </table>
            </div>
            {activity.entries.length === 0 ? <p className="empty">{t('cashact.none')}</p> : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t('cashact.col.date')}</th><th>{t('cashact.col.number')}</th><th>{t('cashact.col.party')}</th>
                      <th>{t('cashact.col.method')}</th><th>{t('cashact.col.reference')}</th>
                      <th className="number">{t('cashact.in')}</th><th className="number">{t('cashact.out')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activity.entries.map((e) => (
                      <tr key={`${e.kind}-${e.id}`}>
                        <td className="nowrap">{e.date}</td>
                        <td className="nowrap"><Link href={movementHref(e)}>{e.number}</Link></td>
                        <td>{movementParty(e, t)}</td>
                        <td>{e.paymentMethod === 'TRANSFER' ? t('cashact.transfer') : e.paymentMethod === 'BANK' ? t('cashact.bankEntry')
                          : e.paymentMethod === 'REFUND' ? t('cashact.refund') : e.paymentMethod === 'BOUNCE' ? t('cashact.bounce') : e.paymentMethod === 'VOID' ? t('cashact.void') : e.paymentMethod === 'CLAIM' ? t('cashact.claim') : e.paymentMethod === 'ADVANCE' ? t('cashact.advance') : e.paymentMethod === 'ADVANCE_RETURN' ? t('cashact.advanceBack')
                          : e.paymentMethod === 'PAYROLL' ? t('cashact.payroll') : e.paymentMethod === 'REMITTANCE' ? t('cashact.remittance') : e.paymentMethod === 'ASSET' ? t('cashact.asset') : paymentMethodLabel(e.paymentMethod, locale)}</td>
                        <td>{e.reference ?? ''}</td>
                        <td className="number">{incoming(e) ? formatAmount(e.amount) : ''}</td>
                        <td className="number">{incoming(e) ? '' : formatAmount(e.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {activity.more && <p className="muted">{t('cashact.more', { shown: activity.entries.length, count: activity.count })}</p>}
          </>
        )}
      </div>
    </RecordDialog>
  );
}
