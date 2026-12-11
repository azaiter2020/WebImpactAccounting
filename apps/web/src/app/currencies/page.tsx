'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { SessionNotice } from '../../components/SessionNotice';
import { can } from '../../lib/access';
import { arrangeCatalogue, listCatalogue, lockedReason, setCurrencyUse, type Currency } from '../../lib/currencies';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

export default function CurrenciesPage() {
  const { token, access } = useSession();
  const { locale, t } = useLocale();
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
      (e: unknown) => { if (current) setError(message(e, t('cur.err.load'))); },
    );
    return () => { current = false; };
  }, [token, t]);

  async function choose(currency: Currency, enabled: boolean) {
    setBusy(currency.code);
    setError('');
    setNotice('');
    try {
      const saved = await setCurrencyUse(token, currency.code, enabled);
      setCatalogue((list) => (list ?? []).map((c) => (c.code === saved.code ? saved : c)));
      setNotice(enabled
        ? t('cur.enabled', { code: saved.code })
        : t('cur.disabled', { code: saved.code }));
    } catch (e) {
      setError(message(e, t('cur.err.change', { code: currency.code })));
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
        <PageHeader screen="currencies" title="Currencies" />

        <SessionNotice needsEntity={false} />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        <section className="panel">
          <h2>{t('cur.title')}</h2>
          <p className="muted">
            {t('cur.explainBefore')}{locale === 'en' ? ' ' : ''}<Link href="/exchange-rates">{t('cur.explainLink')}</Link> {t('cur.explainAfter')}
          </p>
          <div className="inline-form">
            <label htmlFor="cur-search">{t('cur.find')}</label>
            <input id="cur-search" type="search" placeholder={t('cur.findHint')} value={search} onChange={(e) => setSearch(e.target.value)} />
            {catalogue && <span className="muted">{t('cur.inUseOf', { n: inUse, total: catalogue.length })}</span>}
          </div>
          {token && !catalogue && !error && <p className="empty">{t('cur.loading')}</p>}
          {shown && shown.length === 0 && <p className="empty">{t('cur.noMatch')}</p>}
          {shown && shown.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>{t('cur.col.code')}</th><th>{t('cur.col.name')}</th><th>{t('cur.col.symbol')}</th><th className="number">{t('cur.col.decimals')}</th><th>{t('cur.col.inUse')}</th></tr>
                </thead>
                <tbody>
                  {shown.map((c) => {
                    const locked = lockedReason(c, locale);
                    return (
                      <tr key={c.code}>
                        <td><strong>{c.code}</strong></td>
                        <td>{locale === 'ar' && c.nameAr ? <>{c.nameAr} <span className="muted" lang="en" dir="ltr">{c.nameEn}</span></> : <>{c.nameEn}{c.nameAr && <span className="muted" lang="ar" dir="rtl"> {c.nameAr}</span>}</>}</td>
                        <td>{c.symbol ?? ''}</td>
                        <td className="number">{c.minorUnits}</td>
                        <td>
                          {manage && !locked ? (
                            <label>
                              <input
                                type="checkbox"
                                checked={c.enabled}
                                disabled={busy !== null}
                                aria-label={t('cur.inUseLabel', { code: c.code })}
                                onChange={(e) => void choose(c, e.target.checked)}
                              />
                              {' '}{busy === c.code ? t('cur.saving') : c.enabled ? t('cur.inUse') : t('cur.notUsed')}
                            </label>
                          ) : (
                            <span>
                              {c.enabled ? t('cur.inUse') : t('cur.notUsed')}
                              {locked && <span className="status" title={locked}>{c.entityCurrency ? t('cur.tag.entity') : c.restrictedAccounts > 0 ? t('cur.tag.accounts') : t('cur.tag.cash')}</span>}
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
