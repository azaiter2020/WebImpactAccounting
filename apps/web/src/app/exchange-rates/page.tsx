'use client';

import { errorText } from '../../lib/api-error';
import { Plus, Printer } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { FormDialog } from '../../components/FormDialog';
import { ScreenMessage } from '../../components/ScreenMessage';
import { useLocale } from '../../components/LocaleProvider';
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
import { FormProblem } from '../../components/FormProblem';


export default function ExchangeRatesPage() {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const allowed = { create: can(access, 'createRate'), remove: can(access, 'deleteRate') };
  const [currencies, setCurrencies] = useState<Currency[] | null>(null);
  const [filter, setFilter] = useState<RateFilter>({});
  const [rates, setRates] = useState<ExchangeRate[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [form, setForm] = useState<RateForm>(() => newRateForm('', ''));
  const [previous, setPrevious] = useState<ExchangeRate | null>(null);
  const [adding, setAdding] = useState(false);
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
      (e: unknown) => { if (current) setError(errorText(e, t, t('xr.err.loadCurrencies'))); },
    );
    return () => { current = false; };
  }, [token, t]);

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
      (e: unknown) => { if (current) setError(errorText(e, t, t('xr.err.load'))); },
    );
    return () => { current = false; };
  }, [token, filter, t]);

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

  const problem = rateFormProblem(form, locale);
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
      setNotice(t('xr.recorded', {
        from: saved.fromCurrency, rate: saved.rate, to: saved.toCurrency,
        type: describeRateType(saved.rateType, locale).toLowerCase(), date: saved.effectiveAt.slice(0, 10),
      }));
      setForm((f) => ({ ...f, rate: '', sourceReference: '' }));
      setSubmitted(false);
      setConfirmed(false);
      setPrevious(saved);
      setAdding(false);
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('xr.err.record')));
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
      setNotice(t('xr.deleted', { from: rate.fromCurrency, to: rate.toCurrency, date: rate.effectiveAt.slice(0, 10) }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('xr.err.delete')));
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
      setError(errorText(e, t, t('xr.err.load')));
    } finally {
      setBusy(false);
    }
  }

  const currencyOptions = (currencies ?? []).map((c) => <option key={c.code} value={c.code}>{c.code} {locale === 'ar' && c.nameAr ? c.nameAr : c.nameEn}</option>);

  return (
    <div className="shell">
      <Sidebar active="exchange-rates" />
      <main className="main">
        <PageHeader screen="exchange-rates" title="Exchange rates" actionsClassName="no-print" actions={<>
            <button type="button" className="button secondary" disabled={!rates || rates.length === 0} onClick={() => globalThis.print()}>
              <Printer size={16} aria-hidden="true" /> {t('report.print')}
            </button>
            {allowed.create && (
              <button type="button" className="button" onClick={() => { setError(''); setNotice(''); setSubmitted(false); setAdding(true); }}>
                <Plus size={16} aria-hidden="true" /> {t('xr.record')}
              </button>
            )}
          </>} />

        <SessionNotice needsEntity={false} />
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {allowed.create && adding && (
          <FormDialog title={t('xr.record')} onClose={() => setAdding(false)}>
            <p className="muted">{t('xr.explain')}</p>
            {currencies && currencies.length < 2 && (
              <p className="warning-text">
                {t('xr.onlyOne', { code: currencies[0]?.code ?? t('xr.baseCurrency') })}
                {' '}<Link href="/currencies">{t('xr.currencies')}</Link> {t('xr.onlyOneAfter')}
              </p>
            )}
            <form className="form" onSubmit={(e) => void save(e)}>
              <div className="field">
                <label htmlFor="xr-from">{t('xr.unitOf')}</label>
                <select id="xr-from" required value={form.fromCurrency} onChange={(e) => edit('fromCurrency', e.target.value)}>
                  <option value="">{t('xr.choose')}</option>
                  {currencyOptions}
                </select>
              </div>
              <div className="field">
                <label htmlFor="xr-to">{t('xr.worthIn')}</label>
                <select id="xr-to" required value={form.toCurrency} onChange={(e) => edit('toCurrency', e.target.value)}>
                  <option value="">{t('xr.choose')}</option>
                  {currencyOptions}
                </select>
              </div>
              <div className="field">
                <label htmlFor="xr-rate">{t('xr.rate')}</label>
                <input id="xr-rate" inputMode="decimal" required value={form.rate} onChange={(e) => edit('rate', e.target.value)} />
                {inverse && form.fromCurrency && form.toCurrency && (
                  <span className="muted" dir="ltr">1 {form.fromCurrency} = {form.rate.trim()} {form.toCurrency}; 1 {form.toCurrency} = {inverse} {form.fromCurrency}</span>
                )}
              </div>
              <div className="field">
                <label htmlFor="xr-date">{t('xr.appliesFrom')}</label>
                <input id="xr-date" type="date" required value={form.date} onChange={(e) => edit('date', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="xr-type">{t('xr.rateType')}</label>
                <select id="xr-type" value={form.rateType} onChange={(e) => edit('rateType', e.target.value as RateForm['rateType'])}>
                  {RATE_TYPES.map((type) => <option key={type} value={type}>{describeRateType(type, locale)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="xr-source">{t('xr.source')}</label>
                <select id="xr-source" value={form.source} onChange={(e) => edit('source', e.target.value as RateForm['source'])}>
                  {RATE_SOURCES.map((s) => <option key={s} value={s}>{describeSource(s, locale)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="xr-ref">{t('xr.reference')}</label>
                <input id="xr-ref" maxLength={500} placeholder={t('xr.referenceHint')} value={form.sourceReference}
                  onChange={(e) => edit('sourceReference', e.target.value)} />
              </div>
              <fieldset className="field choice">
                <legend>{t('xr.official')}</legend>
                <label>
                  <input type="checkbox" checked={form.isOfficial} onChange={(e) => edit('isOfficial', e.target.checked)} /> {t('xr.officialLabel')}
                </label>
              </fieldset>
              {previous && (
                <p className="muted full-line">
                  {t('xr.last', {
                    type: describeRateType(previous.rateType, locale).toLowerCase(), from: previous.fromCurrency, rate: previous.rate,
                    to: previous.toCurrency, date: previous.effectiveAt.slice(0, 10), shared: previous.shared ? t('xr.sharedSuffix') : '',
                  })}
                </p>
              )}
              {move !== null && (
                <label className="warning-text full-line">
                  <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                  {' '}{t(move > 0 ? 'xr.moveAbove' : 'xr.moveBelow', { pct: Math.abs(move * 100).toFixed(1) })}
                </label>
              )}
              <FormProblem problem={submitted && problem} form="xr" />
              {submitted && !problem && move !== null && !confirmed && <p className="error full-line" role="alert">{t('xr.confirm')}</p>}
              <div className="actions">
                <button className="button" type="submit" disabled={!token || busy}>{t('xr.recordButton')}</button>
                <button className="button secondary" type="button" onClick={() => setAdding(false)}>{t('stk.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        <section className="panel">
          <h2>{t('xr.rates')}</h2>
          <FilterForm filter={filter} currencies={currencies ?? []} onChange={(f) => { setRates(null); setFilter(f); }} />
          {rates && rates.length > 0 && (
            <p className="print-only muted">
              {[
                filter.fromCurrency ? `${t('xr.filterFrom')}: ${filter.fromCurrency}` : null,
                filter.toCurrency ? `${t('xr.filterIn')}: ${filter.toCurrency}` : null,
                filter.rateType ? `${t('xr.filterType')}: ${describeRateType(filter.rateType, locale)}` : null,
              ].filter(Boolean).join(' · ') || t('xr.printAll')}
              {' · '}{t(nextCursor ? 'xr.printSomeCount' : 'xr.printCount', { count: String(rates.length) })}
            </p>
          )}
          {token && !rates && !error && <p className="empty">{t('xr.loading')}</p>}
          {rates && rates.length === 0 && <p className="empty">{t('xr.noMatch')}</p>}
          {rates && rates.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>{t('xr.col.from')}</th><th>{t('xr.col.pair')}</th><th className="number">{t('xr.rate')}</th><th>{t('xr.col.type')}</th><th>{t('xr.source')}</th><th>{t('xr.col.owner')}</th><th className="no-print" aria-label={t('xr.col.actions')} /></tr>
                </thead>
                <tbody>
                  {rates.map((r) => (
                    <tr key={r.id}>
                      <td className="date-range">{r.effectiveAt.slice(0, 10)}</td>
                      <td className="date-range">{t('xr.pair', { from: r.fromCurrency, to: r.toCurrency })}</td>
                      <td className="number">{r.rate}</td>
                      <td>{describeRateType(r.rateType, locale)}{r.isOfficial && <span className="status">{t('xr.official')}</span>}</td>
                      <td>{describeSource(r.source, locale)}{r.sourceReference && <span className="muted"> {r.sourceReference}</span>}</td>
                      <td>{r.shared ? t('xr.shared') : t('xr.thisCompany')}</td>
                      <td className="row-actions no-print">
                        {allowed.remove && !r.shared && deleting !== r.id && (
                          <button className="button secondary" type="button" disabled={busy} onClick={() => setDeleting(r.id)}>{t('xr.delete')}</button>
                        )}
                        {deleting === r.id && (
                          <span className="inline-form">
                            <span>{t('xr.deleteAsk')}</span>
                            <button className="button danger" type="button" disabled={busy} onClick={() => void remove(r)}>{t('xr.delete')}</button>
                            <button className="button secondary" type="button" onClick={() => setDeleting(null)}>{t('xr.keep')}</button>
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
            <div className="actions no-print">
              <button className="button secondary" type="button" disabled={busy} onClick={() => void loadMore()}>{t('xr.showMore')}</button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function FilterForm({ filter, currencies, onChange }: { filter: RateFilter; currencies: Currency[]; onChange: (filter: RateFilter) => void }) {
  const [draft, setDraft] = useState(filter);
  const { locale, t } = useLocale();
  const options = currencies.map((c) => <option key={c.code} value={c.code}>{c.code}</option>);
  return (
    <form className="inline-form no-print" onSubmit={(e) => { e.preventDefault(); onChange(draft); }}>
      <label htmlFor="xf-from">{t('xr.filterFrom')}</label>
      <select id="xf-from" value={draft.fromCurrency ?? ''} onChange={(e) => setDraft({ ...draft, fromCurrency: e.target.value || undefined })}>
        <option value="">{t('xr.any')}</option>{options}
      </select>
      <label htmlFor="xf-to">{t('xr.filterIn')}</label>
      <select id="xf-to" value={draft.toCurrency ?? ''} onChange={(e) => setDraft({ ...draft, toCurrency: e.target.value || undefined })}>
        <option value="">{t('xr.any')}</option>{options}
      </select>
      <label htmlFor="xf-type">{t('xr.filterType')}</label>
      <select id="xf-type" value={draft.rateType ?? ''} onChange={(e) => setDraft({ ...draft, rateType: e.target.value || undefined })}>
        <option value="">{t('xr.any')}</option>
        {RATE_TYPES.map((type) => <option key={type} value={type}>{describeRateType(type, locale)}</option>)}
      </select>
      <button className="button secondary" type="submit">{t('xr.filter')}</button>
      {(filter.fromCurrency || filter.toCurrency || filter.rateType) && (
        <button className="button secondary" type="button" onClick={() => { setDraft({}); onChange({}); }}>{t('xr.clear')}</button>
      )}
    </form>
  );
}
