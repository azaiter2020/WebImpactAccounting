'use client';

import { CircleDollarSign, Receipt, Users } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ScreenMessage } from '../../components/ScreenMessage';
import { LeavePanel } from '../../components/LeavePanel';
import { MinimumWagePanel } from '../../components/MinimumWagePanel';
import { PayrollSummaryPanel } from '../../components/PayrollSummaryPanel';
import { EmployeesPanel, PayrollAccountsPanel, PayrollLedgerPanel, RunsPanel } from '../../components/PayrollWork';
import { PayItemsPanel, RemittancesPanel } from '../../components/PayrollSetup';
import { EmptyState } from '../../components/EmptyState';
import { LoadProblem } from '../../components/LoadProblem';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { Sidebar } from '../../components/Sidebar';
import { StatTile } from '../../components/StatTile';
import { can } from '../../lib/access';
import { formatAmount } from '../../lib/amounts';
import {
  listEmployees, listRuns, loadPayrollAccounts, loadPayrollReconciliation,
  type Employee, type PayrollAccounts, type PayrollReconciliation, type PayrollRun,
} from '../../lib/payroll';
import { today } from '../../lib/reconciliation';
import { useAccounts } from '../../lib/use-accounts';
import { addressId, useAddress } from '../../lib/use-address';
import { useLatest, useLoads } from '../../lib/use-loads';

/** Payroll of the entity: runs, employees, leave, pay items, what is paid to the authorities, and the accounts it posts to. */
export default function PayrollPage() {
  const { token, entityId, session, access } = useSession();
  // A run or a leave named in the address (from the approvals inbox) opens on load.
  const address = useAddress();
  const linked = { run: addressId(address, 'run'), leave: addressId(address, 'leave') };
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [employees, setEmployees] = useState<Employee[] | null>(null);
  const [runs, setRuns] = useState<PayrollRun[] | null>(null);
  const [payrollAccounts, setPayrollAccounts] = useState<PayrollAccounts | null | undefined>(undefined);
  const [payrollAsOf, setPayrollAsOf] = useState(today);
  const [payrollRec, setPayrollRec] = useState<PayrollReconciliation | null | undefined>(undefined);
  const { t } = useLocale();
  const loads = useLoads();
  const { settle, watch } = loads;
  const accounts = useAccounts(token, entityId, watch);
  const notify = (text: string, ok: boolean) => setMessage({ text, ok });

  const mayReadPayroll = can(access, 'readPayroll');
  /** Runs, payslips and what is owed are all about pay. */
  const seesPay = can(access, 'seePay');
  const loadPayroll = useCallback(async () => {
    if (!entityId || !mayReadPayroll) return;
    const [loadedEmployees, loadedRuns, loadedAccounts] = await Promise.all([
      settle('listEmployees', listEmployees(token, entityId), []),
      seesPay ? settle('listRuns', listRuns(token, entityId), []) : Promise.resolve([]),
      settle('loadPayrollAccounts', loadPayrollAccounts(token, entityId), null),
    ]);
    setEmployees(loadedEmployees);
    setRuns(loadedRuns);
    setPayrollAccounts(loadedAccounts);
  }, [entityId, token, mayReadPayroll, seesPay, settle]);
  useEffect(() => { void loadPayroll(); }, [loadPayroll]);

  const beginPayroll = useLatest();
  const loadPayrollRec = useCallback(async () => {
    if (!entityId || !payrollAsOf || !mayReadPayroll || !seesPay) return;
    const latest = beginPayroll();
    const found = await settle('loadPayrollReconciliation', loadPayrollReconciliation(token, entityId, payrollAsOf), null);
    if (latest()) setPayrollRec(found);
  }, [beginPayroll, entityId, token, payrollAsOf, mayReadPayroll, seesPay, settle]);
  useEffect(() => { void loadPayrollRec(); }, [loadPayrollRec]);
  const [payrollVersion, setPayrollVersion] = useState(0);
  const payrollChanged = useCallback(async () => { setPayrollVersion((v) => v + 1); await Promise.all([loadPayroll(), loadPayrollRec()]); }, [loadPayroll, loadPayrollRec]);

  return (
    <div className="shell">
      <Sidebar active="payroll" />
      <main className="main">
        <PageHeader screen="payroll" title="Payroll" />
        <SessionNotice />
        <LoadProblem loads={loads} />
        <ScreenMessage ok={message?.ok} text={message?.text} />

        {!mayReadPayroll && (
          <section className="panel">
            <EmptyState icon={Users} title={t('pay.noAccess')}>{t('pay.noAccessBody')}</EmptyState>
          </section>
        )}
        {mayReadPayroll && entityId && address && (
          <>
            <section className="kpi-row kpi-3" aria-label={t('pay.figures')}>
              <StatTile label={t('pay.emp.title')} icon={<Users size={16} />} value={String((employees ?? []).filter((e) => e.employment_status === 'ACTIVE').length)}
                foot={<span className="muted">{t('pay.kpi.employeesFoot')}</span>} />
              {seesPay && <StatTile label={t('pay.kpi.lastRun')} icon={<CircleDollarSign size={16} />} value={runs && runs[0] ? formatAmount(runs[0].gross_total) : '—'}
                foot={<span className="muted">{runs && runs[0] ? t('pay.kpi.lastRunFoot', { number: runs[0].run_number, date: runs[0].payroll_date }) : t('pay.run.none')}</span>} />}
              {seesPay && <StatTile label={t('pay.rec.unpaid')} icon={<Receipt size={16} />} value={payrollRec ? formatAmount(payrollRec.unpaidNetPay) : '—'}
                foot={<span className="muted">{t('pay.kpi.unpaidFoot', { date: payrollAsOf })}</span>} />}
            </section>
            {seesPay && <RunsPanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} runs={runs} employees={employees} chart={accounts}
              canRun={can(access, 'runPayroll')} canApprove={can(access, 'approvePayroll')} canPay={can(access, 'payPayroll')}
              accountsSet={Boolean(payrollAccounts)} userId={session?.user?.id ?? null} openRunId={linked.run} />}
            <EmployeesPanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} employees={employees}
              canManage={can(access, 'manageEmployees')} canManageItems={can(access, 'managePayItems')} />
            <LeavePanel key={linked.leave ?? 'leave'} token={token} entityId={entityId} employees={employees} notify={notify}
              canManage={can(access, 'manageLeave')} canApprove={can(access, 'approveLeave')} openLeaveId={linked.leave} />
            <PayItemsPanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} canManage={can(access, 'managePayItems')} />
            {seesPay && <RemittancesPanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} chart={accounts}
              canRemit={can(access, 'remitPayroll')} version={payrollVersion} />}
            {seesPay && <PayrollSummaryPanel token={token} entityId={entityId} version={payrollVersion} />}
            <PayrollAccountsPanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} chart={accounts}
              current={payrollAccounts} canManage={can(access, 'managePayrollAccounts')} />
            <MinimumWagePanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} canManage={can(access, 'managePayrollAccounts')} />
            {seesPay && payrollRec !== undefined && (
              <PayrollLedgerPanel r={payrollRec} controls={
                <div className="inline-form">
                  <label htmlFor="payroll-as-of">{t('cash.asOf')}</label>
                  <input id="payroll-as-of" type="date" required value={payrollAsOf} onChange={(e) => setPayrollAsOf(e.target.value)} />
                </div>
              } />
            )}
          </>
        )}
      </main>
    </div>
  );
}
