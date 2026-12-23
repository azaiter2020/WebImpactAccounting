'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';
import { errorText } from '../lib/api-error';
import { listParties } from '../lib/ar-ap';
import { chooseDelivery, deliveryNote, deliveryNoteHref, getDeliveries, type OrderDeliveries } from '../lib/delivery-note';
import { loadSeller, type PrintParty, type PrintSeller } from '../lib/invoice-print';

/**
 * A delivery note: the goods that went out against a sales order on one day, for the customer
 * to sign on receipt. ?id= names the order, ?date= the day (the latest delivery when left out).
 */
export function DeliveryNoteScreen() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [query, setQuery] = useState<{ id: string | null; date: string | null } | undefined>(undefined);
  const [data, setData] = useState<OrderDeliveries | null>(null);
  const [company, setCompany] = useState<PrintSeller | null>(null);
  const [party, setParty] = useState<PrintParty | null>(null);
  const [partyName, setPartyName] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const read = () => {
      const q = new globalThis.URLSearchParams(globalThis.location.search);
      setQuery({ id: q.get('id'), date: q.get('date') });
    };
    read();
    globalThis.addEventListener('popstate', read);
    return () => globalThis.removeEventListener('popstate', read);
  }, []);
  const orderId = query?.id;

  useEffect(() => {
    if (!token || !entityId || !orderId) return;
    let current = true;
    (async () => {
      const [found, { seller }, customers] = await Promise.all([
        getDeliveries(token, entityId, orderId),
        loadSeller(token, entityId),
        listParties(token, entityId, 'ar') as Promise<PrintParty[]>,
      ]);
      if (!current) return;
      const customer = customers.find((c) => c.id === found.order.customerId) ?? null;
      setData(found);
      setCompany(seller);
      setParty(customer);
      setPartyName(customer?.name ?? '');
    })().catch((e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheOrder'))); });
    return () => { current = false; };
  }, [token, entityId, orderId, t]);

  const delivery = data ? chooseDelivery(data.deliveries, query?.date ?? null) : null;
  const doc = data && delivery && company ? deliveryNote(data, delivery, company, party, partyName, locale) : null;
  const heading = doc ? `${t('dnote.title')} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);
  const back = orderId ? `/ar/orders?id=${encodeURIComponent(orderId)}` : '/ar/orders';

  return (
    <div className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={back}><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('oprint.back')}</Link>
        {data && data.deliveries.length > 1 && (
          <nav className="inline-form" aria-label={t('dnote.days')}>
            <span className="muted">{t('dnote.days')}</span>
            {data.deliveries.map((d) => (
              <Link key={d.date} className={`button secondary${d.date === delivery?.date ? ' is-current' : ''}`} aria-current={d.date === delivery?.date ? 'page' : undefined}
                href={deliveryNoteHref(data.order.id, d.date)} onClick={() => setQuery({ id: data.order.id, date: d.date })}>
                <bdi>{d.date}</bdi>
              </Link>
            ))}
          </nav>
        )}
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {query?.id === null && <p className="muted">{t('oprint.notFound')}</p>}
      {orderId && !data && !error && <p className="muted" role="status">{t('print.loading')}</p>}
      {data && !delivery && <p className="muted" role="status">{t(query?.date ? 'dnote.noneOnDay' : 'dnote.none', { order: data.order.orderNumber, date: query?.date ?? '' })}</p>}

      {doc && (
        <article className="invoice-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t('dnote.title')}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t('dnote.to')}</div>
              <div className="invoice-buyer">{doc.party.name}</div>
              {doc.party.details.map((line) => <div key={line} className="invoice-muted"><bdi>{line}</bdi></div>)}
            </div>
            <dl className="invoice-facts">
              <dt>{t('dnote.date')}</dt><dd><bdi>{doc.date}</bdi></dd>
              <dt>{t('dnote.order')}</dt><dd><bdi>{doc.orderNumber}</bdi></dd>
              <dt>{t('dnote.orderDate')}</dt><dd><bdi>{doc.orderDate}</bdi></dd>
            </dl>
          </section>

          <table className="invoice-lines">
            <thead>
              <tr>
                <th>#</th><th>{t('print.description')}</th><th>{t('dnote.from')}</th><th>{t('dnote.unit')}</th>
                <th className="number">{t('dnote.ordered')}</th><th className="number">{t('dnote.delivered')}</th><th className="number">{t('dnote.toCome')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l) => (
                <tr key={l.number}>
                  <td>{l.number}</td><td>{l.description}</td><td>{l.from}</td><td><bdi>{l.unit}</bdi></td>
                  <td className="number">{l.ordered}</td><td className="number"><strong>{l.quantity}</strong></td><td className="number">{l.toCome}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <p className="invoice-muted invoice-base">{t('dnote.check')}</p>
          <div className="receipt-signatures">
            <div><span>{t('dnote.deliveredBy')}</span></div>
            <div><span>{t('dnote.receivedBy')}</span></div>
          </div>
        </article>
      )}
    </div>
  );
}
