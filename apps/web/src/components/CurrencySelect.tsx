'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { listCurrencies, type Currency } from '../lib/currencies';
import { listEntities } from '../lib/session';
import { useSession } from './SessionProvider';

/**
 * A form field choosing one of the currencies the company uses (the server takes
 * no other), starting on the entity's base currency. Uncontrolled: read it from
 * the form by `name`.
 */
export function CurrencySelect({ id, name = 'currency', label = 'Currency' }: { id: string; name?: string; label?: string }) {
  const { token, entityId } = useSession();
  const [currencies, setCurrencies] = useState<Currency[] | null>(null);
  const [base, setBase] = useState('');

  useEffect(() => {
    if (!token) return;
    let current = true;
    listCurrencies(token).then((list) => { if (current) setCurrencies(list); }, () => { if (current) setCurrencies([]); });
    if (entityId) {
      listEntities(token).then(
        (entities) => { if (current) setBase(entities.find((e) => e.id === entityId)?.baseCurrency ?? ''); },
        () => { /* Then the first currency. */ },
      );
    }
    return () => { current = false; };
  }, [token, entityId]);

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {/* Keyed on the base currency so the default applies once it is known. */}
      <select id={id} name={name} key={base} defaultValue={base || undefined} required disabled={!currencies}>
        {!currencies && <option value="">Loading…</option>}
        {currencies?.map((c) => <option key={c.code} value={c.code}>{c.code} {c.nameEn}</option>)}
      </select>
      <span className="muted">Only the company&apos;s currencies: <Link href="/currencies">choose more</Link>.</span>
    </div>
  );
}
