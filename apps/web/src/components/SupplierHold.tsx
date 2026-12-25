'use client';

import { useState } from 'react';
import { errorText } from '../lib/api-error';
import { setPaymentHold, type PartyRecord } from '../lib/parties';
import { useLocale } from './LocaleProvider';

/**
 * A supplier's payment hold: shown to anyone editing the supplier, changed by those allowed.
 * While held, no payment is made to the supplier and payment runs leave its invoices out.
 */
export function SupplierHold({ token, entityId, record, canHold, onChanged }: {
  token: string; entityId: string; record: PartyRecord; canHold: boolean; onChanged: (record: PartyRecord, text: string) => void;
}) {
  const { t, locale } = useLocale();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const name = locale === 'ar' && record.name_ar ? record.name_ar : record.name;

  async function change(hold: boolean) {
    setBusy(true);
    setError('');
    try {
      const changed = await setPaymentHold(token, entityId, record.id, hold, reason.trim());
      setReason('');
      onChanged(changed, t(hold ? 'hold.done' : 'hold.lifted', { name }));
    } catch (e) {
      setError(errorText(e, t, t('hold.failed')));
    } finally {
      setBusy(false);
    }
  }

  if (!record.payment_hold && !canHold) return null;
  return (
    <section className="supplier-hold" aria-labelledby="hold-title">
      <h3 id="hold-title">{t('hold.title')}</h3>
      <p className="muted">{t('hold.note')}</p>
      {record.payment_hold ? (
        <p className="warning-text" role="note">
          {t('hold.since', { date: (record.payment_hold_at ?? '').slice(0, 10), name: record.payment_hold_by_name ?? '', reason: record.payment_hold_reason ?? '' })}
        </p>
      ) : null}
      {canHold && (record.payment_hold ? (
        <div className="actions">
          <button className="button secondary" type="button" disabled={busy} onClick={() => void change(false)}>{t('hold.lift')}</button>
        </div>
      ) : (
        <div className="inline-form">
          <label htmlFor="hold-reason">{t('hold.reason')}</label>
          <input id="hold-reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="button secondary" type="button" disabled={busy || !reason.trim()} onClick={() => void change(true)}>{t('hold.put')}</button>
        </div>
      ))}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
