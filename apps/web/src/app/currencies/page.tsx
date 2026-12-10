'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { SessionNotice } from '../../components/SessionNotice';
import { can } from '../../lib/access';
import { arrangeCatalogue, listCatalogue, lockedReason, setCurrencyUse, type Currency } from '../../lib/currencies';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

export default function CurrenciesPage() {
  const { token, access } = useSession();
  const manage = can(access, 'manageCurrencies');
  const [catalogue, setCatalogue] = useState<Currency[] | null>(null);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!token) return;
    let current = true;
    listCatalogue(token).then(
      (loaded) => { if (current) setCatalogue(loaded); },
      (e: unknown) => { if (current) setError(message(e, 'Unable to load the currencies')); },
    );
    return () => { current = false; };
  }, [token]);

  async function choose(currency: Currency, enabled: boolean) {
    setBusy(currency.code);
    setError('');
    setNotice('');
    try {
      const saved = await setCurrencyUse(token, currency.code, enabled);
      setCatalogue((list) => (list ?? []).map((c) => (c.code === saved.code ? saved : c)));
      setNotice(enabled
        ? `${saved.code} is now one of this company's currencies: journals and rates can use it.`
        : `${saved.code} is no longer offered for new journals and rates. What was recorded in it stays.`);
    } catch (e) {
      setError(message(e, `Unable to change ${currency.code}`));
    } finally {
      setBusy(null);
    }
  }

  const shown = catalogue ? arrangeCatalogue(catalogue, search) : null;
  const inUse = catalogue?.filter((c) => c.enabled).length ?? 0;

  return (
    <div className="shell">
      <Sidebar active="currencies" />
      <main className="main">
        <PageHeader screen="currencies" title="Currencies" subtitle="The currencies this company trades in, chosen from the platform's catalogue." />

        <SessionNotice needsEntity={false} />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        <section className="panel">
          <h2>This company&apos;s currencies</h2>
          <p className="muted">
            Journals and <Link href="/exchange-rates">exchange rates</Link> take only the currencies this company uses.
            {' '}The base currency of each legal entity is always in use, and so is a currency an active account takes only or a cash account is in. Stopping a currency hides it from new entries;
            {' '}what was recorded in it stays. The list of currencies itself is kept by the platform for every company.
          </p>
          <div className="inline-form">
            <label htmlFor="cur-search">Find</label>
            <input id="cur-search" type="search" placeholder="Code or name" value={search} onChange={(e) => setSearch(e.target.value)} />
            {catalogue && <span className="muted">{inUse} in use of {catalogue.length}</span>}
          </div>
          {token && !catalogue && !error && <p className="empty">Loading the currencies…</p>}
          {shown && shown.length === 0 && <p className="empty">No currency matches.</p>}
          {shown && shown.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Code</th><th>Name</th><th>Symbol</th><th className="number">Decimals</th><th>In use</th></tr>
                </thead>
                <tbody>
                  {shown.map((c) => {
                    const locked = lockedReason(c);
                    return (
                      <tr key={c.code}>
                        <td><strong>{c.code}</strong></td>
                        <td>{c.nameEn}{c.nameAr && <span className="muted" lang="ar" dir="rtl"> {c.nameAr}</span>}</td>
                        <td>{c.symbol ?? ''}</td>
                        <td className="number">{c.minorUnits}</td>
                        <td>
                          {manage && !locked ? (
                            <label>
                              <input
                                type="checkbox"
                                checked={c.enabled}
                                disabled={busy !== null}
                                aria-label={`${c.code} in use`}
                                onChange={(e) => void choose(c, e.target.checked)}
                              />
                              {' '}{busy === c.code ? 'Saving…' : c.enabled ? 'In use' : 'Not used'}
                            </label>
                          ) : (
                            <span>
                              {c.enabled ? 'In use' : 'Not used'}
                              {locked && <span className="status" title={locked}>{c.entityCurrency ? 'Entity currency' : c.restrictedAccounts > 0 ? 'Used by accounts' : 'Used by cash accounts'}</span>}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
