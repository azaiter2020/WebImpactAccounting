'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../../components/LocaleProvider';
import { useSession } from '../../../../components/SessionProvider';
import { errorText } from '../../../../lib/api-error';
import { formatAmount } from '../../../../lib/amounts';
import { getStatement, reconciliationRows, type StatementDetail } from '../../../../lib/bank-reconciliation';
import { listAccounts, accountLabel, type Account } from '../../../../lib/fx-revaluation';
import { loadSeller, type PrintSeller } from '../../../../lib/invoice-print';

/**
 * One bank statement's reconciliation on a sheet: the bank balance taken to the
 * books, the items on either side that explain the gap, and room to sign.
 * Print it, or save it as a PDF from the print dialog.
 */
export default function PrintBankReconciliationPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [statementId, setStatementId] = useState<string | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ statement: StatementDetail; seller: PrintSeller; accounts: Account[] } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setStatementId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !statementId) return;
    let current = true;
    (async () => {
      const [statement, { seller }, accounts] = await Promise.all([
        getStatement(token, entityId, statementId),
        loadSeller(token, entityId),
        listAccounts(token, entityId).catch(() => [] as Account[]),
      ]);
      if (current) setLoaded({ statement, seller, accounts });
    })().catch((e: unknown) => { if (current) setError(errorText(e, t, 'Unable to load the reconciliation')); });
    return () => { current = false; };
  }, [token, entityId, statementId, t]);

  const statement = loaded?.statement ?? null;
  const heading = statement ? `${t('bankprint.title')} ${statement.cashAccount.code} ${statement.statementDate}` : null;
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  const currency = statement?.cashAccount.currency ?? '';
  const money = (value: string) => <bdi dir="ltr">{formatAmount(value)} {currency}</bdi>;
  const ledgerName = () => {
    const ledger = statement?.ledger;
    if (!ledger) return '';
    const known = loaded?.accounts.find((a) => a.code === ledger.accountCode);
    return known ? accountLabel(loaded!.accounts, known.id, locale) : `${ledger.accountCode} ${ledger.accountName}`;
  };
  const openLines = statement?.lines.filter((l) => l.status !== 'MATCHED') ?? [];
  const rec = statement?.reconciliation ?? null;

  return (
    <div className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/cash/bank"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('bankprint.back')}</Link>
        <button className="button" type="button" disabled={!statement} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {statementId === null && <p className="muted">{t('bankprint.none')}</p>}
      {statementId && !statement && !error && <p className="muted" role="status">{t('bankprint.loading')}</p>}

      {statement && loaded && (
        <article className="invoice-sheet bankrec-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{loaded.seller.name}</div>
              {loaded.seller.legalName && loaded.seller.legalName !== loaded.seller.name && <div className="invoice-muted">{loaded.seller.legalName}</div>}
            </div>
            <div>
              <h1 className="invoice-title">{t('bankprint.title')}</h1>
              {rec && <div className={`bankrec-status ${rec.reconciled ? 'ok' : 'off'}`}>{t(rec.reconciled ? 'bank.rec.agrees' : 'bank.rec.differs')}</div>}
            </div>
          </header>

          <dl className="invoice-facts bankrec-facts">
            <dt>{t('bankprint.account')}</dt><dd><bdi>{statement.cashAccount.code} {statement.cashAccount.name} ({currency})</bdi></dd>
            <dt>{t('bankprint.statementDate')}</dt><dd><bdi>{statement.statementDate}</bdi></dd>
            {statement.reference && (<><dt>{t('bankprint.reference')}</dt><dd><bdi>{statement.reference}</bdi></dd></>)}
            <dt>{t('bankprint.opening')}</dt><dd>{money(statement.openingBalance)}</dd>
          </dl>

          {rec && (
            <table className="invoice-lines bankrec-table">
              <tbody>
                {reconciliationRows(statement).map((row) => (
                  <tr key={row.key} className={row.total ? 'bankrec-total' : undefined}>
                    <th scope="row">{row.key === 'bank' ? t('bank.rec.bank', { date: statement.statementDate })
                      : row.key === 'ledger' ? t('bank.rec.ledger', { account: ledgerName() }) : t(`bank.rec.${row.key}`)}</th>
                    <td className="number">{money(row.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {statement.openingDiffers && statement.previous && (
            <p className="bankrec-gap">{t('bank.gap', {
              opening: `${formatAmount(statement.openingBalance)} ${currency}`, closing: `${formatAmount(statement.previous.closingBalance)} ${currency}`,
              previous: statement.previous.reference ? `${statement.previous.statementDate} ${statement.previous.reference}` : statement.previous.statementDate,
            })}</p>
          )}
          {rec && !rec.reconciled && <p className="invoice-muted">{t('bank.rec.differsHint')}</p>}
          {statement.ledger && statement.ledger.sharedWith > 0 && (
            <p className="invoice-muted">{t('bank.rec.shared', { code: statement.ledger.accountCode, count: statement.ledger.sharedWith })}</p>
          )}
          <p className="invoice-muted">{t('bankprint.matched', { matched: statement.lines.length - openLines.length, count: statement.lines.length })}</p>

          <h2 className="statement-subhead">{t('bankprint.lines')}</h2>
          {openLines.length === 0 ? <p className="invoice-muted">{t('bankprint.nothing')}</p> : (
            <table className="invoice-lines">
              <thead><tr><th>#</th><th>{t('bank.col.date')}</th><th>{t('bank.col.description')}</th><th>{t('bank.col.reference')}</th><th className="number">{t('bank.col.amount')}</th></tr></thead>
              <tbody>
                {openLines.map((l) => (
                  <tr key={l.id}>
                    <td>{l.lineNumber}</td><td className="nowrap"><bdi>{l.date}</bdi></td><td>{l.description ?? ''}</td><td><bdi>{l.reference ?? ''}</bdi></td>
                    <td className="number"><bdi dir="ltr">{formatAmount(l.amount)}</bdi></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h2 className="statement-subhead">{t('bankprint.book')}</h2>
          {statement.unmatchedBook.length === 0 ? <p className="invoice-muted">{t('bankprint.nothing')}</p> : (
            <table className="invoice-lines">
              <thead><tr><th>{t('bank.col.date')}</th><th>{t('cashact.col.number')}</th><th>{t('cashact.col.party')}</th><th>{t('bank.col.reference')}</th><th className="number">{t('bank.col.amount')}</th></tr></thead>
              <tbody>
                {statement.unmatchedBook.map((e) => (
                  <tr key={`${e.kind}-${e.id}`}>
                    <td className="nowrap"><bdi>{e.date}</bdi></td><td><bdi>{e.number}</bdi></td>
                    <td>{e.kind === 'transfer_in' ? t('cashact.transferFrom', { account: e.partyName }) : e.kind === 'transfer_out' ? t('cashact.transferTo', { account: e.partyName }) : e.partyName}</td>
                    <td><bdi>{e.reference ?? ''}</bdi></td>
                    <td className="number"><bdi dir="ltr">{formatAmount(e.amount)}</bdi></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <div className="receipt-signatures">
            <div><span>{t('bankprint.preparedBy')}</span></div>
            <div><span>{t('bankprint.reviewedBy')}</span></div>
          </div>
        </article>
      )}
    </div>
  );
}
