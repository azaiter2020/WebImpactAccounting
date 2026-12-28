'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { bomDocument } from '../../../lib/bom-print';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { getBom, trimQuantity, type BomDetail } from '../../../lib/manufacturing';

/** A bill of materials as a recipe for the floor, with what to issue for a chosen quantity. Print it or save it as a PDF. */
export default function PrintBomPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [bomId, setBomId] = useState<string | null | undefined>(undefined);
  const [quantity, setQuantity] = useState('');
  const [bom, setBom] = useState<BomDetail | null>(null);
  const [company, setCompany] = useState<PrintSeller | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const params = new globalThis.URLSearchParams(globalThis.location.search);
    setBomId(params.get('id'));
    setQuantity(params.get('quantity') ?? '');
  }, []);

  useEffect(() => {
    if (!token || !entityId || !bomId) return;
    let current = true;
    Promise.all([getBom(token, entityId, bomId), loadSeller(token, entityId)])
      .then(([b, { seller }]) => { if (current) { setBom(b); setCompany(seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('bomprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, bomId, t]);

  const doc = bom && company ? bomDocument(bom, company, quantity, locale) : null;
  const heading = doc ? `${t('bomprint.title')} ${doc.code}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/manufacturing"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('bomprint.back')}</Link>
        {doc && (
          <label className="checkbox">
            {t('bomprint.forQuantity')}
            <input type="number" min="0" step="any" inputMode="decimal" value={quantity} placeholder={bom ? trimQuantity(bom.output_quantity) : undefined} onChange={(e) => setQuantity(e.target.value)} style={{ width: '8em' }} />
          </label>
        )}
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('bomprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {bomId === null && <p className="muted">{t('bomprint.notFound')}</p>}
      {bomId && !doc && !error && <p className="muted" role="status">{t('bomprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('bomprint.title')}</h1>
              <div className="invoice-muted"><bdi>{doc.code}</bdi> · {doc.name}</div>
            </div>
          </header>
          {doc.inactive && <p className="invoice-draft-note">{t('bomprint.inactive')}</p>}
          <dl className="receipt-facts">
            <dt>{t('bomprint.makes')}</dt><dd><strong><bdi dir="ltr">{doc.makes.quantity}</bdi> × <bdi>{doc.makes.item}</bdi></strong></dd>
            <dt>{t('bomprint.issueFor')}</dt><dd><bdi dir="ltr">{doc.forQuantity}</bdi></dd>
          </dl>
          <table className="invoice-lines">
            <thead>
              <tr>
                <th>#</th><th>{t('mf.material')}</th><th>{t('stk.colUnit')}</th>
                <th className="number">{t('bomprint.perBatch', { quantity: doc.makes.quantity })}</th><th className="number">{t('mf.bom.scrap')}</th>
                <th className="number">{t('bomprint.toIssue', { quantity: doc.forQuantity })}</th>
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l) => (
                <tr key={l.number}>
                  <td>{l.number}</td><td><bdi>{l.code}</bdi> {l.name}</td><td><bdi>{l.unit}</bdi></td>
                  <td className="number"><bdi dir="ltr">{l.quantity}</bdi></td><td className="number"><bdi dir="ltr">{l.scrap}</bdi></td>
                  <td className="number"><strong><bdi dir="ltr">{l.toIssue}</bdi></strong></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="invoice-muted">{t('bomprint.scrapNote')}</p>
        </article>
      )}
    </main>
  );
}
