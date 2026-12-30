'use client';

import { amountInWords } from '../lib/amount-words';
import { formatAmount } from '../lib/amounts';
import { dayCount } from '../lib/employee-leave';
import type { Translate } from '../lib/i18n';
import { lineToPay, payslipGroups, type PayDetail, type Payslip } from '../lib/payroll';
import { useLocale } from './LocaleProvider';

/** The title of a payslip: it names the file the print dialog saves. */
export const payslipHeading = (slip: Payslip, t: Translate) => `${t('slip.title')} ${slip.employee.employeeNumber} ${slip.run.runNumber}`;

/**
 * One employee's payslip for a payroll run, as a printed sheet: each earning, deduction and employer
 * contribution and how it was worked out, the net pay in words, leave in the month, and room to sign.
 * Used for one payslip (app/phase4/payslip) and for all of a run's (app/phase4/payslips).
 */
export function PayslipSheet({ slip }: { slip: Payslip }) {
  const { locale, t } = useLocale();
  const name = (locale === 'ar' && slip.employee.nameAr) || `${slip.employee.firstName} ${slip.employee.lastName}`;
  const currency = slip.company.currency ?? '';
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
  const groups = payslipGroups(slip.line);
  const recovered = slip.line.advanceRecoveries ?? [];
  const toPay = lineToPay(slip.line);
  const words = amountInWords(toPay, currency, locale);


  return (
    <article className="invoice-sheet payslip-sheet" aria-label={payslipHeading(slip, t)}>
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
            <tr><th scope="row">{t('pay.run.gross')}</th><td className="number">{money(slip.line.grossPay)}</td></tr>
            <tr><th scope="row">{t('pay.run.deductions')}</th><td className="number">{money(slip.line.employeeDeductions)}</td></tr>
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
  );
}
