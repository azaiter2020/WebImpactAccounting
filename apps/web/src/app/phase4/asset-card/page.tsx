'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { assetCardDocument } from '../../../lib/asset-card-print';
import { getAsset, listImpairments, listPlacements, type AssetDetail, type AssetPlacement, type Impairment } from '../../../lib/assets';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { localToday } from '../../../lib/periods';

type Loaded = { asset: AssetDetail; impairments: Impairment[]; placements: AssetPlacement[]; seller: PrintSeller; currency: string | null; today: string };

/** A fixed asset's card, its register entry with every month's depreciation: print it or save it as a PDF. */
export default function PrintAssetCardPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [assetId, setAssetId] = useState<string | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setAssetId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !assetId) return;
    let current = true;
    Promise.all([getAsset(token, entityId, assetId), listImpairments(token, entityId, assetId), listPlacements(token, entityId, assetId), loadSeller(token, entityId)])
      .then(([asset, impairments, placements, seller]) => {
        if (current) setLoaded({ asset, impairments, placements, seller: seller.seller, currency: seller.baseCurrency, today: localToday(new Date()) });
      })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('acard.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, assetId, t]);

  const doc = loaded ? assetCardDocument(loaded.asset, loaded.impairments, loaded.placements, loaded.seller, loaded.currency, loaded.today, locale) : null;
  const heading = doc ? `${t('acard.title')} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/phase4?section=assets"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('acard.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {assetId === null && <p className="muted">{t('acard.notFound')}</p>}
      {assetId && !doc && !error && <p className="muted" role="status">{t('acard.loading')}</p>}

      {doc && (
        <article className="invoice-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t('acard.title')}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label"><bdi>{doc.number}</bdi></div>
              <div className="invoice-buyer">{doc.name}</div>
              {doc.description && <div className="invoice-muted">{doc.description}</div>}
              {doc.where && <div className="invoice-muted">{t('acard.where')}: <bdi>{doc.where}</bdi></div>}
              {doc.custodian && <div className="invoice-muted">{t('acard.custodian')}: <bdi>{doc.custodian}</bdi></div>}
            </div>
            <dl className="invoice-facts">
              <dt>{t('acard.category')}</dt><dd><bdi>{doc.category}</bdi></dd>
              <dt>{t('acard.method')}</dt><dd>{doc.method}</dd>
              <dt>{t('p4.acquisitionDate')}</dt><dd><bdi>{doc.acquisitionDate}</bdi></dd>
              {doc.inServiceDate && <><dt>{t('acard.inService')}</dt><dd><bdi>{doc.inServiceDate}</bdi></dd></>}
              {doc.acquisitionJournal && <><dt>{t('acard.journal')}</dt><dd><bdi>{doc.acquisitionJournal}</bdi></dd></>}
              {doc.opening && <><dt>{t('acard.openingLabel')}</dt><dd>{doc.opening}</dd></>}
              <dt>{t('p4.col.status')}</dt><dd>{doc.status}</dd>
            </dl>
          </section>

          <h2 className="invoice-label">{t('acard.figures', { currency: doc.currency })}</h2>
          <dl className="receipt-facts">
            {doc.figures.map((f) => (
              <Fragment key={f.label}>
                <dt>{t(f.label)}</dt><dd>{f.strong ? <strong><bdi dir="ltr">{f.value}</bdi></strong> : <bdi dir="ltr">{f.value}</bdi>}</dd>
              </Fragment>
            ))}
          </dl>

          <h2 className="invoice-label">{t('acard.depreciation')}</h2>
          {doc.depreciation.length === 0 ? <p className="invoice-muted">{t('acard.noDepreciation')}</p> : (
            <table className="invoice-lines">
              <thead>
                <tr><th>{t('acard.period')}</th><th>{t('acard.periodEnd')}</th><th className="number">{t('acard.charge')}</th><th className="number">{t('acard.closing')}</th><th>{t('acard.journalCol')}</th></tr>
              </thead>
              <tbody>
                {doc.depreciation.map((d) => (
                  <tr key={d.periodEnd}>
                    <td>{d.period}</td><td><bdi dir="ltr">{d.periodEnd}</bdi></td><td className="number"><bdi dir="ltr">{d.amount}</bdi></td>
                    <td className="number"><bdi dir="ltr">{d.closing}</bdi></td><td><bdi>{d.journal}</bdi></td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr><th colSpan={2} scope="row">{t('acard.total')}</th><th className="number"><bdi dir="ltr">{doc.depreciationTotal}</bdi></th><th /><th /></tr>
              </tfoot>
            </table>
          )}

          {doc.impairments.length > 0 && <>
            <h2 className="invoice-label">{t('acard.impairments')}</h2>
            <table className="invoice-lines">
              <thead>
                <tr><th>{t('p4.imp.date')}</th><th>{t('acard.kind')}</th><th className="number">{t('p4.imp.amount')}</th><th className="number">{t('p4.imp.after')}</th><th>{t('p4.imp.reason')}</th><th>{t('acard.journalCol')}</th></tr>
              </thead>
              <tbody>
                {doc.impairments.map((i) => (
                  <tr key={`${i.date}-${i.journal}-${i.amount}`}>
                    <td><bdi dir="ltr">{i.date}</bdi></td><td>{t(i.kind)}</td><td className="number"><bdi dir="ltr">{i.amount}</bdi></td>
                    <td className="number"><bdi dir="ltr">{i.after}</bdi></td><td>{i.reason}</td><td><bdi>{i.journal}</bdi></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>}

          {doc.disposal && <>
            <h2 className="invoice-label">{t('acard.disposal')}</h2>
            <dl className="receipt-facts">
              <dt>{t('p4.view.disposed')}</dt><dd><bdi dir="ltr">{doc.disposal.date}</bdi></dd>
              <dt>{t('p4.disp.proceeds')}</dt><dd><bdi dir="ltr">{doc.disposal.proceeds}</bdi></dd>
              <dt>{t('p4.view.gainLoss')}</dt><dd>{doc.disposal.result}</dd>
              {doc.disposal.journal && <><dt>{t('acard.journalCol')}</dt><dd><bdi>{doc.disposal.journal}</bdi></dd></>}
            </dl>
          </>}

          <div className="voucher-steps">
            <p><span className="invoice-label">{t('acard.recordedBy')}</span> {doc.recordedBy && <><bdi>{doc.recordedBy}</bdi> · </>}<bdi dir="ltr">{doc.recordedOn}</bdi></p>
          </div>

          <div className="receipt-signatures">
            <div><span>{t('acard.signCustodian')}</span></div>
            <div><span>{t('acard.signChecked')}</span></div>
          </div>
        </article>
      )}
    </main>
  );
}
