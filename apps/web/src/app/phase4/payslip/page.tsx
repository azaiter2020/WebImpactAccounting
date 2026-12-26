'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { amountInWords } from '../../../lib/amount-words';
import { formatAmount } from '../../../lib/amounts';
import { errorText } from '../../../lib/api-error';
import { dayCount } from '../../../lib/employee-leave';
import { getPayslip, lineToPay, payslipGroups, type PayDetail, type Payslip } from '../../../lib/payroll';

/**
 * One employee's payslip for a payroll run: each earning, deduction and
 * employer contribution and how it was worked out, the net pay in words, and
 * room to sign. Print it, or save it as a PDF from the print dialog.
 */
export default function PayslipPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [ids, setIds] = useState<{ run: string | null; employee: string | null } | undefined>(undefined);
  const [slip, setSlip] = useState<Payslip | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const query = new globalThis.URLSearchParams(globalThis.location.search);
    setIds({ run: query.get('run'), employee: query.get('employee') });
  }, []);

  useEffect(() => {
    if (!token || !entityId || !ids?.run || !ids.employee) return;
    let current = true;
    getPayslip(token, entityId, ids.run, ids.employee)
      .then((s) => { if (current) setSlip(s); })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('slip.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, ids, t]);

  const name = slip ? (locale === 'ar' && slip.employee.nameAr) || `${slip.employee.firstName} ${slip.employee.lastName}` : '';
  const heading = slip ? `${t('slip.title')} ${slip.employee.employeeNumber} ${slip.run.runNumber}` : null;
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  const currency = slip?.company.currency ?? '';
  const money = (value: string) => <bdi dir="ltr">{formatAmount(value)}</bdi>;
  const itemName = (i: PayDetail) => (i.kind === 'BASIC' ? t('slip.basic') : (locale === 'ar' && i.nameAr) || i.name);
  const how = (i: PayDetail) => {
    if (i.overridden) return t('slip.typed');
    if (i.calculation === 'PERCENT_OF_BASIC' || i.calculation === 'PERCENT_OF_GROSS') return t('slip.rateOf', { rate: String(Number(i.rate)), base: formatAmount(i.base ?? '0') });
    if (i.calculation === 'HOURLY') {
      return t('slip.hourly', { hours: String(Number(i.hours ?? 0)), hourly: formatAmount(i.base ?? '0', 4), percent: String(100 + Number(i.rate ?? 0)) });
    }
    if (i.calculation === 'BRACKETS') {
      return i.allowance && Number(i.allowance) > 0
        ? t('slip.tableAllowance', { base: formatAmount(i.base ?? '0'), allowance: formatAmount(i.allowance) })
        : t('slip.table', { base: formatAmount(i.base ?? '0') });
    }
    return '';
  };
  const section = (title: string, items: PayDetail[], total: string) => (
    <>
      <h2 className="statement-subhead">{title}</h2>
      {items.length === 0 ? <p className="invoice-muted">{t('slip.none')}</p> : (
        <table className="invoice-lines">
          <tbody>
            {items.map((i, n) => (
              <tr key={`${i.code}-${n}`}><td>{itemName(i)}</td><td className="invoice-muted">{how(i)}</td><td className="number">{money(i.amount)}</td></tr>
            ))}
          </tbody>
          <tfoot><tr><th colSpan={2} scope="row">{t('pay.run.total')}</th><td className="number">{money(total)}</td></tr></tfoot>
        </table>
      )}
    </>
  );
  const groups = slip ? payslipGroups(slip.line) : null;
  const recovered = slip ? (slip.line.advanceRecoveries ?? []) : [];
  const toPay = slip ? lineToPay(slip.line) : '0';
  const words = slip ? amountInWords(toPay, currency, locale) : null;

  return (
    <div className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/phase4"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('slip.back')}</Link>
        <button className="button" type="button" disabled={!slip} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {ids && (!ids.run || !ids.employee) && <p className="muted">{t('slip.missing')}</p>}
      {ids?.run && ids.employee && !slip && !error && <p className="muted" role="status">{t('pr.loading')}</p>}

      {slip && groups && (
        <article className="invoice-sheet payslip-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div><div className="invoice-seller">{slip.company.name}</div></div>
            <div>
              <h1 className="invoice-title">{t('slip.title')}</h1>
              {slip.run.status !== 'POSTED' && <div className="invoice-draft-note">{t('slip.notApproved')}</div>}
            </div>
          </header>
          <dl className="invoice-facts payslip-facts">
            <dt>{t('slip.employee')}</dt><dd><bdi>{name}</bdi></dd>
            <dt>{t('pay.emp.number')}</dt><dd><bdi>{slip.employee.employeeNumber}</bdi></dd>
            {slip.employee.jobTitle && (<><dt>{t('pe.jobTitle')}</dt><dd><bdi>{slip.employee.jobTitle}</bdi></dd></>)}
            {slip.employee.socialSecurityNumber && (<><dt>{t('pe.ssn')}</dt><dd><bdi>{slip.employee.socialSecurityNumber}</bdi></dd></>)}
            <dt>{t('pay.run.number')}</dt><dd><bdi>{slip.run.runNumber}</bdi></dd>
            <dt>{t('pay.run.date')}</dt><dd><bdi>{slip.run.payrollDate}</bdi></dd>
            <dt>{t('print.currency')}</dt><dd><bdi>{currency}</bdi></dd>
          </dl>
          {!slip.line.calculated && <p className="invoice-muted">{t('slip.typedLine')}</p>}
          {slip.line.calculated ? (
            <>
              {section(t('slip.earnings'), groups.earnings, slip.line.grossPay)}
              {section(t('slip.deductions'), groups.deductions, slip.line.employeeDeductions)}
            </>
          ) : (
            <table className="invoice-lines">
              <tbody>
                <tr><td>{t('pay.run.gross')}</td><td className="number">{money(slip.line.grossPay)}</td></tr>
                <tr><td>{t('pay.run.deductions')}</td><td className="number">{money(slip.line.employeeDeductions)}</td></tr>
              </tbody>
            </table>
          )}
          <table className="invoice-lines payslip-net">
            <tbody>
              {recovered.length === 0 ? (
                <tr><th scope="row">{t('pay.run.net')}</th><td className="number"><strong>{money(slip.line.netPay)} {currency}</strong></td></tr>
              ) : (
                <>
                  <tr><th scope="row">{t('pay.run.net')}</th><td className="number">{money(slip.line.netPay)}</td></tr>
                  {recovered.map((x) => (
                    <tr key={x.advanceId}><td>{t('slip.advanceRecovered', { number: x.advanceNumber })}</td><td className="number">−{money(x.amount)}</td></tr>
                  ))}
                  <tr><th scope="row">{t('slip.toPay')}</th><td className="number"><strong>{money(toPay)} {currency}</strong></td></tr>
                </>
              )}
            </tbody>
          </table>
          {words && <p className="invoice-words">{words}</p>}
          {slip.line.calculated
            ? section(t('slip.employer'), groups.contributions, slip.line.employerContributions)
            : <p className="invoice-muted">{t('slip.employer')}: {money(slip.line.employerContributions)}</p>}
          {slip.employee.bankAccountRef && <p className="invoice-muted">{t('slip.paidTo', { account: slip.employee.bankAccountRef })}</p>}
          {((slip.leave ?? []).length > 0 || slip.annualLeave) && (
            <section aria-label={t('slip.leave')}>
              <h2 className="statement-subhead">{t('slip.leave')}</h2>
              {(slip.leave ?? []).length > 0 && (
                <table className="invoice-lines">
                  <thead><tr><th>{t('leave.type')}</th><th>{t('leave.from')}</th><th>{t('leave.to')}</th><th className="number">{t('leave.days')}</th></tr></thead>
                  <tbody>
                    {(slip.leave ?? []).map((l) => (
                      <tr key={`${l.leaveType}-${l.startDate}`}>
                        <td>{t(`leave.type.${l.leaveType}` as 'leave.type.ANNUAL')}</td><td><bdi>{l.startDate}</bdi></td><td><bdi>{l.endDate}</bdi></td>
                        <td className="number">{dayCount(l.days)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {slip.annualLeave && (
                <p className="invoice-muted">{t('slip.annualLeave', { year: String(slip.annualLeave.year), taken: dayCount(slip.annualLeave.taken), entitlement: dayCount(slip.annualLeave.entitlement), left: dayCount(slip.annualLeave.left) })}</p>
              )}
            </section>
          )}
          <div className="receipt-signatures">
            <div><span>{t('slip.preparedBy')}</span></div>
            <div><span>{t('slip.received')}</span></div>
          </div>
        </article>
      )}
    </div>
  );
}
