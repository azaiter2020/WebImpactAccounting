'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { SessionNotice } from '../../components/SessionNotice';
import { can } from '../../lib/access';
import {
  RATE_SOURCES, RATE_TYPES, bigMove, createRate, deleteRate, describeRateType, describeSource, inverseRate, listRates, newRateForm,
  rateFormProblem, rateInput,
  type ExchangeRate, type RateFilter, type RateForm,
} from '../../lib/exchange-rates';
import { listCurrencies, type Currency } from '../../lib/currencies';
import { localToday } from '../../lib/periods';
import { listEntities } from '../../lib/session';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

export default function ExchangeRatesPage() {
  const { token, entityId, access } = useSession();
  const allowed = { create: can(access, 'createRate'), remove: can(access, 'deleteRate') };
  const [currencies, setCurrencies] = useState<Currency[] | null>(null);
  const [filter, setFilter] = useState<RateFilter>({});
  const [rates, setRates] = useState<ExchangeRate[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [form, setForm] = useState<RateForm>(() => newRateForm('', ''));
  const [previous, setPrevious] = useState<ExchangeRate | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    let current = true;
    listCurrencies(token).then(
      (loaded) => { if (current) setCurrencies(loaded); },
      (e: unknown) => { if (current) setError(message(e, 'Unable to load the currencies')); },
    );
    return () => { current = false; };
  }, [token]);

  // Rates are quoted in the entity's currency unless the user picks another.
  useEffect(() => {
    if (!token) return;
    let current = true;
    const today = localToday(new Date());
    const start = (to: string) => { if (current) setForm((f) => (f.date ? f : newRateForm(today, to))); };
    if (!entityId) { start(''); return; }
    listEntities(token).then((entities) => start(entities.find((e) => e.id === entityId)?.baseCurrency ?? ''), () => start(''));
    return () => { current = false; };
  }, [token, entityId]);

  useEffect(() => {
    if (!token) return;
    let current = true;
    listRates(token, filter).then(
      (page) => { if (current) { setRates(page.rates); setNextCursor(page.nextCursor); } },
      (e: unknown) => { if (current) setError(message(e, 'Unable to load the exchange rates')); },
    );
    return () => { current = false; };
  }, [token, filter]);

  // The last rate of the same pair and type, to catch a typo (a rate far from it).
  useEffect(() => {
    setPrevious(null);
    setConfirmed(false);
    if (!token || !form.fromCurrency || !form.toCurrency || form.fromCurrency === form.toCurrency) return;
    let current = true;
    listRates(token, { fromCurrency: form.fromCurrency, toCurrency: form.toCurrency, rateType: form.rateType }, null, 1).then(
      (page) => { if (current) setPrevious(page.rates[0] ?? null); },
      () => { /* Only a hint. */ },
    );
    return () => { current = false; };
  }, [token, form.fromCurrency, form.toCurrency, form.rateType]);

  const problem = rateFormProblem(form);
  const move = bigMove(form.rate, previous?.rate ?? null);
  const inverse = inverseRate(form.rate);
  const edit = <K extends keyof RateForm>(field: K, value: RateForm[K]) => setForm((f) => ({ ...f, [field]: value }));

  async function reload() {
    const page = await listRates(token, filter);
    setRates(page.rates);
    setNextCursor(page.nextCursor);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitted(true);
    if (problem || (move !== null && !confirmed)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const saved = await createRate(token, rateInput(form));
      setNotice(`Recorded: 1 ${saved.fromCurrency} = ${saved.rate} ${saved.toCurrency} (${describeRateType(saved.rateType).toLowerCase()}) from ${saved.effectiveAt.slice(0, 10)}.`);
      setForm((f) => ({ ...f, rate: '', sourceReference: '' }));
      setSubmitted(false);
      setConfirmed(false);
      setPrevious(saved);
      await reload();
    } catch (e) {
      setError(message(e, 'Unable to record the rate'));
    } finally {
      setBusy(false);
    }
  }

  async function remove(rate: ExchangeRate) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await deleteRate(token, rate.id);
      setDeleting(null);
      setNotice(`Deleted the ${rate.fromCurrency}/${rate.toCurrency} rate of ${rate.effectiveAt.slice(0, 10)}.`);
      await reload();
    } catch (e) {
      setError(message(e, 'Unable to delete the rate'));
    } finally {
      setBusy(false);
    }
  }

  async function loadMore() {
    if (!nextCursor) return;
    setBusy(true);
    try {
      const page = await listRates(token, filter, nextCursor);
      setRates((list) => [...(list ?? []), ...page.rates.filter((r) => !list?.some((k) => k.id === r.id))]);
      setNextCursor(page.nextCursor);
    } catch (e) {
      setError(message(e, 'Unable to load the exchange rates'));
    } finally {
      setBusy(false);
    }
  }

  const currencyOptions = (currencies ?? []).map((c) => <option key={c.code} value={c.code}>{c.code} {c.nameEn}</option>);

  return (
    <div className="shell">
      <Sidebar active="exchange-rates" />
      <main className="main">
        <PageHeader screen="exchange-rates" title="Exchange rates" subtitle="Rates this company records, and the shared central-bank rates it can use." />

        <SessionNotice needsEntity={false} />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {allowed.create && (
          <section className="panel">
            <h2>Record a rate</h2>
            <p className="muted">
              Rates you record are this company&apos;s own: only it sees and uses them, for journal entry and FX revaluation.
              {' '}Shared rates come from market data loaded for everyone and cannot be changed here.
            </p>
            {currencies && currencies.length < 2 && (
              <p className="warning-text">
                This company uses only {currencies[0]?.code ?? 'its base currency'}. Choose the other currencies it works in on
                {' '}<Link href="/currencies">Currencies</Link> to record rates for them.
              </p>
            )}
            <form className="form" onSubmit={(e) => void save(e)}>
              <div className="field">
                <label htmlFor="xr-from">1 unit of</label>
                <select id="xr-from" required value={form.fromCurrency} onChange={(e) => edit('fromCurrency', e.target.value)}>
                  <option value="">Choose a currency</option>
                  {currencyOptions}
                </select>
              </div>
              <div className="field">
                <label htmlFor="xr-to">is worth, in</label>
                <select id="xr-to" required value={form.toCurrency} onChange={(e) => edit('toCurrency', e.target.value)}>
                  <option value="">Choose a currency</option>
                  {currencyOptions}
                </select>
              </div>
              <div className="field">
                <label htmlFor="xr-rate">Rate</label>
                <input id="xr-rate" inputMode="decimal" required value={form.rate} onChange={(e) => edit('rate', e.target.value)} />
                {inverse && form.fromCurrency && form.toCurrency && (
                  <span className="muted">1 {form.fromCurrency} = {form.rate.trim()} {form.toCurrency}; 1 {form.toCurrency} = {inverse} {form.fromCurrency}</span>
                )}
              </div>
              <div className="field">
                <label htmlFor="xr-date">Applies from</label>
                <input id="xr-date" type="date" required value={form.date} onChange={(e) => edit('date', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="xr-type">Rate type</label>
                <select id="xr-type" value={form.rateType} onChange={(e) => edit('rateType', e.target.value as RateForm['rateType'])}>
                  {RATE_TYPES.map((t) => <option key={t} value={t}>{describeRateType(t)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="xr-source">Source</label>
                <select id="xr-source" value={form.source} onChange={(e) => edit('source', e.target.value as RateForm['source'])}>
                  {RATE_SOURCES.map((s) => <option key={s} value={s}>{describeSource(s)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="xr-ref">Reference</label>
                <input id="xr-ref" maxLength={500} placeholder="e.g. bulletin number, bank quote" value={form.sourceReference}
                  onChange={(e) => edit('sourceReference', e.target.value)} />
              </div>
              <fieldset className="field choice">
                <legend>Official</legend>
                <label>
                  <input type="checkbox" checked={form.isOfficial} onChange={(e) => edit('isOfficial', e.target.checked)} /> An official published rate
                </label>
              </fieldset>
              {previous && (
                <p className="muted full-line">
                  Last {describeRateType(previous.rateType).toLowerCase()} rate: 1 {previous.fromCurrency} = {previous.rate} {previous.toCurrency}
                  {' '}from {previous.effectiveAt.slice(0, 10)}{previous.shared ? ' (shared)' : ''}.
                </p>
              )}
              {move !== null && (
                <label className="warning-text full-line">
                  <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                  {' '}This rate is {Math.abs(move * 100).toFixed(1)}% {move > 0 ? 'above' : 'below'} the last one. I checked it, and it is right.
                </label>
              )}
              {submitted && problem && <p className="error full-line">{problem}</p>}
              {submitted && !problem && move !== null && !confirmed && <p className="error full-line">Confirm the rate above, or correct it.</p>}
              <div className="actions">
                <button className="button" type="submit" disabled={!token || busy}>Record the rate</button>
              </div>
            </form>
          </section>
        )}

        <section className="panel">
          <h2>Rates</h2>
          <FilterForm filter={filter} currencies={currencies ?? []} onChange={(f) => { setRates(null); setFilter(f); }} />
          {token && !rates && !error && <p className="empty">Loading the rates…</p>}
          {rates && rates.length === 0 && <p className="empty">No rate matches.</p>}
          {rates && rates.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>From</th><th>Pair</th><th className="number">Rate</th><th>Type</th><th>Source</th><th>Owner</th><th aria-label="Actions" /></tr>
                </thead>
                <tbody>
                  {rates.map((r) => (
                    <tr key={r.id}>
                      <td>{r.effectiveAt.slice(0, 10)}</td>
                      <td>1 {r.fromCurrency} in {r.toCurrency}</td>
                      <td className="number">{r.rate}</td>
                      <td>{describeRateType(r.rateType)}{r.isOfficial && <span className="status">Official</span>}</td>
                      <td>{describeSource(r.source)}{r.sourceReference && <span className="muted"> {r.sourceReference}</span>}</td>
                      <td>{r.shared ? 'Shared' : 'This company'}</td>
                      <td className="row-actions">
                        {allowed.remove && !r.shared && deleting !== r.id && (
                          <button className="button secondary" type="button" disabled={busy} onClick={() => setDeleting(r.id)}>Delete</button>
                        )}
                        {deleting === r.id && (
                          <span className="inline-form">
                            <span>Delete this rate?</span>
                            <button className="button danger" type="button" disabled={busy} onClick={() => void remove(r)}>Delete</button>
                            <button className="button secondary" type="button" onClick={() => setDeleting(null)}>Keep</button>
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {nextCursor && (
            <div className="actions">
              <button className="button secondary" type="button" disabled={busy} onClick={() => void loadMore()}>Show more</button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function FilterForm({ filter, currencies, onChange }: { filter: RateFilter; currencies: Currency[]; onChange: (filter: RateFilter) => void }) {
  const [draft, setDraft] = useState(filter);
  const options = currencies.map((c) => <option key={c.code} value={c.code}>{c.code}</option>);
  return (
    <form className="inline-form" onSubmit={(e) => { e.preventDefault(); onChange(draft); }}>
      <label htmlFor="xf-from">From</label>
      <select id="xf-from" value={draft.fromCurrency ?? ''} onChange={(e) => setDraft({ ...draft, fromCurrency: e.target.value || undefined })}>
        <option value="">Any</option>{options}
      </select>
      <label htmlFor="xf-to">In</label>
      <select id="xf-to" value={draft.toCurrency ?? ''} onChange={(e) => setDraft({ ...draft, toCurrency: e.target.value || undefined })}>
        <option value="">Any</option>{options}
      </select>
      <label htmlFor="xf-type">Type</label>
      <select id="xf-type" value={draft.rateType ?? ''} onChange={(e) => setDraft({ ...draft, rateType: e.target.value || undefined })}>
        <option value="">Any</option>
        {RATE_TYPES.map((t) => <option key={t} value={t}>{describeRateType(t)}</option>)}
      </select>
      <button className="button secondary" type="submit">Filter</button>
      {(filter.fromCurrency || filter.toCurrency || filter.rateType) && (
        <button className="button secondary" type="button" onClick={() => { setDraft({}); onChange({}); }}>Clear</button>
      )}
    </form>
  );
}
