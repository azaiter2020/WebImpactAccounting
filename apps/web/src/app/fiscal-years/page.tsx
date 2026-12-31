'use client';

import { Plus, Printer } from 'lucide-react';
import { errorText } from '../../lib/api-error';
import { FormEvent, Fragment, useEffect, useState } from 'react';
import { FormDialog } from '../../components/FormDialog';
import { ScreenMessage } from '../../components/ScreenMessage';
import { AppLink } from '../../components/AppLink';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { SessionNotice } from '../../components/SessionNotice';
import { can } from '../../lib/access';
import {
  addPeriod, canDelete, closeFiscalYear, createFiscalYear, deleteFiscalYear, describeResult, describeStates, getFiscalYear, isLocked,
  listEquityAccounts, listFiscalYears, lockFiscalYear, lockYearBlocker, previewFiscalYear, suggestRetainedEarnings, yearEndCloseBlocker,
  type EquityAccount,
  suggestNextPeriod, suggestNextYear, type FiscalYear, type FiscalYearDetail, type PeriodPlan,
} from '../../lib/fiscal-years';
import { localToday, periodLabel } from '../../lib/periods';

type Row =
  | { id: string; kind: 'add-period'; detail: FiscalYearDetail | null }
  | { id: string; kind: 'confirm-delete' }
  | { id: string; kind: 'confirm-lock' }
  | { id: string; kind: 'year-end-close'; detail: FiscalYearDetail | null; accounts: EquityAccount[] | null };


export default function FiscalYearsPage() {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  // Buttons the user's current permissions allow (all while unknown; the API decides anyway).
  const allowed = { manage: can(access, 'manageCalendar'), lock: can(access, 'lockPeriod'), yearEnd: can(access, 'yearEndClose') };
  const [years, setYears] = useState<FiscalYear[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [row, setRow] = useState<Row | null>(null);
  // The new-year form. Until the user edits it, year and start follow the latest fiscal year.
  const [adding, setAdding] = useState(false);
  const [touched, setTouched] = useState(false);
  const [form, setForm] = useState({ year: '', name: '', startDate: '', endDate: '', plan: 'MONTHLY' as PeriodPlan });

  async function reload() {
    const loaded = await listFiscalYears(token, entityId);
    setYears(loaded);
    return loaded;
  }

  useEffect(() => {
    if (!entityId) return;
    let current = true;
    listFiscalYears(token, entityId).then(
      (loaded) => { if (current) setYears(loaded); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fy.err.load'))); },
    );
    return () => { current = false; };
  }, [entityId, token, t]);

  useEffect(() => {
    if (!years || touched) return;
    const next = suggestNextYear(years, localToday(new Date()));
    setForm((f) => ({ ...f, year: String(next.year), startDate: next.startDate, endDate: '' }));
  }, [years, touched]);

  function edit(field: keyof typeof form, value: string) {
    setTouched(true);
    setForm((f) => {
      // A start still on the old year's 1 January moves with the year.
      if (field === 'year' && f.startDate === `${f.year}-01-01` && /^\d{4}$/.test(value)) {
        return { ...f, year: value, startDate: `${value}-01-01` };
      }
      return { ...f, [field]: value };
    });
  }

  const preview = years ? previewFiscalYear(form, years, locale) : null;

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview?.ok) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const created = await createFiscalYear(token, entityId, {
        year: Number(form.year),
        ...(form.name.trim() ? { name: form.name.trim() } : {}),
        startDate: preview.startDate,
        endDate: preview.endDate,
        periods: form.plan,
      });
      setNotice(t('fy.created', { name: created.name, n: created.periodCount }));
      setTouched(false);
      setForm({ year: '', name: '', startDate: '', endDate: '', plan: 'MONTHLY' });
      setAdding(false);
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('fy.err.create')));
    } finally {
      setBusy(false);
    }
  }

  async function remove(year: FiscalYear) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await deleteFiscalYear(token, entityId, year.id);
      setRow(null);
      setNotice(t('fy.deleted', { name: year.name }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('fy.err.delete')));
    } finally {
      setBusy(false);
    }
  }

  async function lock(year: FiscalYear) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const locked = await lockFiscalYear(token, entityId, year.id);
      setRow(null);
      setNotice(t('fy.locked', { name: locked.name, n: locked.periodCount }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('fy.err.lock')));
    } finally {
      setBusy(false);
    }
  }

  async function openYearEndClose(year: FiscalYear) {
    setError('');
    setNotice('');
    setRow({ id: year.id, kind: 'year-end-close', detail: null, accounts: null });
    try {
      const [detail, accounts] = await Promise.all([getFiscalYear(token, entityId, year.id), listEquityAccounts(token, entityId)]);
      setRow((r) => (r?.id === year.id && r.kind === 'year-end-close' ? { ...r, detail, accounts } : r));
    } catch (e) {
      setRow(null);
      setError(errorText(e, t, t('fy.err.prepareClose')));
    }
  }

  async function yearEndClose(year: FiscalYear, retainedEarningsAccountId: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await closeFiscalYear(token, entityId, year.id, retainedEarningsAccountId);
      setRow(null);
      setNotice(t('fy.closed', {
        journal: result.journalNumber, date: result.accountingDate, result: describeResult(result.netProfit, locale),
        n: result.accountsClosed, name: year.name,
      }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('fy.err.close')));
    } finally {
      setBusy(false);
    }
  }

  async function openAddPeriod(year: FiscalYear) {
    setError('');
    setNotice('');
    setRow({ id: year.id, kind: 'add-period', detail: null });
    try {
      const detail = await getFiscalYear(token, entityId, year.id);
      setRow((r) => (r?.id === year.id && r.kind === 'add-period' ? { ...r, detail } : r));
    } catch (e) {
      setRow(null);
      setError(errorText(e, t, t('fy.err.loadOne')));
    }
  }

  async function submitPeriod(year: FiscalYear, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get('name') ?? '').trim();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await addPeriod(token, entityId, {
        fiscalCalendarId: year.id,
        periodNumber: Number(data.get('periodNumber')),
        ...(name ? { name } : {}),
        startDate: String(data.get('startDate')),
        endDate: String(data.get('endDate')),
      });
      setNotice(t('fy.periodAdded', { name: year.name }));
      await reload();
      setRow({ id: year.id, kind: 'add-period', detail: await getFiscalYear(token, entityId, year.id) });
    } catch (e) {
      setError(errorText(e, t, t('fy.err.addPeriod')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <Sidebar active="fiscal-years" />
      <main className="main">
        <PageHeader screen="fiscal-years" title="Fiscal years" actionsClassName="no-print"
          actions={<>
            <button type="button" className="button secondary" disabled={!years || years.length === 0} onClick={() => globalThis.print()}>
              <Printer size={16} aria-hidden="true" /> {t('report.print')}
            </button>
            <AppLink className="button secondary" href="/periods">{t('fy.periods')}</AppLink>
            {allowed.manage && (
              <button type="button" className="button" onClick={() => { setError(''); setNotice(''); setAdding(true); }}>
                <Plus size={16} aria-hidden="true" /> {t('fy.new')}
              </button>
            )}
          </>} />

        <SessionNotice />
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {allowed.manage && adding && <FormDialog title={t('fy.new')} onClose={() => setAdding(false)}>
          <form className="form" onSubmit={create}>
            <div className="field">
              <label htmlFor="fy-year">{t('fy.year')}</label>
              <input id="fy-year" type="number" min={1900} max={2999} required value={form.year} onChange={(e) => edit('year', e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="fy-name">{t('fy.name')}</label>
              <input id="fy-name" maxLength={100} placeholder={form.year ? `FY${form.year}` : 'FY2027'} value={form.name} onChange={(e) => edit('name', e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="fy-start">{t('fy.starts')}</label>
              <input id="fy-start" type="date" value={form.startDate} onChange={(e) => edit('startDate', e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="fy-end">{t('fy.ends')}</label>
              <input id="fy-end" type="date" value={form.endDate || (preview?.ok ? preview.endDate : '')} onChange={(e) => edit('endDate', e.target.value)} />
            </div>
            <fieldset className="field full choice">
              <legend>{t('fy.periods')}</legend>
              <label><input type="radio" name="plan" checked={form.plan === 'MONTHLY'} onChange={() => edit('plan', 'MONTHLY')} /> {t('fy.planMonthly')}</label>
              <label><input type="radio" name="plan" checked={form.plan === 'NONE'} onChange={() => edit('plan', 'NONE')} /> {t('fy.planNone')}</label>
            </fieldset>
            <div className="field full preview" aria-live="polite">
              {preview && !preview.ok && <p className="error" role="alert">{preview.problem}</p>}
              {preview?.ok && (
                <>
                  <p>
                    <strong>{form.name.trim() || `FY${form.year}`}</strong>: {t('fy.previewDates', { start: preview.startDate, end: preview.endDate })}
                    {form.plan === 'MONTHLY' && t('fy.previewMonthly', { n: preview.periods.length })}.
                  </p>
                  {preview.warnings.map((w) => <p key={w} className="warning-text">{w}</p>)}
                  {preview.periods.length > 0 && (
                    <details>
                      <summary>{t('fy.showPeriods')}</summary>
                      <ol className="period-plan">
                        {preview.periods.map((p) => (
                          <li key={p.periodNumber}>{t('fy.planItem', { name: periodLabel(p, locale), start: p.startDate, end: p.endDate })}</li>
                        ))}
                      </ol>
                    </details>
                  )}
                </>
              )}
            </div>
            <div className="actions">
              <button className="button" type="submit" disabled={!token || !entityId || busy || !preview?.ok}>{t('fy.create')}</button>
              <button className="button secondary" type="button" onClick={() => setAdding(false)}>{t('fy.cancel')}</button>
            </div>
          </form>
        </FormDialog>}

        <section className="panel">
          <h2>{t('fy.list')}</h2>
          {years && years.length > 0 && <p className="print-only muted">{t('lst.printAsOf', { date: localToday(new Date()) })}</p>}
          {entityId && years && years.length === 0 && <p className="empty">{t('fy.none')}{allowed.manage && t('fy.createAbove')}</p>}
          {years && years.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('fy.name')}</th><th>{t('fy.col.dates')}</th><th>{t('fy.periods')}</th><th className="no-print" aria-label={t('fy.col.actions')} /></tr></thead>
                <tbody>
                  {years.map((year) => (
                    <Fragment key={year.id}>
                      <tr>
                        <td>
                          <strong>{year.name}</strong>
                          {isLocked(year) && <span className="state state-locked">{t('fy.lockedTag')}</span>}
                          {!year.isActive && <span className="status warning">{t('fy.inactive')}</span>}
                        </td>
                        <td className="date-range">{t('per.range', { start: year.startDate, end: year.endDate })}</td>
                        <td>{year.periodCount === 0 ? t('fy.noPeriods') : t('fy.periodsCell', { n: year.periodCount, states: describeStates(year.periodStates, locale) })}</td>
                        <td className="row-actions no-print">
                          <AppLink className="button secondary" href={`/periods#fiscal-year-${year.year}`}>{t('fy.periods')}</AppLink>
                          {allowed.manage && (
                            <button className="button secondary" type="button" disabled={!token || busy} onClick={() => void openAddPeriod(year)}>{t('fy.addPeriod')}</button>
                          )}
                          {year.periodCount > 0 && !isLocked(year) && (
                            <>
                              {allowed.yearEnd && (
                                <button className="button secondary" type="button" disabled={!token || busy}
                                  onClick={() => void openYearEndClose(year)}>{t('fy.yearEnd')}</button>
                              )}
                              {allowed.lock && (
                                <button className="button secondary" type="button" disabled={!token || busy}
                                  onClick={() => { setError(''); setNotice(''); setRow({ id: year.id, kind: 'confirm-lock' }); }}>{t('fy.lockYear')}</button>
                              )}
                            </>
                          )}
                          {allowed.manage && canDelete(year) && (
                            <button className="button secondary" type="button" disabled={!token || busy}
                              onClick={() => { setError(''); setNotice(''); setRow({ id: year.id, kind: 'confirm-delete' }); }}>{t('fy.delete')}</button>
                          )}
                        </td>
                      </tr>
                      {row?.id === year.id && row.kind === 'confirm-delete' && (
                        <tr className="inline-row no-print"><td colSpan={4}>
                          <div className="inline-form">
                            <span>{t('fy.confirmDelete', { name: year.name, n: year.periodCount })}</span>
                            <button className="button danger" type="button" disabled={busy} onClick={() => void remove(year)}>{t('fy.delete')}</button>
                            <button className="button secondary" type="button" onClick={() => setRow(null)}>{t('fy.cancel')}</button>
                          </div>
                        </td></tr>
                      )}
                      {row?.id === year.id && row.kind === 'confirm-lock' && (
                        <tr className="inline-row no-print"><td colSpan={4}>
                          <LockYearConfirmation year={year} blocker={lockYearBlocker(year, years, locale)} busy={busy}
                            onLock={() => void lock(year)} onCancel={() => setRow(null)} />
                        </td></tr>
                      )}
                      {row?.id === year.id && row.kind === 'year-end-close' && (
                        <tr className="inline-row no-print"><td colSpan={4}>
                          <YearEndCloseForm year={year} detail={row.detail} accounts={row.accounts} busy={busy}
                            onClose={(accountId) => void yearEndClose(year, accountId)} onCancel={() => setRow(null)} />
                        </td></tr>
                      )}
                      {row?.id === year.id && row.kind === 'add-period' && (
                          <AddPeriodForm year={year} detail={row.detail} busy={busy}
                            onSubmit={(event) => void submitPeriod(year, event)} onCancel={() => setRow(null)} />
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function AddPeriodForm({ year, detail, busy, onSubmit, onCancel }: {
  year: FiscalYear;
  detail: FiscalYearDetail | null;
  busy: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}) {
  const { t } = useLocale();
  if (!detail) return <p className="empty">{t('fy.loading', { name: year.name })}</p>;
  const next = suggestNextPeriod(detail);
  if (!next) {
    return (
      <div className="inline-form">
        <span>{t('fy.noRoom', { name: year.name })}</span>
        <button className="button secondary" type="button" onClick={onCancel}>{t('fy.close')}</button>
      </div>
    );
  }
  // key: fresh defaults after each period added.
  return (
    <FormDialog title={`${t('fy.addPeriod')}: ${year.name}`} onClose={onCancel}>
    <form className="form" onSubmit={onSubmit} key={`${next.periodNumber}-${next.startDate}`}>
      <div className="field"><label htmlFor={`pn-${year.id}`}>{t('fy.number')}</label>
      <input id={`pn-${year.id}`} name="periodNumber" type="number" min={1} max={13} required defaultValue={next.periodNumber} /></div>
      <div className="field"><label htmlFor={`pname-${year.id}`}>{t('fy.name')}</label>
      <input id={`pname-${year.id}`} name="name" maxLength={100} placeholder={t('per.periodN', { n: next.periodNumber })} /></div>
      <div className="field"><label htmlFor={`ps-${year.id}`}>{t('fy.from')}</label>
      <input id={`ps-${year.id}`} name="startDate" type="date" required min={year.startDate} max={year.endDate} defaultValue={next.startDate} /></div>
      <div className="field"><label htmlFor={`pe-${year.id}`}>{t('fy.to')}</label>
      <input id={`pe-${year.id}`} name="endDate" type="date" required min={year.startDate} max={year.endDate} defaultValue={next.endDate} /></div>
      <div className="actions">
        <button className="button" type="submit" disabled={busy}>{t('fy.addPeriod')}</button>
        <button className="button secondary" type="button" onClick={onCancel}>{t('fy.cancel')}</button>
      </div>
    </form>
    </FormDialog>
  );
}

function LockYearConfirmation({ year, blocker, busy, onLock, onCancel }: {
  year: FiscalYear;
  blocker: string | null;
  busy: boolean;
  onLock: () => void;
  onCancel: () => void;
}) {
  const { t } = useLocale();
  if (blocker) {
    return (
      <div className="inline-form">
        <span>{blocker}</span>
        <AppLink className="button secondary" href={`/periods#fiscal-year-${year.year}`}>{t('fy.periods')}</AppLink>
        <button className="button secondary" type="button" onClick={onCancel}>{t('fy.close')}</button>
      </div>
    );
  }
  return (
    <div className="inline-form">
      <span>
        <strong>{t('fy.lockAsk', { name: year.name })}</strong> {t('fy.lockExplain')}
      </span>
      <button className="button danger" type="button" disabled={busy} onClick={onLock}>{t('fy.lockName', { name: year.name })}</button>
      <button className="button secondary" type="button" onClick={onCancel}>{t('fy.cancel')}</button>
    </div>
  );
}

function YearEndCloseForm({ year, detail, accounts, busy, onClose, onCancel }: {
  year: FiscalYear;
  detail: FiscalYearDetail | null;
  accounts: EquityAccount[] | null;
  busy: boolean;
  onClose: (retainedEarningsAccountId: string) => void;
  onCancel: () => void;
}) {
  const [accountId, setAccountId] = useState('');
  const { locale, t } = useLocale();
  const suggested = accounts ? suggestRetainedEarnings(accounts) : '';
  const chosen = accountId || suggested;
  if (!detail || !accounts) return <p className="empty">{t('fy.loading', { name: year.name })}</p>;

  const blocker = yearEndCloseBlocker(detail, locale);
  if (blocker || accounts.length === 0) {
    return (
      <div className="inline-form">
        <span>{blocker ?? t('fy.noEquity')}</span>
        {blocker && <AppLink className="button secondary" href={`/periods#fiscal-year-${year.year}`}>{t('fy.periods')}</AppLink>}
        <button className="button secondary" type="button" onClick={onCancel}>{t('fy.close')}</button>
      </div>
    );
  }
  return (
    <form className="inline-form" onSubmit={(event) => { event.preventDefault(); if (chosen) onClose(chosen); }}>
      <span className="muted full-line">
        {t('fy.closeExplain', { date: year.endDate, name: year.name })}
      </span>
      <label htmlFor={`re-${year.id}`}>{t('fy.retained')}</label>
      <select id={`re-${year.id}`} required value={chosen} onChange={(e) => setAccountId(e.target.value)}>
        <option value="">{t('fy.chooseEquity')}</option>
        {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {locale === 'ar' && a.nameAr ? a.nameAr : a.nameEn}</option>)}
      </select>
      <button className="button" type="submit" disabled={busy || !chosen}>{t('fy.postClosing')}</button>
      <button className="button secondary" type="button" onClick={onCancel}>{t('fy.cancel')}</button>
    </form>
  );
}
