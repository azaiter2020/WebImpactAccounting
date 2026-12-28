'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../../components/LocaleProvider';
import { useSession } from '../../../../components/SessionProvider';
import { errorText } from '../../../../lib/api-error';
import { loadSeller, type PrintSeller } from '../../../../lib/invoice-print';
import { priceListDocument, type PriceListLine } from '../../../../lib/price-list-print';
import { getPriceList, type PriceListDetail } from '../../../../lib/price-lists';
import { localToday } from '../../../../lib/periods';

/** A price list to hand to customers: the prices on a day and the changes already set. Print it or save it as a PDF. */
export default function PrintPriceListPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [query, setQuery] = useState<{ id: string | null; date: string } | undefined>(undefined);
  const [list, setList] = useState<PriceListDetail | null>(null);
  const [company, setCompany] = useState<PrintSeller | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const params = new globalThis.URLSearchParams(globalThis.location.search);
    setQuery({ id: params.get('id'), date: params.get('date') || localToday(new Date()) });
  }, []);

  useEffect(() => {
    if (!token || !entityId || !query?.id) return;
    let current = true;
    Promise.all([getPriceList(token, entityId, query.id, query.date), loadSeller(token, entityId)])
      .then(([l, { seller }]) => { if (current) { setList(l); setCompany(seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('plprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, query, t]);

  const doc = list && company ? priceListDocument(list, company, locale) : null;
  const heading = doc ? `${t('plprint.title')} ${doc.code}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  const table = (lines: PriceListLine[], withFrom: boolean) => (
    <table className="invoice-lines">
      <thead>
        <tr>
          <th>{t('plprint.item')}</th><th>{t('print.description')}</th><th>{t('plprint.unit')}</th>
          {withFrom && <th>{t('plprint.from')}</th>}<th className="number">{t('plprint.price', { currency: doc?.currency ?? '' })}</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={`${l.item}-${l.from}`}>
            <td className="nowrap"><bdi>{l.item}</bdi></td><td>{l.name}</td><td>{l.unit && <bdi>{l.unit}</bdi>}</td>
            {withFrom && <td className="nowrap"><bdi dir="ltr">{l.from}</bdi></td>}<td className="number"><bdi dir="ltr">{l.price}</bdi></td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/ar/price-lists"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('plprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('plprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {query && !query.id && <p className="muted">{t('plprint.notFound')}</p>}
      {query?.id && !doc && !error && <p className="muted" role="status">{t('plprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('plprint.title')}</h1>
              <div className="invoice-muted"><bdi>{doc.code}</bdi> · {doc.name}</div>
            </div>
          </header>
          {doc.inactive && <p className="invoice-draft-note">{t('plprint.inactive')}</p>}
          <dl className="invoice-facts">
            <dt>{t('plprint.on')}</dt><dd><bdi dir="ltr">{doc.date}</bdi></dd>
            <dt>{t('print.currency')}</dt><dd>{doc.currency}</dd>
          </dl>
          {doc.current.length > 0 ? table(doc.current, false) : <p className="invoice-muted">{t('plprint.empty')}</p>}
          {doc.upcoming.length > 0 && (
            <>
              <h2 className="invoice-label">{t('plprint.upcoming')}</h2>
              {table(doc.upcoming, true)}
            </>
          )}
        </article>
      )}
    </main>
  );
}
