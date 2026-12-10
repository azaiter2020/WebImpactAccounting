'use client';

import { FormEvent, Fragment, useEffect, useState } from 'react';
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
import { localToday } from '../../lib/periods';

type Row =
  | { id: string; kind: 'add-period'; detail: FiscalYearDetail | null }
  | { id: string; kind: 'confirm-delete' }
  | { id: string; kind: 'confirm-lock' }
  | { id: string; kind: 'year-end-close'; detail: FiscalYearDetail | null; accounts: EquityAccount[] | null };

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

export default function FiscalYearsPage() {
  const { token, entityId, access } = useSession();
  // Buttons the user's current permissions allow (all while unknown; the API decides anyway).
  const allowed = { manage: can(access, 'manageCalendar'), lock: can(access, 'lockPeriod'), yearEnd: can(access, 'yearEndClose') };
  const [years, setYears] = useState<FiscalYear[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [row, setRow] = useState<Row | null>(null);
  // The new-year form. Until the user edits it, year and start follow the latest fiscal year.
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
      (e: unknown) => { if (current) setError(message(e, 'Unable to load fiscal years')); },
    );
    return () => { current = false; };
  }, [entityId, token]);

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

  const preview = years ? previewFiscalYear(form, years) : null;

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
      setNotice(`${created.name} created with ${created.periodCount} period(s). Open its first period on the Periods screen when it is time to post in it.`);
      setTouched(false);
      setForm({ year: '', name: '', startDate: '', endDate: '', plan: 'MONTHLY' });
      await reload();
    } catch (e) {
      setError(message(e, 'Unable to create the fiscal year'));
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
      setNotice(`${year.name} deleted.`);
      await reload();
    } catch (e) {
      setError(message(e, 'Unable to delete the fiscal year'));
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
      setNotice(`${locked.name} is locked: its ${locked.periodCount} period(s) take no more postings. Unlocking a period needs the CFO and the external auditor.`);
      await reload();
    } catch (e) {
      setError(message(e, 'Unable to lock the fiscal year'));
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
      setError(message(e, 'Unable to prepare the year-end close'));
    }
  }

  async function yearEndClose(year: FiscalYear, retainedEarningsAccountId: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await closeFiscalYear(token, entityId, year.id, retainedEarningsAccountId);
      setRow(null);
      setNotice(`${result.journalNumber} posted on ${result.accountingDate}: ${describeResult(result.netProfit)} from ${result.accountsClosed} ` +
        `revenue and expense account(s) taken to retained earnings. Close ${year.name}'s periods, then lock the year.`);
      await reload();
    } catch (e) {
      setError(message(e, 'Unable to close the fiscal year'));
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
      setError(message(e, 'Unable to load the fiscal year'));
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
      setNotice(`Period added to ${year.name}.`);
      await reload();
      setRow({ id: year.id, kind: 'add-period', detail: await getFiscalYear(token, entityId, year.id) });
    } catch (e) {
      setError(message(e, 'Unable to add the period'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <Sidebar active="fiscal-years" />
      <main className="main">
        <PageHeader screen="fiscal-years" title="Fiscal years" subtitle="The entity's financial years and their periods: create, close at year end, and lock."
          actions={<a className="button secondary" href="/periods">Periods</a>} />

        <SessionNotice />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {allowed.manage && <section className="panel">
          <h2>New fiscal year</h2>
          <form className="form" onSubmit={create}>
            <div className="field">
              <label htmlFor="fy-year">Year</label>
              <input id="fy-year" type="number" min={1900} max={2999} required value={form.year} onChange={(e) => edit('year', e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="fy-name">Name</label>
              <input id="fy-name" maxLength={100} placeholder={form.year ? `FY${form.year}` : 'FY2027'} value={form.name} onChange={(e) => edit('name', e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="fy-start">Starts</label>
              <input id="fy-start" type="date" value={form.startDate} onChange={(e) => edit('startDate', e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="fy-end">Ends</label>
              <input id="fy-end" type="date" value={form.endDate || (preview?.ok ? preview.endDate : '')} onChange={(e) => edit('endDate', e.target.value)} />
            </div>
            <fieldset className="field full choice">
              <legend>Periods</legend>
              <label><input type="radio" name="plan" checked={form.plan === 'MONTHLY'} onChange={() => edit('plan', 'MONTHLY')} /> One per month</label>
              <label><input type="radio" name="plan" checked={form.plan === 'NONE'} onChange={() => edit('plan', 'NONE')} /> None: I will add them one by one</label>
            </fieldset>
            <div className="field full preview" aria-live="polite">
              {preview && !preview.ok && <p className="error">{preview.problem}</p>}
              {preview?.ok && (
                <>
                  <p>
                    <strong>{form.name.trim() || `FY${form.year}`}</strong>: {preview.startDate} to {preview.endDate}
                    {form.plan === 'MONTHLY' && `, ${preview.periods.length} monthly periods`}.
                  </p>
                  {preview.warnings.map((w) => <p key={w} className="warning-text">{w}</p>)}
                  {preview.periods.length > 0 && (
                    <details>
                      <summary>Show the periods</summary>
                      <ol className="period-plan">
                        {preview.periods.map((p) => (
                          <li key={p.periodNumber}>{p.name ?? `Period ${p.periodNumber}`}: {p.startDate} to {p.endDate}</li>
                        ))}
                      </ol>
                    </details>
                  )}
                </>
              )}
            </div>
            <div className="actions">
              <button className="button" type="submit" disabled={!token || !entityId || busy || !preview?.ok}>Create fiscal year</button>
            </div>
          </form>
        </section>}

        <section className="panel">
          <h2>Fiscal years</h2>
          {entityId && years && years.length === 0 && <p className="empty">This entity has no fiscal years yet.{allowed.manage && ' Create the first one above.'}</p>}
          {years && years.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Name</th><th>Dates</th><th>Periods</th><th aria-label="Actions" /></tr></thead>
                <tbody>
                  {years.map((year) => (
                    <Fragment key={year.id}>
                      <tr>
                        <td>
                          <strong>{year.name}</strong>
                          {isLocked(year) && <span className="state state-locked">Locked</span>}
                          {!year.isActive && <span className="status warning">Inactive</span>}
                        </td>
                        <td>{year.startDate} – {year.endDate}</td>
                        <td>{year.periodCount === 0 ? 'No periods' : `${year.periodCount}: ${describeStates(year.periodStates)}`}</td>
                        <td className="row-actions">
                          <a className="button secondary" href={`/periods#fiscal-year-${year.year}`}>Periods</a>
                          {allowed.manage && (
                            <button className="button secondary" type="button" disabled={!token || busy} onClick={() => void openAddPeriod(year)}>Add period</button>
                          )}
                          {year.periodCount > 0 && !isLocked(year) && (
                            <>
                              {allowed.yearEnd && (
                                <button className="button secondary" type="button" disabled={!token || busy}
                                  onClick={() => void openYearEndClose(year)}>Year-end close</button>
                              )}
                              {allowed.lock && (
                                <button className="button secondary" type="button" disabled={!token || busy}
                                  onClick={() => { setError(''); setNotice(''); setRow({ id: year.id, kind: 'confirm-lock' }); }}>Lock year</button>
                              )}
                            </>
                          )}
                          {allowed.manage && canDelete(year) && (
                            <button className="button secondary" type="button" disabled={!token || busy}
                              onClick={() => { setError(''); setNotice(''); setRow({ id: year.id, kind: 'confirm-delete' }); }}>Delete</button>
                          )}
                        </td>
                      </tr>
                      {row?.id === year.id && row.kind === 'confirm-delete' && (
                        <tr className="inline-row"><td colSpan={4}>
                          <div className="inline-form">
                            <span>Delete <strong>{year.name}</strong> and its {year.periodCount} period(s)?</span>
                            <button className="button danger" type="button" disabled={busy} onClick={() => void remove(year)}>Delete</button>
                            <button className="button secondary" type="button" onClick={() => setRow(null)}>Cancel</button>
                          </div>
                        </td></tr>
                      )}
                      {row?.id === year.id && row.kind === 'confirm-lock' && (
                        <tr className="inline-row"><td colSpan={4}>
                          <LockYearConfirmation year={year} blocker={lockYearBlocker(year, years)} busy={busy}
                            onLock={() => void lock(year)} onCancel={() => setRow(null)} />
                        </td></tr>
                      )}
                      {row?.id === year.id && row.kind === 'year-end-close' && (
                        <tr className="inline-row"><td colSpan={4}>
                          <YearEndCloseForm year={year} detail={row.detail} accounts={row.accounts} busy={busy}
                            onClose={(accountId) => void yearEndClose(year, accountId)} onCancel={() => setRow(null)} />
                        </td></tr>
                      )}
                      {row?.id === year.id && row.kind === 'add-period' && (
                        <tr className="inline-row"><td colSpan={4}>
                          <AddPeriodForm year={year} detail={row.detail} busy={busy}
                            onSubmit={(event) => void submitPeriod(year, event)} onCancel={() => setRow(null)} />
                        </td></tr>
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
  if (!detail) return <p className="empty">Loading {year.name}…</p>;
  const next = suggestNextPeriod(detail);
  if (!next) {
    return (
      <div className="inline-form">
        <span>{year.name} has no room for another period: its periods reach its last day, or it already has 13.</span>
        <button className="button secondary" type="button" onClick={onCancel}>Close</button>
      </div>
    );
  }
  // key: fresh defaults after each period added.
  return (
    <form className="inline-form" onSubmit={onSubmit} key={`${next.periodNumber}-${next.startDate}`}>
      <label htmlFor={`pn-${year.id}`}>Number</label>
      <input id={`pn-${year.id}`} name="periodNumber" type="number" min={1} max={13} required defaultValue={next.periodNumber} className="narrow" />
      <label htmlFor={`pname-${year.id}`}>Name</label>
      <input id={`pname-${year.id}`} name="name" maxLength={100} placeholder={`Period ${next.periodNumber}`} />
      <label htmlFor={`ps-${year.id}`}>From</label>
      <input id={`ps-${year.id}`} name="startDate" type="date" required min={year.startDate} max={year.endDate} defaultValue={next.startDate} />
      <label htmlFor={`pe-${year.id}`}>To</label>
      <input id={`pe-${year.id}`} name="endDate" type="date" required min={year.startDate} max={year.endDate} defaultValue={next.endDate} />
      <button className="button" type="submit" disabled={busy}>Add period</button>
      <button className="button secondary" type="button" onClick={onCancel}>Cancel</button>
    </form>
  );
}

function LockYearConfirmation({ year, blocker, busy, onLock, onCancel }: {
  year: FiscalYear;
  blocker: string | null;
  busy: boolean;
  onLock: () => void;
  onCancel: () => void;
}) {
  if (blocker) {
    return (
      <div className="inline-form">
        <span>{blocker}</span>
        <a className="button secondary" href={`/periods#fiscal-year-${year.year}`}>Periods</a>
        <button className="button secondary" type="button" onClick={onCancel}>Close</button>
      </div>
    );
  }
  return (
    <div className="inline-form">
      <span>
        Lock <strong>{year.name}</strong>? All its periods are locked at once. Run the year-end close first: a locked year can no longer
        {' '}be closed to retained earnings. Unlocking a period later needs the CFO, the external auditor and evidence.
      </span>
      <button className="button danger" type="button" disabled={busy} onClick={onLock}>Lock {year.name}</button>
      <button className="button secondary" type="button" onClick={onCancel}>Cancel</button>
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
  const suggested = accounts ? suggestRetainedEarnings(accounts) : '';
  const chosen = accountId || suggested;
  if (!detail || !accounts) return <p className="empty">Loading {year.name}…</p>;

  const blocker = yearEndCloseBlocker(detail);
  if (blocker || accounts.length === 0) {
    return (
      <div className="inline-form">
        <span>{blocker ?? 'This entity has no active equity account to take the result to: add a retained earnings account first.'}</span>
        {blocker && <a className="button secondary" href={`/periods#fiscal-year-${year.year}`}>Periods</a>}
        <button className="button secondary" type="button" onClick={onCancel}>Close</button>
      </div>
    );
  }
  return (
    <form className="inline-form" onSubmit={(event) => { event.preventDefault(); if (chosen) onClose(chosen); }}>
      <span className="muted full-line">
        Posts one journal dated {year.endDate} that takes every revenue and expense balance of {year.name} to zero against
        {' '}retained earnings. Run it again after a late adjustment: it closes only what is left.
      </span>
      <label htmlFor={`re-${year.id}`}>Retained earnings</label>
      <select id={`re-${year.id}`} required value={chosen} onChange={(e) => setAccountId(e.target.value)}>
        <option value="">Choose an equity account</option>
        {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameEn}</option>)}
      </select>
      <button className="button" type="submit" disabled={busy || !chosen}>Post the closing journal</button>
      <button className="button secondary" type="button" onClick={onCancel}>Cancel</button>
    </form>
  );
}
