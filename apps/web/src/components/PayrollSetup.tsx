'use client';

import { FormDialog } from './FormDialog';
import { LebanonIndemnityNote, LebanonNoticeNote } from './LebanonPackPanel';
import { Landmark, ListPlus, Plus, Printer, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { formatAmount } from '../lib/amounts';
import { errorText } from '../lib/api-error';
import { accountName, postableAccounts, type Account } from '../lib/fx-revaluation';
import {
  CALCULATIONS_FOR, ELEMENT_KINDS, blankElement, elementSummary, createElement, createRemittance, elementForm, elementRequest, getEmployee,
  employeeChanges, listElements, listRemittances, removeEmployeeItem, setEmployeeItem, terminateEmployee, updateElement, updateEmployee,
  type ElementForm, type ElementProblem, type EmployeeDetail, type PayElement, type Remittances,
} from '../lib/payroll';
import { today } from '../lib/reconciliation';
import { remittancePrintHref } from '../lib/remittance-print';
import { EmployeeClearancePanel } from './EmployeeClearance';
import { EmptyState } from './EmptyState';
import { LebanonPackPanel } from './LebanonPackPanel';
import { ConfirmButton } from './ConfirmButton';
import { Hidden } from './Hidden';
import { useSession } from './SessionProvider';
import { can } from '../lib/access';
import { LoadProblem } from './LoadProblem';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { useLoads } from '../lib/use-loads';

type Notify = (text: string, ok: boolean) => void;
type Common = { token: string | null; entityId: string; notify: Notify; onChanged: () => Promise<void> };

/** How a pay item is worked out, in a few words: "200.00", "3% of gross, up to 5,000.00", "table of 2 brackets". */
export function useElementSummary() {
  const { t } = useLocale();
  return (e: Pick<PayElement, 'calculation' | 'amount' | 'rate' | 'ceiling' | 'brackets' | 'roundUpTo'>) => elementSummary(e, t);
}

/** The field a pay item's problem is about; for the tax table, the first row that is wrong. */
function wrongItemField(form: ElementForm, problem: ElementProblem): string {
  const typed = form.brackets.map((b, i) => ({ ...b, i })).filter((b) => b.upTo.trim() || b.rate.trim());
  switch (problem) {
    case 'amount': return form.calculation === 'BRACKETS' ? 'allowance' : 'amount';
    case 'rate': return form.calculation === 'HOURLY' ? 'premium' : 'rate';
    case 'roundUpTo': return 'round-up';
    case 'sortOrder': return 'order';
    case 'brackets': return `b-rate-${typed.find((b) => !(b.rate.trim() !== '' && Number(b.rate) >= 0 && Number(b.rate) <= 100))?.i ?? 0}`;
    case 'bracketOrder': return `b-up-${typed.find((b, n) => (b.upTo.trim() ? !(Number(b.upTo) > Number(typed[n - 1]?.upTo ?? 0)) : n < typed.length - 1))?.i ?? 0}`;
    default: return problem;
  }
}

/** The company's pay items: earnings, deductions and employer contributions, with the rates the company sets. */
export function PayItemsPanel({ token, entityId, notify, onChanged, canManage }: Common & { canManage: boolean }) {
  const [items, setItems] = useState<PayElement[] | null>(null);
  const [form, setForm] = useState<ElementForm | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();
  const summary = useElementSummary();
  const loads = useLoads();
  const { settle } = loads;

  const load = useCallback(async () => { setItems(await settle('listElements', listElements(token, entityId), [])); }, [token, entityId, settle]);
  useEffect(() => { void load(); }, [load]);
  const set = (change: Partial<ElementForm>) => setForm((f) => (f ? { ...f, ...change } : f));

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    const request = elementRequest(form, Boolean(editingId));
    if ('problem' in request) { setProblem(problemIn(wrongItemField(form, request.problem), t(`pi.problem.${request.problem}`))); return; }
    setProblem('');
    setBusy(true);
    try {
      if (editingId) await updateElement(token, entityId, editingId, request.body);
      else await createElement(token, entityId, request.body);
      notify(t('pi.saved', { code: form.code.trim() }), true);
      setForm(null);
      setEditingId(null);
      await Promise.all([load(), onChanged()]);
    } catch (e) {
      setProblem(errorText(e, t, t('pi.failed')));
    } finally {
      setBusy(false);
    }
  }

  async function accept(e: PayElement) {
    setBusy(true);
    try {
      await updateElement(token, entityId, e.id, { source: null });
      notify(t('lp.accepted', { code: e.code }), true);
      await load();
    } catch (err) {
      notify(errorText(err, t, t('pi.failed')), false);
    } finally {
      setBusy(false);
    }
  }

  const addButton = canManage && (
    <button className="button secondary" type="button" onClick={() => { setForm(blankElement()); setEditingId(null); setProblem(''); }}>
      <Plus size={16} aria-hidden="true" /> {t('pi.add')}
    </button>
  );
  const percent = form && (form.calculation === 'PERCENT_OF_BASIC' || form.calculation === 'PERCENT_OF_GROSS');

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('pi.title')} {items && <span className="tab-count">{items.length}</span>}</h2>
        {items && items.length > 0 && addButton}
      </div>
      <LoadProblem loads={loads} />
      <p className="muted">{t('pi.intro')}</p>
      {form && (
        <FormDialog title={editingId ? t('pi.editTitle', { code: form.code }) : t('pi.add')} onClose={() => { setForm(null); setEditingId(null); }}>
          <form className="form" onSubmit={(e) => void save(e)} noValidate aria-label={editingId ? t('pi.editTitle', { code: form.code }) : t('pi.add')}>
            <div className="field"><label htmlFor="pi-code">{t('pi.code')}</label><input id="pi-code" maxLength={50} value={form.code} disabled={Boolean(editingId)} onChange={(e) => set({ code: e.target.value })} autoFocus /></div>
            <div className="field"><label htmlFor="pi-name">{t('pi.name')}</label><input id="pi-name" maxLength={200} value={form.name} onChange={(e) => set({ name: e.target.value })} /></div>
            <div className="field"><label htmlFor="pi-name-ar">{t('pi.nameAr')}</label><input id="pi-name-ar" dir="rtl" maxLength={200} value={form.nameAr} onChange={(e) => set({ nameAr: e.target.value })} /></div>
            <div className="field">
              <label htmlFor="pi-kind">{t('pi.kind')}</label>
              <select id="pi-kind" value={form.kind} disabled={Boolean(editingId)} onChange={(e) => {
                const kind = e.target.value as ElementForm['kind'];
                set({ kind, calculation: CALCULATIONS_FOR[kind].includes(form.calculation) ? form.calculation : 'FIXED' });
              }}>
                {ELEMENT_KINDS.map((k) => <option key={k} value={k}>{t(`pi.kind.${k}`)}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="pi-calc">{t('pi.calculation')}</label>
              <select id="pi-calc" value={form.calculation} disabled={Boolean(editingId)} onChange={(e) => set({ calculation: e.target.value as ElementForm['calculation'] })}>
                {CALCULATIONS_FOR[form.kind].map((c) => <option key={c} value={c}>{t(`pi.calc.${c}`)}</option>)}
              </select>
            </div>
            {form.calculation === 'FIXED' && (
              <div className="field"><label htmlFor="pi-amount">{t('pi.amount')}</label><input id="pi-amount" type="number" min="0" step="0.01" value={form.amount} onChange={(e) => set({ amount: e.target.value })} /></div>
            )}
            {form.calculation === 'HOURLY' && (
              <>
                <div className="field"><label htmlFor="pi-hours">{t('pi.hoursPerMonth')}</label><input id="pi-hours" type="number" min="0" step="0.01" value={form.amount} onChange={(e) => set({ amount: e.target.value })} /></div>
                <div className="field"><label htmlFor="pi-premium">{t('pi.premium')}</label><input id="pi-premium" type="number" min="0" max="100" step="0.0001" value={form.rate} onChange={(e) => set({ rate: e.target.value })} /></div>
                <p className="muted full-line">{t('pi.hourlyHelp')}</p>
              </>
            )}
            {percent && (
              <>
                <div className="field"><label htmlFor="pi-rate">{t('pi.rate')}</label><input id="pi-rate" type="number" min="0" max="100" step="0.0001" value={form.rate} onChange={(e) => set({ rate: e.target.value })} /></div>
                <div className="field"><label htmlFor="pi-ceiling">{t('pi.ceiling')}</label><input id="pi-ceiling" type="number" min="0" step="0.01" value={form.ceiling} onChange={(e) => set({ ceiling: e.target.value })} /></div>
              </>
            )}
            {form.calculation === 'BRACKETS' && (
              <fieldset className="full-line brackets">
                <legend>{t('pi.brackets')}</legend>
                <p className="muted">{t('pi.bracketsHelp')}</p>
                <div className="field"><label htmlFor="pi-allowance">{t('pi.allowance')}</label><input id="pi-allowance" type="number" min="0" step="0.01" value={form.amount} onChange={(e) => set({ amount: e.target.value })} /></div>
                <div className="field"><label htmlFor="pi-round-up">{t('pi.roundUpTo')}</label><input id="pi-round-up" type="number" min="0" step="0.01" value={form.roundUpTo} onChange={(e) => set({ roundUpTo: e.target.value })} /></div>
                {form.brackets.map((b, i) => (
                  <div className="bracket-row" key={i}>
                    <label htmlFor={`pi-b-up-${i}`}>{t('pi.upTo')}</label>
                    <input id={`pi-b-up-${i}`} type="number" min="0" step="0.01" placeholder={t('pi.noLimit')} value={b.upTo}
                      onChange={(e) => set({ brackets: form.brackets.map((x, j) => (j === i ? { ...x, upTo: e.target.value } : x)) })} />
                    <label htmlFor={`pi-b-rate-${i}`}>{t('pi.rate')}</label>
                    <input id={`pi-b-rate-${i}`} type="number" min="0" max="100" step="0.0001" value={b.rate}
                      onChange={(e) => set({ brackets: form.brackets.map((x, j) => (j === i ? { ...x, rate: e.target.value } : x)) })} />
                    <button className="button secondary small" type="button" disabled={form.brackets.length === 1} aria-label={t('pi.removeBracket', { n: i + 1 })}
                      onClick={() => set({ brackets: form.brackets.filter((_, j) => j !== i) })}><Trash2 size={14} aria-hidden="true" /></button>
                  </div>
                ))}
                <button className="button secondary small" type="button" disabled={form.brackets.length >= 20} onClick={() => set({ brackets: [...form.brackets, { upTo: '', rate: '' }] })}>
                  <ListPlus size={14} aria-hidden="true" /> {t('pi.addBracket')}
                </button>
              </fieldset>
            )}
            {form.kind === 'DEDUCTION' && form.calculation !== 'BRACKETS' && (
              <label className="checkbox full-line"><input type="checkbox" checked={form.preTax} onChange={(e) => set({ preTax: e.target.checked })} /> {t('pi.preTax')}</label>
            )}
            {form.kind === 'EARNING' && (
              <>
                <label className="checkbox full-line"><input type="checkbox" checked={form.taxable} onChange={(e) => set({ taxable: e.target.checked })} /> {t('pi.taxable')}</label>
                <label className="checkbox full-line"><input type="checkbox" checked={form.inGrossBase} onChange={(e) => set({ inGrossBase: e.target.checked })} /> {t('pi.inGrossBase')}</label>
              </>
            )}
            <label className="checkbox full-line"><input type="checkbox" checked={form.appliesToAll} onChange={(e) => set({ appliesToAll: e.target.checked })} /> {t('pi.appliesToAll')}</label>
            <div className="field"><label htmlFor="pi-order">{t('pi.order')}</label><input id="pi-order" type="number" min="0" max="9999" step="1" value={form.sortOrder} onChange={(e) => set({ sortOrder: e.target.value })} /></div>
            {editingId && <label className="checkbox full-line"><input type="checkbox" checked={form.isActive} onChange={(e) => set({ isActive: e.target.checked })} /> {t('pi.active')}</label>}
            <FormProblem problem={problem} form="pi" />
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('pi.save')}</button>
              <button className="button secondary" type="button" onClick={() => { setForm(null); setEditingId(null); }}>{t('p4.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
      {items && items.length === 0 && <EmptyState icon={ListPlus} title={t('pi.none')} action={addButton || undefined}>{t('pi.noneBody')}</EmptyState>}
      {items && items.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>{t('pi.code')}</th><th>{t('pi.name')}</th><th>{t('pi.kind')}</th><th>{t('pi.calculation')}</th><th>{t('pi.who')}</th><th>{t('p4.col.status')}</th>{canManage && <th><span className="visually-hidden">{t('pr.lineActions')}</span></th>}</tr>
            </thead>
            <tbody>
              {items.map((e) => (
                <tr key={e.id}>
                  <td><span className="account-code">{e.code}</span></td>
                  <td>{(locale === 'ar' && e.nameAr) || e.name}{e.preTax && <span className="muted"> · {t('pi.preTaxShort')}</span>}{e.taxable === false && <span className="muted"> · {t('pi.untaxedShort')}</span>}{e.inGrossBase === false && <span className="muted"> · {t('pi.outOfGrossBaseShort')}</span>}{e.source && <> <span className="tag tone-warning" title={e.source}>{t('lp.notReviewed')}</span></>}</td>
                  <td>{t(`pi.kind.${e.kind}`)}</td>
                  <td>{summary(e)}</td>
                  <td>{e.appliesToAll ? t('pi.everyone') : t('pi.some')}</td>
                  <td><span className={`state ${e.isActive ? 'tone-success' : 'tone-neutral'}`}>{e.isActive ? t('pi.active') : t('pi.inactive')}</span></td>
                  {canManage && (
                    <td className="row-actions">
                      {e.source && (
                        <button className="button secondary small" type="button" disabled={busy} title={e.source} onClick={() => void accept(e)}>{t('lp.accept')}</button>
                      )}
                      <button className="button secondary small" type="button" onClick={() => { setForm(elementForm(e)); setEditingId(e.id); setProblem(''); }}>{t('pr.change')}</button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canManage && <LebanonPackPanel token={token} entityId={entityId} part="payrollItems" onLoaded={async () => { await Promise.all([load(), onChanged()]); }} />}
    </section>
  );
}

/** One employee: changing their details, ending the contract, and the pay items they are paid with. */
export function EmployeeEditor({ token, entityId, notify, onChanged, employeeId, canManage, canManageItems, onClose }: Common & {
  employeeId: string; canManage: boolean; canManageItems: boolean; onClose: () => void;
}) {
  const { access } = useSession();
  const seesPay = can(access, 'seePay');
  const seesPersonal = can(access, 'seePersonalDetails');
  // What the editor cannot show it does not offer to change.
  const changesPay = seesPay && can(access, 'changePay');
  const changesPersonal = seesPersonal && can(access, 'changePersonalDetails');
  const changesItems = canManageItems && changesPay;
  const [employee, setEmployee] = useState<EmployeeDetail | null>(null);
  const [elements, setElements] = useState<PayElement[]>([]);
  const [giving, setGiving] = useState(false);
  const [details, setDetails] = useState<Record<string, string> | null>(null);
  /** The form as it was opened: only what changed since is saved. */
  const [opened, setOpened] = useState<Record<string, string>>({});
  const [ending, setEnding] = useState<{ endDate: string; reason: string } | null>(null);
  const [assign, setAssign] = useState<{ elementId: string; value: string; excluded: boolean }>({ elementId: '', value: '', excluded: false });
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();

  const loads = useLoads();
  const { settle } = loads;
  const load = useCallback(async () => {
    const [e, list] = await Promise.all([getEmployee(token, entityId, employeeId), settle('listElements', listElements(token, entityId), [])]);
    setEmployee(e);
    setElements(list);
  }, [token, entityId, employeeId, settle]);
  useEffect(() => { void load().catch((e: unknown) => setProblem(errorText(e, t, t('pe.loadFailed')))); }, [load, t]);

  async function act(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    setProblem('');
    try {
      await work();
      notify(done, true);
      await Promise.all([load(), onChanged()]);
      return true;
    } catch (e) {
      setProblem(errorText(e, t, t('pe.failed')));
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!employee) return <section className="panel">{problem ? <FormProblem problem={problem} form="pe" className="error" /> : <p className="muted" role="status">{t('pr.loading')}</p>}</section>;
  const active = employee.employment_status === 'ACTIVE';
  const chosen = elements.find((e) => e.id === assign.elementId);
  const field = (key: string, label: string, props: Record<string, unknown> = {}) => (
    <div className="field" key={key}>
      <label htmlFor={`pe-${key}`}>{label}</label>
      <input id={`pe-${key}`} value={details?.[key] ?? ''} onChange={(e) => setDetails((d) => (d ? { ...d, [key]: e.target.value } : d))} {...props} />
    </div>
  );

  return (
    <section className="panel" aria-label={t('pe.title', { number: employee.employee_number })}>
      <div className="panel-head">
        <h2>{t('pe.title', { number: employee.employee_number })} <span className={`state ${active ? 'tone-success' : 'tone-neutral'}`}>{active ? t('pay.emp.active') : t('pe.ended')}</span></h2>
        <button className="button secondary" type="button" onClick={onClose}>{t('pr.close')}</button>
      </div>
      <LoadProblem loads={loads} />
      <dl className="facts">
        <dt>{t('pay.emp.name')}</dt><dd>{employee.first_name} {employee.last_name}{employee.name_ar ? <> · <bdi>{employee.name_ar}</bdi></> : null}</dd>
        {employee.job_title && (<><dt>{t('pe.jobTitle')}</dt><dd>{employee.job_title}</dd></>)}
        <dt>{t('pay.emp.start')}</dt><dd>{employee.contract_start_date}</dd>
        {employee.contract_end_date && (<><dt>{t('pe.end')}</dt><dd>{employee.contract_end_date}</dd></>)}
        {employee.termination_reason && (<><dt>{t('pe.reason')}</dt><dd>{employee.termination_reason}</dd></>)}
        <dt>{t('pay.emp.salary')}</dt><dd>{seesPay ? formatAmount(employee.gross_salary) : <Hidden />}</dd>
        {!seesPersonal && (<><dt>{t('pe.ssn')}</dt><dd><Hidden /></dd><dt>{t('pe.bank')}</dt><dd><Hidden /></dd></>)}
        {employee.social_security_number && (<><dt>{t('pe.ssn')}</dt><dd>{employee.social_security_number}</dd></>)}
        {employee.bank_account_ref && (<><dt>{t('pe.bank')}</dt><dd>{employee.bank_account_ref}</dd></>)}
      </dl>
      <FormProblem problem={problem} form="pe" className="error" />
      {!active && <EmployeeClearancePanel token={token} entityId={entityId} employeeId={employeeId} version={employee.contract_end_date ?? ''} />}
      {canManage && active && (
        <div className="actions">
          <button className="button secondary" type="button" onClick={() => { const form = {
            firstName: employee.first_name, lastName: employee.last_name, nameAr: employee.name_ar ?? '', jobTitle: employee.job_title ?? '',
            contractEndDate: employee.contract_end_date ?? '',
            ...(changesPay ? { grossSalary: String(Number(employee.gross_salary)) } : {}),
            ...(changesPersonal ? { socialSecurityNumber: employee.social_security_number ?? '', bankAccountRef: employee.bank_account_ref ?? '' } : {}),
          }; setOpened(form); setDetails(form); }}>{t('pe.edit')}</button>
          <button className="button secondary" type="button" onClick={() => setEnding({ endDate: today(), reason: '' })}>{t('pe.endContract')}</button>
        </div>
      )}
      {details && (
        <FormDialog title={t('pe.edit')} onClose={() => setDetails(null)}>
          <form className="form" noValidate onSubmit={(e) => {
            e.preventDefault();
            void act(() => updateEmployee(token, entityId, employeeId, employeeChanges(opened, details)), t('pe.saved', { number: employee.employee_number })).then((ok) => { if (ok) setDetails(null); });
          }}>
            {field('firstName', t('pay.emp.first'), { maxLength: 100 })}
            {field('lastName', t('pay.emp.last'), { maxLength: 100 })}
            {field('nameAr', t('pe.nameAr'), { maxLength: 200, dir: 'rtl' })}
            {field('jobTitle', t('pe.jobTitle'), { maxLength: 200 })}
            {changesPay && field('grossSalary', t('pay.emp.salary'), { type: 'number', min: 0, step: '0.01' })}
            {field('contractEndDate', t('pe.contractEnd'), { type: 'date' })}
            {changesPersonal && field('socialSecurityNumber', t('pe.ssn'), { maxLength: 100 })}
            {changesPersonal && field('bankAccountRef', t('pe.bank'), { maxLength: 100 })}
            {changesPay && <p className="muted full-line">{t('pe.salaryNote')}</p>}
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('pe.save')}</button>
              <button className="button secondary" type="button" onClick={() => setDetails(null)}>{t('p4.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
      {ending && (
        <FormDialog title={t('pe.endContract')} onClose={() => setEnding(null)}>
          <form className="form" noValidate onSubmit={(e) => {
            e.preventDefault();
            if (!ending.reason.trim()) { setProblem(problemIn('end-reason', t('pr.reasonNeeded'))); return; }
            void act(() => terminateEmployee(token, entityId, employeeId, { endDate: ending.endDate, reason: ending.reason.trim() }), t('pe.endedDone', { number: employee.employee_number }))
              .then((ok) => { if (ok) setEnding(null); });
          }}>
            <div className="field"><label htmlFor="pe-end-date">{t('pe.end')}</label><input id="pe-end-date" type="date" value={ending.endDate} onChange={(e) => setEnding({ ...ending, endDate: e.target.value })} /></div>
            <div className="field"><label htmlFor="pe-end-reason">{t('pe.reason')}</label><input id="pe-end-reason" maxLength={500} value={ending.reason} onChange={(e) => setEnding({ ...ending, reason: e.target.value })} autoFocus /></div>
            <p className="muted full-line">{t('pe.endNote')}</p>
            <LebanonNoticeNote token={token} entityId={entityId} startDate={employee.contract_start_date} endDate={ending.endDate} />
            {employee.gross_salary !== null && (
              <LebanonIndemnityNote token={token} entityId={entityId} startDate={employee.contract_start_date} endDate={ending.endDate} monthlyWage={employee.gross_salary} />
            )}
            <EmployeeClearancePanel token={token} entityId={entityId} employeeId={employeeId} version="ending" />
            <div className="actions">
              <button className="button danger" type="submit" disabled={busy}>{t('pe.endContract')}</button>
              <button className="button secondary" type="button" onClick={() => setEnding(null)}>{t('p4.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}

      <h3>{t('pe.items')}</h3>
      <p className="muted">{employee.items.length ? employee.items.map((i) => (locale === 'ar' && i.nameAr) || i.name).join(' · ') : t('pe.noItems')}</p>
      {employee.assignments.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>{t('pi.code')}</th><th>{t('pi.name')}</th><th>{t('pe.own')}</th>{changesItems && <th><span className="visually-hidden">{t('pr.lineActions')}</span></th>}</tr></thead>
            <tbody>
              {employee.assignments.map((a) => (
                <tr key={a.elementId}>
                  <td><span className="account-code">{a.code}</span></td>
                  <td>{(locale === 'ar' && a.nameAr) || a.name}</td>
                  <td>{a.excluded ? t('pe.excluded') : !seesPay ? <Hidden /> : a.amount !== null ? formatAmount(a.amount) : a.rate !== null ? `${Number(a.rate)}%` : t('pe.itemDefault')}</td>
                  {changesItems && (
                    <td className="row-actions">
                      <ConfirmButton className="button secondary small" disabled={busy} label={t('pe.removeItem', { code: a.code })} question={t('pe.removeItemAsk', { code: a.code })}
                        onConfirm={() => void act(() => removeEmployeeItem(token, entityId, employeeId, a.elementId), t('pe.itemRemoved', { code: a.code }))}>
                        <Trash2 size={14} aria-hidden="true" />
                      </ConfirmButton>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {changesItems && elements.length > 0 && (
        <div className="actions">
          <button className="button secondary" type="button" onClick={() => { setProblem(''); setGiving(true); }}><Plus size={16} aria-hidden="true" /> {t('pe.giveItem')}</button>
        </div>
      )}
      {changesItems && giving && (
        <FormDialog title={t('pe.giveItem')} onClose={() => setGiving(false)}>
          <form className="form" noValidate onSubmit={(e) => {
            e.preventDefault();
            if (!chosen) return;
            const value = assign.value.trim();
            const body = assign.excluded ? { excluded: true }
              : chosen.calculation === 'FIXED' || chosen.calculation === 'BRACKETS' || chosen.calculation === 'HOURLY' ? { amount: value || null }
              : { rate: value || null };
            void act(() => setEmployeeItem(token, entityId, employeeId, chosen.id, body), t('pe.itemSaved', { code: chosen.code }))
              .then((ok) => { if (ok) { setAssign({ elementId: '', value: '', excluded: false }); setGiving(false); } });
          }}>
            <div className="field">
              <label htmlFor="pe-item">{t('pe.giveItem')}</label>
              <select id="pe-item" value={assign.elementId} onChange={(e) => setAssign({ elementId: e.target.value, value: '', excluded: false })}>
                <option value="">{t('pe.chooseItem')}</option>
                {elements.filter((e) => e.isActive).map((e) => <option key={e.id} value={e.id}>{e.code} · {(locale === 'ar' && e.nameAr) || e.name}</option>)}
              </select>
            </div>
            {chosen && !assign.excluded && (
              <div className="field">
                <label htmlFor="pe-item-value">{chosen.calculation === 'FIXED' ? t('pe.ownAmount') : chosen.calculation === 'BRACKETS' ? t('pe.ownAllowance') : chosen.calculation === 'HOURLY' ? t('pe.ownHours') : t('pe.ownRate')}</label>
                <input id="pe-item-value" type="number" min="0" step={chosen.calculation === 'PERCENT_OF_BASIC' || chosen.calculation === 'PERCENT_OF_GROSS' ? '0.0001' : '0.01'} placeholder={chosen.calculation === 'HOURLY' ? String(Number(chosen.amount)) : chosen.calculation === 'FIXED' || chosen.calculation === 'BRACKETS' ? formatAmount(chosen.amount) : String(Number(chosen.rate))}
                  value={assign.value} onChange={(e) => setAssign({ ...assign, value: e.target.value })} />
              </div>
            )}
            {chosen?.appliesToAll && (
              <label className="checkbox full-line"><input type="checkbox" checked={assign.excluded} onChange={(e) => setAssign({ ...assign, excluded: e.target.checked })} /> {t('pe.exclude')}</label>
            )}
            <div className="actions">
              <button className="button" type="submit" disabled={busy || !chosen}>{t('pe.saveItem')}</button>
              <button className="button secondary" type="button" onClick={() => setGiving(false)}>{t('p4.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
    </section>
  );
}

/** Paying deductions and contributions over to the authorities, and what is still owed. */
export function RemittancesPanel({ token, entityId, notify, onChanged, chart, canRemit, version }: Common & {
  chart: Account[] | null; canRemit: boolean; version: number;
}) {
  const [data, setData] = useState<Remittances | null>(null);
  const [form, setForm] = useState<{ kind: 'DEDUCTIONS' | 'CONTRIBUTIONS'; paymentDate: string; amount: string; paidFromAccountId: string; reference: string; key: string } | null>(null);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();
  const loads = useLoads();
  const { settle } = loads;
  const load = useCallback(async () => { setData(await settle('listRemittances', listRemittances(token, entityId), null)); }, [token, entityId, settle]);
  useEffect(() => { void load(); }, [load, version]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    if (!form.paidFromAccountId) { setProblem(problemIn('from', t('pay.pay.chooseAccount'))); return; }
    if (!(Number(form.amount) > 0)) { setProblem(problemIn('amount', t('rm.problem.amount'))); return; }
    setBusy(true);
    setProblem('');
    try {
      await createRemittance(token, entityId, {
        kind: form.kind, paymentDate: form.paymentDate, amount: form.amount.trim(), paidFromAccountId: form.paidFromAccountId,
        idempotencyKey: form.key, ...(form.reference.trim() ? { reference: form.reference.trim() } : {}),
      });
      notify(t('rm.saved', { amount: formatAmount(form.amount) }), true);
      setForm(null);
      await Promise.all([load(), onChanged()]);
    } catch (e) {
      setProblem(errorText(e, t, t('rm.failed')));
    } finally {
      setBusy(false);
    }
  }

  const owed = (kind: 'DEDUCTIONS' | 'CONTRIBUTIONS') => (data ? (kind === 'DEDUCTIONS' ? data.outstanding.deductions : data.outstanding.contributions) : '0');
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('rm.title')}</h2>
        {canRemit && (
          <button className="button secondary" type="button" onClick={() => setForm({
            kind: 'DEDUCTIONS', paymentDate: today(), amount: String(Math.max(0, Number(owed('DEDUCTIONS')))), paidFromAccountId: '', reference: '', key: `ui-remit-${Date.now()}`,
          })}>
            <Landmark size={16} aria-hidden="true" /> {t('rm.add')}
          </button>
        )}
      </div>
      <LoadProblem loads={loads} />
      <p className="muted">{t('rm.intro')}</p>
      {data && (
        <dl className="facts">
          <dt>{t('rm.owedDeductions')}</dt><dd>{formatAmount(data.outstanding.deductions)}</dd>
          <dt>{t('rm.owedContributions')}</dt><dd>{formatAmount(data.outstanding.contributions)}</dd>
        </dl>
      )}
      {form && (
        <FormDialog title={t('rm.add')} onClose={() => setForm(null)}>
          <form className="form" onSubmit={(e) => void save(e)} noValidate>
            <div className="field">
              <label htmlFor="rm-kind">{t('rm.kind')}</label>
              <select id="rm-kind" value={form.kind} onChange={(e) => {
                const kind = e.target.value as 'DEDUCTIONS' | 'CONTRIBUTIONS';
                setForm({ ...form, kind, amount: String(Math.max(0, Number(owed(kind)))) });
              }}>
                <option value="DEDUCTIONS">{t('rm.kind.DEDUCTIONS')}</option>
                <option value="CONTRIBUTIONS">{t('rm.kind.CONTRIBUTIONS')}</option>
              </select>
            </div>
            <div className="field"><label htmlFor="rm-date">{t('pay.pay.date')}</label><input id="rm-date" type="date" value={form.paymentDate} onChange={(e) => setForm({ ...form, paymentDate: e.target.value })} /></div>
            <div className="field"><label htmlFor="rm-amount">{t('cash.col.amount')}</label><input id="rm-amount" type="number" min="0" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></div>
            <div className="field">
              <label htmlFor="rm-from">{t('pay.pay.from')}</label>
              <select id="rm-from" value={form.paidFromAccountId} onChange={(e) => setForm({ ...form, paidFromAccountId: e.target.value })}>
                <option value="">{t('fx.chooseAccount')}</option>
                {postableAccounts((chart ?? []).filter((a) => a.accountType === 'ASSET'), form.paymentDate, form.paidFromAccountId).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
              </select>
            </div>
            <div className="field"><label htmlFor="rm-ref">{t('rm.reference')}</label><input id="rm-ref" maxLength={200} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></div>
            <FormProblem problem={problem} form="rm" />
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('rm.save')}</button>
              <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('p4.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
      {data && data.remittances.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>{t('cash.col.date')}</th><th>{t('rm.kind')}</th><th>{t('rm.reference')}</th><th>{t('cash.col.journal')}</th><th className="number">{t('cash.col.amount')}</th><th><span className="visually-hidden">{t('valprint.print')}</span></th></tr></thead>
            <tbody>
              {data.remittances.map((r) => (
                <tr key={r.id}>
                  <td className="nowrap">{r.payment_date}</td><td>{t(`rm.kind.${r.kind}`)}</td><td>{r.reference ?? ''}</td>
                  <td className="nowrap">{r.journal_number}</td><td className="number">{formatAmount(r.amount)}</td>
                  <td className="row-actions">
                    <Link className="icon-button" href={remittancePrintHref(r.id)} aria-label={t('rmprint.printOf', { number: r.journal_number })} title={t('rmprint.printOf', { number: r.journal_number })}>
                      <Printer size={16} aria-hidden="true" />
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.remittances.length === 0 && <p className="muted">{t('rm.none')}</p>}
    </section>
  );
}
