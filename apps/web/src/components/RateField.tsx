'use client';

import { useEffect, useState } from 'react';
import type { RateField as Rate } from '../lib/ar-ap';
import { describeRateType } from '../lib/exchange-rates';
import { suggestRate, type SuggestedRate } from '../lib/journals';
import { useLocale } from './LocaleProvider';

/**
 * The exchange rate a document states (1 `currency` in `baseCurrency`). The
 * latest recorded rate on or before `date` is offered, never filled in: which
 * rate applies is the user's decision. Taking the offer keeps the recorded
 * rate's id, so the document names its source; editing the figure drops it.
 */
export function RateField({ id, token, currency, baseCurrency, date, value, onChange, required = false }: {
  id: string;
  token: string;
  currency: string;
  baseCurrency: string;
  date: string;
  value: Rate;
  onChange: (value: Rate) => void;
  required?: boolean;
}) {
  const [offer, setOffer] = useState<SuggestedRate | null>(null);
  const { locale, t } = useLocale();

  useEffect(() => {
    setOffer(null);
    if (!token || !currency || !baseCurrency || currency === baseCurrency || !date) return;
    let current = true;
    suggestRate(token, currency, baseCurrency, date).then((found) => { if (current) setOffer(found); }, () => { /* Only an offer. */ });
    return () => { current = false; };
  }, [token, currency, baseCurrency, date]);

  if (!currency || currency === baseCurrency) return null;
  const offered = offer ? String(offer.rate) : null;
  return (
    <div className="field">
      <label htmlFor={id}>{t('rf.label', { currency, base: baseCurrency })}</label>
      <input
        id={id}
        inputMode="decimal"
        required={required}
        placeholder={required ? '' : t('rf.approver')}
        value={value.rate}
        onChange={(e) => onChange({ ...value, rate: e.target.value })}
      />
      {offer && offered !== value.rate && (
        <span className="muted">
          {t(offer.inverseOf ? 'rf.recordedInverse' : 'rf.recorded', {
            rate: offered ?? '', type: describeRateType(offer.rateType, locale).toLowerCase(), date: offer.effectiveAt.slice(0, 10),
            currency, base: baseCurrency, inverse: offer.inverseOf?.toLocaleString('en-US', { maximumFractionDigits: 8 }) ?? '',
          })}{' '}
          <button
            className="link-button"
            type="button"
            onClick={() => onChange({ rate: offered!, rateId: offer.id ?? null, recordedRate: offered })}
          >
            {t('rf.useIt')}
          </button>
        </span>
      )}
      {value.rateId && offered === value.rate && <span className="muted">{t('rf.recordedNote', { type: offer ? describeRateType(offer.rateType, locale).toLowerCase() : '', date: offer?.effectiveAt.slice(0, 10) ?? '' })}</span>}
    </div>
  );
}
