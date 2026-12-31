'use client';

import { FileInput, FileOutput, Printer, RefreshCw, Scale } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ScreenMessage } from '../../components/ScreenMessage';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { Sidebar } from '../../components/Sidebar';
import { StatTile } from '../../components/StatTile';
import { CashAccountsPanel } from '../../components/CashAccountsPanel';
import { CashTransfersPanel } from '../../components/CashTransfersPanel';
import { ChequesPanel } from '../../components/ChequesPanel';
import { formatAmount } from '../../lib/amounts';
import { describeSource } from '../../lib/journals';
import { loadReconciliation, reconciliationState, today, type Reconciliation, type ReconciliationSide } from '../../lib/reconciliation';
import { subledgerReconciliationHref } from '../../lib/subledger-reconciliation-print';
import { useLatest } from '../../lib/use-loads';

const STATE_TONE = { agrees: 'tone-success', explained: 'tone-info', unexplained: 'tone-danger' } as const;

/** Receivables and payables from the posted documents, reconciled to their control accounts as of a date. */
export default function CashPage() {
  const [asOf, setAsOf] = useState(today);
  const [reconciliation, setReconciliation] = useState<Reconciliation | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [moved, setMoved] = useState(0);
  const { token, entityId } = useSession();
  const { t } = useLocale();

  const begin = useLatest();
  const load = useCallback(async (): Promise<Reconciliation | null> => {
    if (!entityId || !asOf) return null;
    const latest = begin();
    const data = await loadReconciliation(token, entityId, asOf).catch(() => null);
    if (latest()) setReconciliation(data);
    return data;
  }, [entityId, token, asOf, begin]);

  useEffect(() => { void load(); }, [load]);

  async function refresh() {
    setBusy(true);
    setMessage(null);
    const data = await load();
    setMessage(data ? { text: t('cash.refreshed', { date: data.asOfDate }), ok: true } : { text: t('cash.failed'), ok: false });
    setBusy(false);
  }

  const r = reconciliation;
  return (
    <div className="shell">
      <Sidebar active="cash" />
      <main className="main">
        <PageHeader screen="cash" title="Cash and reconciliation"
          actions={<div className="inline-form">
            <label htmlFor="cash-as-of">{t('cash.asOf')}</label>
            <input id="cash-as-of" type="date" required value={asOf} onChange={(e) => setAsOf(e.target.value)} />
            <button className="button secondary" type="button" onClick={() => void refresh()} disabled={!entityId || busy}>
              <RefreshCw size={16} aria-hidden="true" className={busy ? 'spin' : undefined} /> {t('cash.refresh')}
            </button>
            {r && <Link className="button secondary" href={subledgerReconciliationHref(r.asOfDate)}><Printer size={16} aria-hidden="true" /> {t('srprint.link')}</Link>}
          </div>} />
        <SessionNotice />
        <ScreenMessage ok={message?.ok} text={message?.text} />
        <section className="kpi-row kpi-3" aria-label={t('cash.balances')}>
          <StatTile label={t('cash.arOpen')} icon={<FileOutput size={16} />} value={r ? String(r.ar.invoiceCount) : '—'}
            foot={<Link href="/ar/invoices">{t('cash.arLink')}</Link>} />
          <StatTile label={t('cash.receivable')} icon={<Scale size={16} />} value={r ? formatAmount(r.ar.openBalance) : '—'}
            foot={<span className="muted">{t('cash.receivableFoot')}</span>} />
          <StatTile label={t('cash.payable')} icon={<FileInput size={16} />} value={r ? formatAmount(r.ap.openBalance) : '—'}
            foot={<span className="muted">{r ? t(r.ap.invoiceCount === 1 ? 'cash.apOpenOne' : 'cash.apOpenMany', { n: r.ap.invoiceCount }) : ''}</span>} />
        </section>
        <section className="panel">
          <h2>{t('cash.title')}</h2>
          <p className="muted">
            {t('cash.explainBefore')} <Link href="/reports/trial-balance">{t('cash.explainLink')}</Link>{t('cash.explainAfter')}
          </p>
          {r && <p className="muted">{t('cash.currency', { currency: r.currency })}</p>}
        </section>
        {r && <SideReport title={t('cash.ar')} side={r.ar} />}
        {r && <SideReport title={t('cash.ap')} side={r.ap} />}
        {entityId && <CashAccountsPanel version={moved} />}
        {entityId && <CashTransfersPanel changed={() => setMoved((n) => n + 1)} />}
        {entityId && <ChequesPanel />}
      </main>
    </div>
  );
}

function SideReport({ title, side }: { title: string; side: ReconciliationSide }) {
  const { t, locale } = useLocale();
  const state = reconciliationState(side);
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{title}</h2>
        <span className={`state ${STATE_TONE[state]}`}>{t(`cash.state.${state}`)}</span>
      </div>
      <div className="table-wrap">
        <table>
          <tbody>
            <tr><th scope="row">{t('cash.subledger')}</th><td className="number">{formatAmount(side.openBalance)}</td></tr>
            <tr><th scope="row">{t('cash.ledger')}</th><td className="number">{formatAmount(side.ledgerBalance)}</td></tr>
            <tr><th scope="row">{t('cash.difference')}</th><td className="number">{formatAmount(side.difference)}</td></tr>
            <tr><th scope="row">{t('cash.otherTotal')}</th><td className="number">{formatAmount(side.otherEntriesTotal)}</td></tr>
            <tr><th scope="row">{t('cash.unexplained')}</th><td className="number"><strong>{formatAmount(side.unexplained)}</strong></td></tr>
          </tbody>
        </table>
      </div>
      <h3>{t('cash.otherEntries')}</h3>
      {side.otherEntries.length === 0
        ? <p className="muted">{t('cash.noOther')}</p>
        : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('cash.col.date')}</th><th>{t('cash.col.journal')}</th><th>{t('cash.col.source')}</th>
                  <th>{t('cash.col.description')}</th><th>{t('cash.col.account')}</th><th className="number">{t('cash.col.amount')}</th>
                </tr>
              </thead>
              <tbody>
                {side.otherEntries.map((e) => (
                  <tr key={`${e.journalId}-${e.accountCode}`}>
                    <td>{e.accountingDate}</td><td>{e.journalNumber}</td><td>{describeSource(e.source, locale)}</td><td>{e.description ?? ''}</td>
                    <td><span className="account-code">{e.accountCode}</span></td><td className="number">{formatAmount(e.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </section>
  );
}
