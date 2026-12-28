'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';
import { errorText } from '../lib/api-error';
import { listParties, type Kind } from '../lib/ar-ap';
import { chooseDelivery, deliveryNote, deliveryNoteHref, getDeliveries, type OrderDeliveries } from '../lib/delivery-note';
import { loadSeller, type PrintParty, type PrintSeller } from '../lib/invoice-print';

/** The words of each kind of note. */
const WORDS = {
  ar: {
    title: 'dnote.title', party: 'dnote.to', date: 'dnote.date', place: 'dnote.from', moved: 'dnote.delivered', check: 'dnote.check',
    sign1: 'dnote.deliveredBy', sign2: 'dnote.receivedBy', none: 'dnote.none', noneOnDay: 'dnote.noneOnDay', days: 'dnote.days',
  },
  ap: {
    title: 'grn.title', party: 'grn.from', date: 'grn.date', place: 'grn.into', moved: 'grn.received', check: 'grn.check',
    sign1: 'grn.deliveredBy', sign2: 'grn.receivedBy', none: 'grn.none', noneOnDay: 'grn.noneOnDay', days: 'grn.days',
  },
} as const;

/**
 * What moved against an order on one day, to sign: a delivery note for a sales order ('ar', goods out to
 * the customer) or a goods received note for a purchase order ('ap', goods in from the supplier).
 * ?id= names the order, ?date= the day (the latest when left out).
 */
export function DeliveryNoteScreen({ kind }: { kind: Kind }) {
  const w = WORDS[kind];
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
        getDeliveries(token, entityId, kind, orderId),
        loadSeller(token, entityId),
        listParties(token, entityId, kind) as Promise<PrintParty[]>,
      ]);
      if (!current) return;
      const customer = customers.find((c) => c.id === found.order.partyId) ?? null;
      setData(found);
      setCompany(seller);
      setParty(customer);
      setPartyName(customer?.name ?? '');
    })().catch((e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheOrder'))); });
    return () => { current = false; };
  }, [token, entityId, kind, orderId, t]);

  const delivery = data ? chooseDelivery(data.deliveries, query?.date ?? null) : null;
  const doc = data && delivery && company ? deliveryNote(data, delivery, company, party, partyName, locale) : null;
  const heading = doc ? `${t(w.title)} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);
  const back = orderId ? `/${kind}/orders?id=${encodeURIComponent(orderId)}` : `/${kind}/orders`;

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={back}><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('oprint.back')}</Link>
        {data && data.deliveries.length > 1 && (
          <nav className="inline-form" aria-label={t(w.days)}>
            <span className="muted">{t(w.days)}</span>
            {data.deliveries.map((d) => (
              <Link key={d.date} className={`button secondary${d.date === delivery?.date ? ' is-current' : ''}`} aria-current={d.date === delivery?.date ? 'page' : undefined}
                href={deliveryNoteHref(kind, data.order.id, d.date)} onClick={() => setQuery({ id: data.order.id, date: d.date })}>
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
      {data && !delivery && <p className="muted" role="status">{t(query?.date ? w.noneOnDay : w.none, { order: data.order.orderNumber, date: query?.date ?? '' })}</p>}

      {doc && (
        <article className="invoice-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t(w.title)}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t(w.party)}</div>
              <div className="invoice-buyer">{doc.party.name}</div>
              {doc.party.details.map((line) => <div key={line} className="invoice-muted"><bdi>{line}</bdi></div>)}
            </div>
            <dl className="invoice-facts">
              <dt>{t(w.date)}</dt><dd><bdi>{doc.date}</bdi></dd>
              <dt>{t('dnote.order')}</dt><dd><bdi>{doc.orderNumber}</bdi></dd>
              <dt>{t('dnote.orderDate')}</dt><dd><bdi>{doc.orderDate}</bdi></dd>
            </dl>
          </section>

          <table className="invoice-lines">
            <thead>
              <tr>
                <th>#</th><th>{t('print.description')}</th><th>{t(w.place)}</th><th>{t('dnote.unit')}</th>
                <th className="number">{t('dnote.ordered')}</th><th className="number">{t(w.moved)}</th><th className="number">{t('dnote.toCome')}</th>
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

          <p className="invoice-muted invoice-base">{t(w.check)}</p>
          <div className="receipt-signatures">
            <div><span>{t(w.sign1)}</span></div>
            <div><span>{t(w.sign2)}</span></div>
          </div>
        </article>
      )}
    </main>
  );
}
