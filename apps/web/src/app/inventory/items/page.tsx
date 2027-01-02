'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { listAccounts, type Account } from '../../../lib/fx-revaluation';
import type { Item } from '../../../lib/inventory';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { listCategories, type ItemCategory } from '../../../lib/item-categories';
import { itemListDocument, itemListHref, listItems } from '../../../lib/item-list-print';
import { localToday } from '../../../lib/periods';

/** The entity's items as a master list, by code, on a landscape page. */
export default function PrintItemListPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [all, setAll] = useState<boolean | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ items: Item[]; categories: ItemCategory[]; accounts: Account[]; company: PrintSeller; asOf: string } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setAll(new globalThis.URLSearchParams(globalThis.location.search).get('all') === '1'); }, []);

  useEffect(() => {
    if (!token || !entityId || all === undefined) return;
    let current = true;
    // Categories and account names only label the rows: the list still prints without them.
    Promise.all([listItems(token, entityId), listCategories(token, entityId).catch(() => []), listAccounts(token, entityId).catch(() => []), loadSeller(token, entityId)])
      .then(([items, categories, accounts, { seller }]) => {
        if (current) setLoaded({ items, categories, accounts, company: seller, asOf: localToday(new Date()) });
      })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('itlprint.failed'))); });
    return () => { current = false; };
  }, [token, entityId, all, t]);

  const doc = loaded && all !== undefined ? itemListDocument(loaded.items, loaded.categories, loaded.accounts, loaded.company, loaded.asOf, all, locale) : null;
  const heading = doc ? `${t('itlprint.title')} ${doc.asOf}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page landscape-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/inventory"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('itlprint.back')}</Link>
        <label className="checkbox">
          <input type="checkbox" checked={all === true} disabled={all === undefined} onChange={(e) => {
            setAll(e.target.checked);
            globalThis.history.replaceState(null, '', itemListHref(e.target.checked));
          }} /> {t('itlprint.includeInactive')}
        </label>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('valprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {!doc && !error && <p className="muted" role="status">{t('itlprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet landscape-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('itlprint.title')}</h1>
              <div className="invoice-muted">{t('uaprint.asOf')} <bdi dir="ltr">{doc.asOf}</bdi> · {t(doc.all ? 'itlprint.all' : 'itlprint.activeOnly')}</div>
            </div>
          </header>
          {doc.rows.length === 0 ? <p className="invoice-muted">{t('stk.emptyTitle')}</p> : (
            <table className="invoice-lines">
              <thead>
                <tr>
                  <th>{t('stk.colCode')}</th><th>{t('stk.name')}</th><th>{t('icat.category')}</th><th>{t('stk.colType')}</th><th>{t('stk.colUnit')}</th>
                  <th>{t('stk.colValuation')}</th><th className="number">{t('stk.standardCost')}</th><th>{t('dacc.inventoryAccountId')}</th>
                  {doc.all && <th>{t('stk.colStatus')}</th>}
                </tr>
              </thead>
              <tbody>
                {doc.rows.map((r) => (
                  <tr key={r.key}>
                    <td className="nowrap"><bdi>{r.code}</bdi></td>
                    <td><bdi>{r.name}</bdi>{r.otherName && <div className="invoice-muted"><bdi>{r.otherName}</bdi></div>}</td>
                    <td><bdi>{r.category}</bdi></td><td>{r.type}</td><td><bdi>{r.unit}</bdi></td><td>{r.valuation}</td>
                    <td className="number"><bdi dir="ltr">{r.standardCost}</bdi></td><td>{r.missingAccount ? <strong>{t('stk.ia.notSet')}</strong> : <bdi>{r.account}</bdi>}</td>
                    {doc.all && <td>{r.active ? t('stk.active') : <strong>{t('stk.inactive')}</strong>}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <dl className="invoice-totals">
            <dt>{t('itlprint.count')}</dt><dd>{doc.rows.length}</dd>
            {doc.all && <><dt>{t('itlprint.inactive')}</dt><dd>{doc.inactive}</dd></>}
            <dt>{t('itlprint.noAccount')}</dt><dd>{doc.noAccount}</dd>
          </dl>
        </article>
      )}
    </main>
  );
}
