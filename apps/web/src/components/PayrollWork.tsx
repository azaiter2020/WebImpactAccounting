'use client';

import { Banknote, Plus, Users } from 'lucide-react';
import { FormEvent, useEffect, useState, type ReactNode } from 'react';
import { amountString, formatAmount, typedScaled } from '../lib/amounts';
import { errorText } from '../lib/api-error';
import { accountName, postableAccounts, type Account } from '../lib/fx-revaluation';
import { describeSource } from '../lib/journals';
import {
  PAYROLL_ACCOUNT_FIELDS, blankEmployee, blankPayrollAccounts, blankRun, createEmployee, createRun, employeeRequest, payRun,
  payrollAccountsProblem, payrollState, runFormTotals, runRequest, savePayrollAccounts,
  type Employee, type EmployeeForm, type PayrollAccounts, type PayrollReconciliation, type PayrollRun, type RunForm, type RunProblem,
} from '../lib/payroll';
import { today } from '../lib/reconciliation';
import { can } from '../lib/access';
import { useSession } from './SessionProvider';
import { FormDialog } from './FormDialog';
import { EmptyState } from './EmptyState';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { useSeries } from './useSeries';
import { NewCalculatedRun, RUN_TONE, RunView, type RunStatus } from './PayrollRun';
import { EmployeeEditor } from './PayrollSetup';
import { RecordDialog } from './RecordDialog';

const STATE_TONE = { agrees: 'tone-success', explained: 'tone-info', unexplained: 'tone-danger' } as const;
type Notify = (text: string, ok: boolean) => void;
type Common = { token: string | null; entityId: string; notify: Notify; onChanged: () => Promise<void> };
const fullName = (e: Employee) => `${e.first_name} ${e.last_name}`;
/** The accounts of the type that can take postings (on the date, if given); the chosen one stays. */
const usable = (chart: Account[] | null, type: string, keepId?: string, onDate?: string) =>
  postableAccounts((chart ?? []).filter((a) => a.accountType === type), onDate, keepId);

/** The five accounts a run posts to, and changing them. */
export function PayrollAccountsPanel({ token, entityId, notify, onChanged, chart, current, canManage }: Common & {
  chart: Account[] | null; current: PayrollAccounts | null | undefined; canManage: boolean;
}) {
  const [form, setForm] = useState<PayrollAccounts | null>(null);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();
  const named = (id: string) => {
    const account = (chart ?? []).find((a) => a.id === id);
    return account ? accountName(account, locale) : '';
  };

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    const found = payrollAccountsProblem(form);
    if (found) { setProblem(problemIn(found === 'missing' ? PAYROLL_ACCOUNT_FIELDS.find(({ field }) => !form[field])?.field : 'netPayAccountId', t(`pay.acc.problem.${found}`))); return; }
    setProblem('');
    setBusy(true);
    try {
      await savePayrollAccounts(token, entityId, form);
      notify(t('pay.acc.saved'), true);
      setForm(null);
      await onChanged();
    } catch (e) {
      setProblem(errorText(e, t, t('pay.acc.failed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('pay.acc.title')}</h2>
        {canManage && current !== undefined && (
          <button className="button secondary" type="button" onClick={() => { setForm(current ? { ...current } : blankPayrollAccounts()); setProblem(''); }}>
            {current ? t('pay.acc.change') : t('pay.acc.set')}
          </button>
        )}
      </div>
      <p className="muted">{t('pay.acc.intro')}</p>
      {form && (
        <FormDialog title={t('pay.acc.title')} onClose={() => setForm(null)}>
          <form className="form" onSubmit={(e) => void save(e)} noValidate>
            {PAYROLL_ACCOUNT_FIELDS.map(({ field, type }) => (
              <div className="field" key={field}>
                <label htmlFor={`pay-${field}`}>{t(`pay.acc.${field}`)}</label>
                <select id={`pay-${field}`} value={form[field]} onChange={(e) => setForm((f) => (f ? { ...f, [field]: e.target.value } : f))}>
                  <option value="">{t('fx.chooseAccount')}</option>
                  {usable(chart, type, form[field]).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
                </select>
              </div>
            ))}
            <FormProblem problem={problem} form="pay" />
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('pay.acc.save')}</button>
              <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('p4.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
      {current === null ? (
        <p className="state tone-warning">{t('pay.acc.none')}</p>
      ) : current && (
        <div className="table-wrap">
          <table>
            <tbody>
              {PAYROLL_ACCOUNT_FIELDS.map(({ field }) => (
                <tr key={field}><th scope="row">{t(`pay.acc.${field}`)}</th><td>{named(current[field])}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** The company's employees, and adding one. */
export function EmployeesPanel({ token, entityId, notify, onChanged, employees, canManage, canManageItems }: Common & {
  employees: Employee[] | null; canManage: boolean; canManageItems: boolean;
}) {
  const { access } = useSession();
  const setsPay = can(access, 'changePay');
  const [form, setForm] = useState<EmployeeForm | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [added, setAdded] = useState(0);
  // The employee series: someone added without a number takes its next one.
  const series = useSeries(token, entityId, 'EMPLOYEE', canManage, added);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();
  const set = (change: Partial<EmployeeForm>) => setForm((f) => (f ? { ...f, ...change } : f));

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    const request = employeeRequest(form, series !== null);
    if ('problem' in request) { setProblem(problemIn(request.problem === 'name' ? (form.firstName.trim() ? 'last' : 'first') : request.problem, t(`pay.emp.problem.${request.problem}`))); return; }
    setProblem('');
    setBusy(true);
    try {
      const made = await createEmployee(token, entityId, request.body);
      notify(t('pay.emp.added', { number: made.employee_number }), true);
      setAdded((n) => n + 1);
      setForm(null);
      await onChanged();
    } catch (e) {
      setProblem(errorText(e, t, t('pay.emp.failed')));
    } finally {
      setBusy(false);
    }
  }

  const addButton = canManage && (
    <button className="button secondary" type="button" onClick={() => { setForm(blankEmployee()); setProblem(''); }}>
      <Plus size={16} aria-hidden="true" /> {t('pay.emp.add')}
    </button>
  );

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('pay.emp.title')} {employees && <span className="tab-count">{employees.length}</span>}</h2>
        {employees && employees.length > 0 && addButton}
      </div>
      {form && (
        <FormDialog title={t('pay.emp.add')} onClose={() => setForm(null)}>
          <form className="form" onSubmit={(e) => void save(e)} noValidate>
            <div className="field"><label htmlFor="emp-number">{t('pay.emp.number')}</label><input id="emp-number" maxLength={100} value={form.employeeNumber} onChange={(e) => set({ employeeNumber: e.target.value })} autoFocus
              placeholder={series?.next} aria-describedby={series ? 'emp-number-hint' : undefined} />
              {series && <span className="muted" id="emp-number-hint">{t('dseries.leaveEmpty', { next: series.next })}</span>}</div>
            <div className="field"><label htmlFor="emp-first">{t('pay.emp.first')}</label><input id="emp-first" maxLength={100} value={form.firstName} onChange={(e) => set({ firstName: e.target.value })} /></div>
            <div className="field"><label htmlFor="emp-last">{t('pay.emp.last')}</label><input id="emp-last" maxLength={100} value={form.lastName} onChange={(e) => set({ lastName: e.target.value })} /></div>
            <div className="field"><label htmlFor="emp-name-ar">{t('pe.nameAr')}</label><input id="emp-name-ar" dir="rtl" maxLength={200} value={form.nameAr ?? ''} onChange={(e) => set({ nameAr: e.target.value })} /></div>
            <div className="field"><label htmlFor="emp-job">{t('pe.jobTitle')}</label><input id="emp-job" maxLength={200} value={form.jobTitle ?? ''} onChange={(e) => set({ jobTitle: e.target.value })} /></div>
            <div className="field"><label htmlFor="emp-start">{t('pay.emp.start')}</label><input id="emp-start" type="date" value={form.contractStartDate} onChange={(e) => set({ contractStartDate: e.target.value })} /></div>
            {setsPay && <div className="field"><label htmlFor="emp-salary">{t('pay.emp.salary')}</label><input id="emp-salary" type="number" min="0" step="0.01" value={form.grossSalary} onChange={(e) => set({ grossSalary: e.target.value })} /></div>}
            <FormProblem problem={problem} form="emp" />
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('pay.emp.save')}</button>
              <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('p4.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
      {employees && employees.length === 0 && (
        <EmptyState icon={Users} title={t('pay.emp.none')} action={addButton || undefined}>{t('pay.emp.noneBody')}</EmptyState>
      )}
      {employees && employees.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>{t('pay.emp.number')}</th><th>{t('pay.emp.name')}</th><th>{t('pe.jobTitle')}</th><th>{t('pay.emp.start')}</th><th className="number">{t('pay.emp.salary')}</th><th>{t('p4.col.status')}</th></tr></thead>
            <tbody>
              {employees.map((e) => (
                <tr key={e.id}>
                  <td><button className="link-button" type="button" aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? null : e.id)}><span className="account-code">{e.employee_number}</span></button></td>
                  <td><strong className="cell-title">{(locale === 'ar' && e.name_ar) || fullName(e)}</strong></td>
                  <td>{e.job_title ?? ''}</td>
                  <td className="nowrap">{e.contract_start_date}</td>
                  <td className="number">{formatAmount(e.gross_salary)}</td>
                  <td><span className={`state ${e.employment_status === 'ACTIVE' ? 'tone-success' : 'tone-neutral'}`}>{e.employment_status === 'ACTIVE' ? t('pay.emp.active') : t('pe.endedOn', { date: e.contract_end_date ?? '' })}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && (
        <RecordDialog recordId={open} onClose={() => setOpen(null)}>
          <EmployeeEditor key={open} token={token} entityId={entityId} notify={notify} onChanged={onChanged} employeeId={open}
            canManage={canManage} canManageItems={canManageItems} />
        </RecordDialog>
      )}
    </section>
  );
}

/** Paying one run's net pay: the date and the account paid from. */
function PayForm({ token, entityId, notify, onChanged, run, chart, onClose }: Common & { run: PayrollRun; chart: Account[] | null; onClose: () => void }) {
  const [date, setDate] = useState(() => (today() < run.payroll_date ? run.payroll_date : today()));
  const [from, setFrom] = useState('');
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!from) { setProblem(problemIn('from', t('pay.pay.chooseAccount'))); return; }
    setBusy(true);
    try {
      await payRun(token, entityId, run.id, { paymentDate: date, paidFromAccountId: from });
      notify(t('pay.pay.done', { number: run.run_number, amount: formatAmount(run.net_total) }), true);
      onClose();
      await onChanged();
    } catch (e) {
      setProblem(errorText(e, t, t('pay.pay.failed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormDialog title={t('pay.pay.button')} onClose={onClose}>
      <form className="form" onSubmit={(e) => void save(e)} noValidate>
        <p className="muted full-line">{t('pay.pay.intro', { number: run.run_number, amount: formatAmount(run.net_total) })}</p>
        <div className="field"><label htmlFor="pay-date">{t('pay.pay.date')}</label><input id="pay-date" type="date" min={run.payroll_date} value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <div className="field">
          <label htmlFor="pay-from">{t('pay.pay.from')}</label>
          <select id="pay-from" value={from} onChange={(e) => setFrom(e.target.value)} autoFocus>
            <option value="">{t('fx.chooseAccount')}</option>
            {usable(chart, 'ASSET', from, date).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
          </select>
        </div>
        <FormProblem problem={problem} form="pay" />
        <div className="actions">
          <button className="button" type="submit" disabled={busy}>{t('pay.pay.button')}</button>
          <button className="button secondary" type="button" onClick={onClose}>{t('p4.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}

/** The field a typed run's problem is about; a line's is on the first included line that has it. */
function wrongRunField(form: RunForm, problem: RunProblem): string | undefined {
  if (problem === 'number' || problem === 'date') return problem;
  if (problem !== 'amount' && problem !== 'deductions') return undefined;
  const fields = ['grossPay', 'deductions', 'contributions'] as const;
  for (const [index, line] of form.lines.entries()) {
    if (!line.include) continue;
    const wrong = problem === 'amount' ? fields.find((f) => !(Number(line[f]) >= 0 && Number.isFinite(Number(line[f]))))
      : Number(line.deductions) > Number(line.grossPay) ? 'deductions' : undefined;
    if (wrong) return `line-${index + 1}-${wrong}`;
  }
  return undefined;
}

/** Preparing a run: one line per active employee, the totals, and the journal it will post. */
function RunEditor({ token, entityId, notify, onChanged, employees, onClose, onCreated }: Common & { employees: Employee[]; onClose: () => void; onCreated: (runId: string) => void }) {
  const [form, setForm] = useState<RunForm>(() => blankRun(employees, today()));
  const [key] = useState(() => `ui-payroll-${Date.now()}`);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const { t } = useLocale();
  // The payroll run series: a run left without a number takes its next one.
  const series = useSeries(token, entityId, 'PAYROLL_RUN', true, null, form.payrollDate);
  const byId = new Map(employees.map((e) => [e.id, e]));
  const totals = runFormTotals(form);
  const setLine = (index: number, change: Partial<RunForm['lines'][number]>) =>
    setForm((f) => ({ ...f, lines: f.lines.map((l, i) => (i === index ? { ...l, ...change } : l)) }));

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const request = runRequest(form, key, series !== null);
    if ('problem' in request) { setProblem(problemIn(wrongRunField(form, request.problem), t(`pay.run.problem.${request.problem}`))); return; }
    setProblem('');
    setBusy(true);
    try {
      const run = await createRun(token, entityId, request.body);
      notify(t('pr.created', { number: run.run_number }), true);
      await onChanged();
      onCreated(run.id);
    } catch (e) {
      setProblem(errorText(e, t, t('pr.createFailed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormDialog title={t('pr.newTyped')} onClose={onClose}>
      <form className="form" onSubmit={(e) => void save(e)} noValidate>
        <div className="field"><label htmlFor="run-number">{t('pay.run.number')}</label><input id="run-number" maxLength={100} value={form.runNumber} onChange={(e) => setForm({ ...form, runNumber: e.target.value })} autoFocus
          placeholder={series?.next} aria-describedby={series ? 'run-number-hint' : undefined} />
          {series && <span className="muted" id="run-number-hint">{t('dseries.leaveEmpty', { next: series.next })}</span>}</div>
        <div className="field"><label htmlFor="run-date">{t('pay.run.date')}</label><input id="run-date" type="date" value={form.payrollDate} onChange={(e) => setForm({ ...form, payrollDate: e.target.value })} /></div>
        <div className="table-wrap full-line">
          <table>
            <thead>
              <tr>
                <th>{t('pay.run.include')}</th><th>{t('pay.emp.name')}</th><th className="number">{t('pay.run.gross')}</th>
                <th className="number">{t('pay.run.deductions')}</th><th className="number">{t('pay.run.contributions')}</th><th className="number">{t('pay.run.net')}</th>
              </tr>
            </thead>
            <tbody>
              {form.lines.map((line, index) => {
                const employee = byId.get(line.employeeId);
                const name = employee ? `${employee.employee_number} · ${fullName(employee)}` : line.employeeId;
                const gross = typedScaled(line.grossPay), deductions = typedScaled(line.deductions);
                return (
                  <tr key={line.employeeId}>
                    <td><input type="checkbox" checked={line.include} aria-label={t('pay.run.includeOne', { name })} onChange={(e) => setLine(index, { include: e.target.checked })} /></td>
                    <td>{name}</td>
                    {(['grossPay', 'deductions', 'contributions'] as const).map((field) => (
                      <td className="number" key={field}>
                        <input id={`run-line-${index + 1}-${field}`} className="amount-input" type="number" min="0" step="0.01" inputMode="decimal" disabled={!line.include}
                          aria-label={`${t(`pay.run.${field === 'grossPay' ? 'gross' : field}`)}: ${name}`}
                          value={line[field]} onChange={(e) => setLine(index, { [field]: e.target.value })} />
                      </td>
                    ))}
                    <td className="number">{line.include && gross !== null && deductions !== null ? formatAmount(amountString(gross - deductions)) : ''}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={2} scope="row">{t('pay.run.total')}</th>
                <td className="number">{formatAmount(totals.gross)}</td><td className="number">{formatAmount(totals.deductions)}</td>
                <td className="number">{formatAmount(totals.contributions)}</td><td className="number"><strong>{formatAmount(totals.net)}</strong></td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="muted full-line">{t('pr.typedIntro')}</p>
        <FormProblem problem={problem} form="run" />
        <div className="actions">
          <button className="button" type="submit" disabled={busy}>{t('pr.prepare')}</button>
          <button className="button secondary" type="button" onClick={onClose}>{t('p4.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}

/** The runs, preparing one (worked out or typed in), opening one, and paying their net pay. */
export function RunsPanel(props: Common & {
  runs: PayrollRun[] | null; employees: Employee[] | null; chart: Account[] | null;
  canRun: boolean; canApprove: boolean; canPay: boolean; accountsSet: boolean; userId: string | null;
  /** A run to open on load (named in the address). */
  openRunId?: string | null;
}) {
  const { runs, employees, chart, canRun, canApprove, canPay, accountsSet, userId, openRunId } = props;
  const [creating, setCreating] = useState<'calculated' | 'typed' | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [paying, setPaying] = useState<string | null>(null);
  useEffect(() => { if (openRunId) setViewing(openRunId); }, [openRunId]);
  const { t } = useLocale();
  const all = employees ?? [];
  const active = all.filter((e) => e.employment_status === 'ACTIVE');
  const ready = accountsSet && active.length > 0;
  const opened = (runId: string) => { setCreating(null); setViewing(runId); };
  const runButton = canRun && (
    <span className="row-actions">
      <button className="button" type="button" disabled={!ready} onClick={() => { setCreating('calculated'); setPaying(null); setViewing(null); }}>
        <Plus size={16} aria-hidden="true" /> {t('pay.run.new')}
      </button>
      <button className="button secondary" type="button" disabled={!ready} onClick={() => { setCreating('typed'); setPaying(null); setViewing(null); }}>
        {t('pr.newTyped')}
      </button>
    </span>
  );
  const payingRun = (runs ?? []).find((r) => r.id === paying);

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('pay.run.title')} {runs && <span className="tab-count">{runs.length}</span>}</h2>
        {runButton}
      </div>
      {canRun && !ready && <p className="muted">{accountsSet ? t('pay.run.needEmployees') : t('pay.run.needAccounts')}</p>}
      {creating === 'calculated' && <NewCalculatedRun {...props} employees={all} onCreated={opened} onClose={() => setCreating(null)} />}
      {creating === 'typed' && <RunEditor {...props} employees={active} onCreated={opened} onClose={() => setCreating(null)} />}
      {payingRun && <PayForm {...props} run={payingRun} chart={chart} onClose={() => setPaying(null)} />}
      {viewing && (
        <RecordDialog recordId={viewing} onClose={() => setViewing(null)}>
          <RunView key={viewing} {...props} runId={viewing} employees={all} userId={userId} canRun={canRun} canApprove={canApprove} canPay={canPay}
            onPay={(id) => setPaying(id)} onClose={() => setViewing(null)} />
        </RecordDialog>
      )}
      {runs && runs.length === 0 && <EmptyState icon={Banknote} title={t('pay.run.none')}>{t('pay.run.noneBody')}</EmptyState>}
      {runs && runs.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('pay.run.number')}</th><th>{t('pay.run.date')}</th><th>{t('p4.col.status')}</th><th className="number">{t('pay.run.people')}</th>
                <th className="number">{t('pay.run.gross')}</th><th className="number">{t('pay.run.deductions')}</th>
                <th className="number">{t('pay.run.net')}</th><th className="number">{t('pay.run.contributions')}</th>
                <th>{t('cash.col.journal')}</th><th>{t('pay.run.payment')}</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td><button className="link-button" type="button" aria-expanded={viewing === r.id} onClick={() => { setViewing(viewing === r.id ? null : r.id); setCreating(null); }}><span className="account-code">{r.run_number}</span></button></td>
                  <td className="nowrap">{r.payroll_date}</td>
                  <td><span className={`state ${RUN_TONE[r.status] ?? 'tone-neutral'}`}>{t(`pr.status.${r.status as RunStatus}`)}</span></td>
                  <td className="number">{r.employee_count}</td>
                  <td className="number">{formatAmount(r.gross_total)}</td>
                  <td className="number">{formatAmount(r.deduction_total)}</td>
                  <td className="number">{formatAmount(r.net_total)}</td>
                  <td className="number">{formatAmount(r.employer_cost_total)}</td>
                  <td className="nowrap">{r.journal_number ?? (r.status === 'POSTED' ? <span className="state tone-warning">{t('pay.run.noJournal')}</span> : '')}</td>
                  <td className="nowrap">
                    {r.paid_date ? (
                      <span className="state tone-success" title={r.payment_journal_number ?? ''}>{t('pay.run.paidOn', { date: r.paid_date })}</span>
                    ) : r.status !== 'POSTED' ? '' : canPay && r.journal_id && Number(r.net_total) > 0 ? (
                      <button className="button secondary" type="button" onClick={() => { setPaying(r.id); setCreating(null); }}>{t('pay.pay.button')}</button>
                    ) : (
                      <span className="state tone-neutral">{t('pay.run.unpaid')}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Payroll's liabilities against the ledger. */
export function PayrollLedgerPanel({ r, controls }: { r: PayrollReconciliation | null; controls: ReactNode }) {
  const { t, locale } = useLocale();
  const state = r ? payrollState(r) : null;
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('pay.rec.title')}</h2>
        {controls}
      </div>
      {!r && <p className="error" role="alert">{t('pay.rec.loadFailed')}</p>}
      {r && state && <>
        <p className="muted">{t('pay.rec.intro')} {t('cash.currency', { currency: r.currency })}</p>
        <div className="panel-head">
          <h3>{t('pay.rec.liabilities')}</h3>
          <span className={`state ${STATE_TONE[state]}`}>{t(`cash.state.${state}`)}</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('cash.col.account')}</th><th className="number">{t('pay.run.net')}</th><th className="number">{t('pay.run.deductions')}</th>
                <th className="number">{t('pay.run.contributions')}</th><th className="number">{t('pay.rec.payroll')}</th>
                <th className="number">{t('p4.rec.ledger')}</th><th className="number">{t('cash.difference')}</th>
              </tr>
            </thead>
            <tbody>
              {r.accounts.map((a) => (
                <tr key={a.accountId}>
                  <td><span className="account-code">{a.code}</span> {a.name}</td>
                  <td className="number">{formatAmount(a.netPay)}</td><td className="number">{formatAmount(a.deductions)}</td>
                  <td className="number">{formatAmount(a.contributions)}</td><td className="number">{formatAmount(a.register)}</td>
                  <td className="number">{formatAmount(a.ledger)}</td><td className="number">{formatAmount(a.difference)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colSpan={4}>{t('pay.run.total')}</th><td className="number">{formatAmount(r.register)}</td>
                <td className="number">{formatAmount(r.ledgerBalance)}</td><td className="number">{formatAmount(r.difference)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <div className="table-wrap">
          <table>
            <tbody>
              <tr><th scope="row">{t('pay.rec.unpaid')}</th><td className="number">{formatAmount(r.unpaidNetPay)}</td></tr>
              <tr><th scope="row">{t('pay.rec.other')}</th><td className="number">{formatAmount(r.otherEntriesTotal)}</td></tr>
              <tr><th scope="row">{t('cash.unexplained')}</th><td className="number"><strong>{formatAmount(r.unexplained)}</strong></td></tr>
            </tbody>
          </table>
        </div>
        {r.otherEntries.length > 0 && (
          <>
            <h3>{t('pay.rec.other')}</h3>
            <p className="muted">{t('pay.rec.otherHelp')}</p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('cash.col.date')}</th><th>{t('cash.col.journal')}</th><th>{t('cash.col.source')}</th>
                    <th>{t('cash.col.description')}</th><th>{t('cash.col.account')}</th><th className="number">{t('cash.col.amount')}</th>
                  </tr>
                </thead>
                <tbody>
                  {r.otherEntries.map((e) => (
                    <tr key={`${e.journalId}-${e.accountCode}`}>
                      <td className="nowrap">{e.accountingDate}</td><td className="nowrap">{e.journalNumber}</td><td>{describeSource(e.source, locale)}</td>
                      <td>{e.description ?? ''}</td><td><span className="account-code">{e.accountCode}</span></td><td className="number">{formatAmount(e.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {r.unpostedRuns.length > 0 && (
          <>
            <h3>{t('pay.rec.unposted')}</h3>
            <p className="muted">{t('pay.rec.unpostedHelp')}</p>
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('cash.col.date')}</th><th>{t('pay.run.number')}</th><th className="number">{t('pay.run.gross')}</th><th className="number">{t('pay.run.net')}</th></tr></thead>
                <tbody>
                  {r.unpostedRuns.map((u) => (
                    <tr key={u.runId}>
                      <td className="nowrap">{u.payrollDate}</td><td><span className="account-code">{u.runNumber}</span></td>
                      <td className="number">{formatAmount(u.gross)}</td><td className="number">{formatAmount(u.net)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </>}
    </section>
  );
}
