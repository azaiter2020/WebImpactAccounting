'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { StepFacts } from '../../../components/StepFacts';
import { errorText } from '../../../lib/api-error';
import { checklistDocument } from '../../../lib/checklist-print';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { fetchChecklist, listPeriods, type Checklist, type Period } from '../../../lib/periods';

/** A period's close checklist as a sign-off sheet for the close file. Print it or save it as a PDF. */
export default function PrintChecklistPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [id, setId] = useState<string | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ checklist: Checklist; period: Period | null; company: PrintSeller } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setId(new globalThis.URLSearchParams(globalThis.location.search).get('id') || null); }, []);

  useEffect(() => {
    if (!token || !entityId || !id) return;
    let current = true;
    // The period's dates only head the sheet: it still prints without them.
    Promise.all([fetchChecklist(token, id), listPeriods(token, entityId).catch(() => [] as Period[]), loadSeller(token, entityId)])
      .then(([checklist, periods, { seller }]) => {
        if (current) setLoaded({ checklist, period: periods.find((p) => p.id === id) ?? null, company: seller });
      })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('chk.err.load'))); });
    return () => { current = false; };
  }, [token, entityId, id, t]);

  const doc = loaded ? checklistDocument(loaded.checklist, loaded.period, loaded.company, locale) : null;
  const steps = new Map((loaded?.checklist.steps ?? []).map((s) => [s.code, s]));
  const heading = doc ? [t('chkprint.title'), doc.period, doc.fiscalYear].filter(Boolean).join(' ') : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/periods"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('chkprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('valprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {id === null && <p className="muted">{t('chkprint.notFound')}</p>}
      {id && !doc && !error && <p className="muted" role="status">{t('chkprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('chkprint.title')}</h1>
              {doc.range && <div className="invoice-muted">{t('rep.from')} <bdi dir="ltr">{doc.range.from}</bdi> {t('rep.to')} <bdi dir="ltr">{doc.range.to}</bdi></div>}
            </div>
          </header>
          <dl className="invoice-facts">
            {doc.period && <div><dt>{t('chkprint.period')}</dt><dd><bdi>{doc.period}</bdi></dd></div>}
            {doc.fiscalYear && <div><dt>{t('chkprint.year')}</dt><dd>{doc.fiscalYear}</dd></div>}
            <div><dt>{t('chkprint.state')}</dt><dd>{doc.state}</dd></div>
            <div><dt>{t('chkprint.progress')}</dt><dd>{doc.progress}</dd></div>
          </dl>
          {!doc.complete && <p className="invoice-draft-note">{t('chkprint.incomplete')}</p>}
          <table className="invoice-lines">
            <thead>
              <tr>
                <th>{t('chkprint.step')}</th><th>{t('chkprint.status')}</th><th>{t('chkprint.note')}</th>
                <th>{t('chkprint.by')}</th><th>{t('chkprint.on')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.rows.map((r) => (
                <tr key={r.key}>
                  <td>{r.number}. {r.title}{r.automatic && <div className="invoice-muted">{t('chkprint.auto')}</div>}
                    {steps.get(r.key) && <StepFacts step={steps.get(r.key)!} links={false} />}
                  </td>
                  <td className="nowrap">{r.status === 'PENDING' ? r.statusText : <strong>{r.statusText}</strong>}</td>
                  <td>{r.note}</td>
                  <td><bdi>{r.by}</bdi></td>
                  <td className="nowrap"><bdi dir="ltr">{r.on}</bdi></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="receipt-signatures">
            {doc.signatures.map((key) => <div key={key}><span>{t(key)}</span></div>)}
          </div>
        </article>
      )}
    </main>
  );
}
