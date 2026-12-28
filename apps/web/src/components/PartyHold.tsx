'use client';

import { useState } from 'react';
import { errorText } from '../lib/api-error';
import { heldReason, type Kind, type Party } from '../lib/ar-ap';
import { holdOf, setPartyHold, type PartyRecord } from '../lib/parties';
import { useLocale } from './LocaleProvider';

/**
 * A party's hold, under its form: a customer on sales hold gets no sales order and no posted
 * invoice; a supplier on payment hold is paid nothing. Shown to anyone editing the party,
 * changed by those allowed.
 */
export function PartyHold({ token, entityId, kind, record, canHold, onChanged }: {
  token: string; entityId: string; kind: Kind; record: PartyRecord; canHold: boolean; onChanged: (record: PartyRecord, text: string) => void;
}) {
  const { t, locale } = useLocale();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const name = locale === 'ar' && record.name_ar ? record.name_ar : record.name;
  const hold = holdOf(record, kind);

  async function change(on: boolean) {
    setBusy(true);
    setError('');
    try {
      const changed = await setPartyHold(token, entityId, kind, record.id, on, reason.trim());
      setReason('');
      onChanged(changed, t(on ? `hold.${kind}.done` : `hold.${kind}.lifted`, { name }));
    } catch (e) {
      setError(errorText(e, t, t('hold.failed')));
    } finally {
      setBusy(false);
    }
  }

  if (!hold.held && !canHold) return null;
  return (
    <section className="party-hold" aria-labelledby="hold-title">
      <h3 id="hold-title">{t(`hold.${kind}.title`)}</h3>
      <p className="muted">{t(`hold.${kind}.note`)}</p>
      {hold.held && (
        <p className="warning-text" role="note">
          {t(`hold.${kind}.since`, { date: (hold.at ?? '').slice(0, 10), name: hold.by ?? '', reason: hold.reason ?? '' })}
        </p>
      )}
      {canHold && (hold.held ? (
        <div className="actions">
          <button className="button secondary" type="button" disabled={busy} onClick={() => void change(false)}>{t('hold.lift')}</button>
        </div>
      ) : (
        <div className="inline-form">
          <label htmlFor="hold-reason">{t('hold.reason')}</label>
          <input id="hold-reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="button secondary" type="button" disabled={busy || !reason.trim()} onClick={() => void change(true)}>{t(`hold.${kind}.put`)}</button>
        </div>
      ))}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

/** Under a form's customer or supplier picker: says the chosen party is held, and what that refuses. */
export function PartyHoldNote({ party, kind }: { party: Party | undefined; kind: Kind }) {
  const { t } = useLocale();
  const reason = heldReason(party, kind);
  if (reason === null) return null;
  return <span className="warning-text" role="note">{t(`hold.${kind}.formWarn`, { reason })}</span>;
}
