'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { getMovement, type MovementDetail } from '../../../lib/inventory';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { movementDocument } from '../../../lib/movement-print';

/** A goods received / issue voucher or transfer note for one stock movement: print it or save it as a PDF. */
export default function PrintMovementPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [movementId, setMovementId] = useState<string | null | undefined>(undefined);
  const [movement, setMovement] = useState<MovementDetail | null>(null);
  const [company, setCompany] = useState<{ seller: PrintSeller; baseCurrency: string | null } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setMovementId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !movementId) return;
    let current = true;
    Promise.all([getMovement(token, entityId, movementId), loadSeller(token, entityId)])
      .then(([m, seller]) => { if (current) { setMovement(m); setCompany(seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('mvprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, movementId, t]);

  const doc = movement && company ? movementDocument(movement, company.seller, company.baseCurrency, locale) : null;
  const heading = doc ? `${t(doc.title)} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/inventory"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('mvprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {movementId === null && <p className="muted">{t('mvprint.notFound')}</p>}
      {movementId && !doc && !error && <p className="muted" role="status">{t('mvprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet receipt-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t(doc.title)}</h1>
              <div className="invoice-muted"><bdi>{doc.number}</bdi> · <bdi>{doc.date}</bdi></div>
            </div>
          </header>

          <dl className="receipt-facts">
            <dt>{t('mvprint.kind')}</dt><dd>{doc.type}</dd>
            {doc.from && <><dt>{t('stk.mv.from')}</dt><dd><strong><bdi>{doc.from}</bdi></strong></dd></>}
            {doc.to && <><dt>{t('stk.mv.to')}</dt><dd><strong><bdi>{doc.to}</bdi></strong></dd></>}
            {doc.order && <><dt>{t('mvprint.order')}</dt><dd><bdi>{doc.order}</bdi></dd></>}
            {doc.invoice && <><dt>{t('mvprint.invoice')}</dt><dd><bdi>{doc.invoice}</bdi></dd></>}
            {doc.customer && <><dt>{t('stk.mv.issueTo')}</dt><dd><bdi>{doc.customer}</bdi></dd></>}
            {doc.journal && <><dt>{t('mvprint.journal')}</dt><dd><bdi>{doc.journal}</bdi></dd></>}
            <dt>{t('mvprint.recordedBy')}</dt><dd>{doc.recordedBy && <><bdi>{doc.recordedBy}</bdi> · </>}<bdi>{doc.recordedOn}</bdi></dd>
          </dl>

          <table className="invoice-lines">
            <thead>
              <tr>
                <th>{t('stk.mv.item')}</th><th>{t('stcprint.unit')}</th><th className="number">{t('stk.mv.quantity')}</th>
                {doc.change !== null && <th className="number">{t('mvprint.change')}</th>}
                <th className="number">{t('stk.mv.unitCost')}</th><th className="number">{t('mvprint.value')}</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><bdi>{doc.item}</bdi></td><td>{doc.unit}</td><td className="number"><bdi dir="ltr">{doc.quantity}</bdi></td>
                {doc.change !== null && <td className="number"><bdi dir="ltr">{doc.change}</bdi></td>}
                <td className="number"><bdi dir="ltr">{doc.unitCost}</bdi></td><td className="number"><bdi dir="ltr">{doc.value} {doc.currency}</bdi></td>
              </tr>
            </tbody>
          </table>

          <div className="receipt-signatures">
            <div><span>{t(doc.signatures[0])}</span></div>
            <div><span>{t(doc.signatures[1])}</span></div>
          </div>
        </article>
      )}
    </main>
  );
}
