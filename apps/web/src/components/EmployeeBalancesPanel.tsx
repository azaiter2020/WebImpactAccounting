'use client';

import { Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import {
  employeeStatementCsv, loadEmployeeBalances, loadEmployeeStatement, netSide,
  type EmployeeBalances, type EmployeeStatement, type EmployeeStatementLine,
} from '../lib/employee-balances';
import { describeSource } from '../lib/journals';
import { today } from '../lib/reconciliation';
import { AppLink } from './AppLink';
import { useLocale } from './LocaleProvider';

/**
 * What each employee owes the company and what is owed to them, from the ledger, as at a day; picking
 * one opens their statement between two days with a running balance.
 */
export function EmployeeBalancesPanel({ token, entityId, refresh }: { token: string | null; entityId: string; refresh: number }) {
  const { locale, t } = useLocale();
  const [asOf, setAsOf] = useState('');
  const [balances, setBalances] = useState<EmployeeBalances | null>(null);
  const [employeeId, setEmployeeId] = useState('');
  const [from, setFrom] = useState(() => `${today().slice(0, 4)}-01-01`);
  const [to, setTo] = useState(() => today());
  const [statement, setStatement] = useState<EmployeeStatement | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!entityId) return;
    let current = true;
    loadEmployeeBalances(token, entityId, asOf).then(
      (loaded) => { if (current) { setBalances(loaded); setError(''); } },
      (e: unknown) => { if (current) setError(errorText(e, t, t('eb.loadFailed'))); },
    );
    return () => { current = false; };
  }, [token, entityId, asOf, refresh, t]);

  useEffect(() => {
    if (!entityId || !employeeId) { setStatement(null); return; }
    let current = true;
    loadEmployeeStatement(token, entityId, employeeId, { from, to }).then(
      (loaded) => { if (current) { setStatement(loaded); setError(''); } },
      (e: unknown) => { if (current) { setStatement(null); setError(errorText(e, t, t('eb.statementFailed'))); } },
    );
    return () => { current = false; };
  }, [token, entityId, employeeId, from, to, refresh, t]);

  const name = (e: { name: string; nameAr: string | null }) => (locale === 'ar' && e.nameAr ? e.nameAr : e.name);
  const accountName = (a: EmployeeStatementLine['account']) => (locale === 'ar' && a.nameAr ? a.nameAr : a.nameEn);
  const sideText = (net: string) => {
    const side = netSide(net);
    return side === 'owes' ? t('eb.side.owes', { amount: formatAmount(net) })
      : side === 'owed' ? t('eb.side.owed', { amount: formatAmount(net.replace(/^-/, '')) }) : t('eb.side.settled');
  };

  function exportCsv() {
    if (!statement) return;
    const head = [t('eb.col.date'), t('eb.col.journal'), t('eb.col.description'), t('eb.col.account'), t('eb.col.debit'), t('eb.col.credit'), t('eb.col.balance')];
    const text = employeeStatementCsv(statement, head, { forward: t('eb.forward'), closing: t('eb.closing') }, accountName);
    const blob = new globalThis.Blob([String.fromCharCode(0xfeff), text], { type: 'text/csv;charset=utf-8' });
    const url = globalThis.URL.createObjectURL(blob);
    const link = globalThis.document.createElement('a');
    link.href = url;
    link.download = `employee-statement_${statement.employee.number}_${from}_${to}.csv`;
    link.click();
    globalThis.URL.revokeObjectURL(url);
  }

  return (
    <section className="panel" aria-labelledby="eb-title">
      <div className="panel-head">
        <h2 id="eb-title">{t('eb.title')}</h2>
        <span className="print-only muted">{t('eb.asOf')} <bdi dir="ltr">{asOf || today()}</bdi></span>
        <label className="inline-form no-print">
          <span>{t('eb.asOf')}</span>
          <input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} aria-label={t('eb.asOf')} />
        </label>
      </div>
      <p className="muted">{t('eb.intro')}</p>
      {balances?.payHidden && <p className="muted">{t('eb.payHidden')}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {balances && balances.employees.length === 0 && <p className="empty">{t('eb.empty')}</p>}
      {balances && balances.employees.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('ec.col.employee')}</th><th className="number">{t('eb.col.owes')}</th><th className="number">{t('eb.col.owed')}</th>
                <th className="number">{t('eb.col.net')}</th><th>{t('eb.col.lastDay')}</th>
              </tr>
            </thead>
            <tbody>
              {balances.employees.map((e) => (
                <tr key={e.id} className={employeeId === e.id ? 'selected' : undefined}>
                  <td><button className="link-button" type="button" onClick={() => setEmployeeId(e.id)}>{e.number} {name(e)}</button>{!e.active && <span className="muted"> · {t('eb.left')}</span>}</td>
                  <td className="number">{formatAmount(e.owes)}</td>
                  <td className="number">{formatAmount(e.owed)}</td>
                  <td>{sideText(e.net)}</td>
                  <td className="nowrap">{e.lastDay ?? ''}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th>{t('eb.total')}</th><th className="number">{formatAmount(balances.totals.owes)}</th><th className="number">{formatAmount(balances.totals.owed)}</th>
                <th>{sideText(balances.totals.net)}</th><th />
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {statement && (
        <div className="employee-statement">
          <div className="panel-head">
            <h3>{t('eb.statementTitle', { name: `${statement.employee.number} ${name(statement.employee)}` })}</h3>
            <span className="print-only muted">{t('eb.from')} <bdi dir="ltr">{from}</bdi> {t('eb.to')} <bdi dir="ltr">{to}</bdi></span>
            <div className="inline-form no-print">
              <label><span>{t('eb.from')}</span> <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
              <label><span>{t('eb.to')}</span> <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
              <button className="button secondary" type="button" onClick={exportCsv}><Download size={16} aria-hidden="true" /> {t('eb.csv')}</button>
              <button className="button secondary" type="button" onClick={() => setEmployeeId('')}>{t('ec.close')}</button>
            </div>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('eb.col.date')}</th><th>{t('eb.col.journal')}</th><th>{t('eb.col.description')}</th><th>{t('eb.col.account')}</th>
                  <th className="number">{t('eb.col.debit')}</th><th className="number">{t('eb.col.credit')}</th><th className="number">{t('eb.col.balance')}</th>
                </tr>
              </thead>
              <tbody>
                <tr><td /><td /><td>{t('eb.forward')}</td><td /><td /><td /><td className="number">{formatAmount(statement.broughtForward)}</td></tr>
                {statement.lines.map((l, i) => (
                  <tr key={`${l.journalId}-${i}`}>
                    <td className="nowrap">{l.date}</td>
                    <td className="nowrap"><AppLink href={`/journals?id=${encodeURIComponent(l.journalId)}`}>{l.journalNumber}</AppLink></td>
                    <td>{l.description ?? describeSource(l.source, locale)}{l.description && <div className="muted">{describeSource(l.source, locale)}</div>}</td>
                    <td>{l.account.code} {accountName(l.account)}</td>
                    <td className="number">{Number(l.debit) ? formatAmount(l.debit) : ''}</td>
                    <td className="number">{Number(l.credit) ? formatAmount(l.credit) : ''}</td>
                    <td className="number">{formatAmount(l.balance)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr><th /><th /><th>{t('eb.closing')}</th><th /><th /><th /><th className="number">{formatAmount(statement.closing)}</th></tr>
              </tfoot>
            </table>
          </div>
          <p className="muted">{sideText(statement.closing)}</p>
        </div>
      )}
    </section>
  );
}
