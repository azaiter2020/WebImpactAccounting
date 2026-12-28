'use client';

import { errorText } from '../../../lib/api-error';
import { useEffect, useState } from 'react';
import { RateFeedPanel } from '../../../components/RateFeedPanel';
import { AppLink } from '../../../components/AppLink';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { Sidebar } from '../../../components/Sidebar';
import { useSession } from '../../../components/SessionProvider';
import { SessionNotice } from '../../../components/SessionNotice';
import { canOpen } from '../../../lib/access';
import { RATE_SOURCES, RATE_TYPES, describeRateType, describeSource, type RateSource } from '../../../lib/exchange-rates';
import {
  LoadRefusedError, MAX_ROWS, deleteSharedRate, listSharedRates, loadSharedRates, parseRatesFile,
  type LineProblem, type SharedFilter, type SharedRate,
} from '../../../lib/platform-rates';

const PREVIEW_ROWS = 20;
const EXAMPLE = 'from,to,type,rate,date\nEUR,USD,CLOSING,1.0821,2026-11-30\nUSD,LBP,CLOSING,89500,2026-11-30';

export default function SharedRatesPage() {
  const { token, access } = useSession();
  const { locale, t } = useLocale();
  // Only once the user's access is known: the screen is for platform operators.
  const allowed = access !== null && canOpen('/platform/exchange-rates', access);
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [options, setOptions] = useState({ source: 'CENTRAL_BANK' as RateSource, sourceReference: '', isOfficial: true });
  const [refused, setRefused] = useState<LineProblem[]>([]);
  const [filter, setFilter] = useState<SharedFilter>({});
  const [rates, setRates] = useState<SharedRate[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const parsed = parseRatesFile(text, locale);
  const problems = refused.length > 0 ? refused : parsed.problems;

  useEffect(() => {
    if (!token || !allowed) return;
    let current = true;
    listSharedRates(token, filter).then(
      (page) => { if (current) { setRates(page.rates); setNextCursor(page.nextCursor); } },
      (e: unknown) => { if (current) setError(errorText(e, t, t('sr.loadFailed'))); },
    );
    return () => { current = false; };
  }, [token, allowed, filter, t]);

  async function reload() {
    const page = await listSharedRates(token, filter);
    setRates(page.rates);
    setNextCursor(page.nextCursor);
  }

  async function readFile(file: { name: string; text: () => Promise<string> } | undefined) {
    if (!file) return;
    setRefused([]);
    setNotice('');
    setFileName(file.name);
    setText(await file.text());
    if (!options.sourceReference) setOptions((o) => ({ ...o, sourceReference: file.name }));
  }

  async function load() {
    if (parsed.rows.length === 0 || parsed.problems.length > 0) return;
    setBusy(true);
    setError('');
    setNotice('');
    setRefused([]);
    try {
      const result = await loadSharedRates(token, parsed.rows, options);
      setNotice(result.unchanged ? t('sr.loadedUnchanged', { n: result.created, m: result.unchanged }) : t('sr.loaded', { n: result.created }));
      setText('');
      setFileName('');
      setOptions((o) => ({ ...o, sourceReference: '' }));
      await reload();
    } catch (e) {
      if (e instanceof LoadRefusedError) setRefused(e.problems);
      setError(errorText(e, t, t('sr.loadRatesFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function remove(rate: SharedRate) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await deleteSharedRate(token, rate.id);
      setDeleting(null);
      setNotice(t('sr.deleted', { from: rate.fromCurrency, to: rate.toCurrency, date: rate.effectiveAt.slice(0, 10) }));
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
      const page = await listSharedRates(token, filter, nextCursor);
      setRates((list) => [...(list ?? []), ...page.rates.filter((r) => !list?.some((k) => k.id === r.id))]);
      setNextCursor(page.nextCursor);
    } catch (e) {
      setError(errorText(e, t, t('sr.loadFailed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <Sidebar active="platform-rates" />
      <main className="main">
        <PageHeader screen="platform-rates" title="Shared exchange rates"
          actions={<AppLink className="button secondary" href="/exchange-rates">{t('sr.companyRates')}</AppLink>} />

        <SessionNotice needsEntity={false} />
        {access && !allowed && <p className="error">{t('plat.operatorsOnly')}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {allowed && <RateFeedPanel token={token} onLoaded={reload} />}

        {allowed && (
          <section className="panel">
            <h2>{t('sr.loadTitle')}</h2>
            <p className="muted">{t('sr.intro')}</p>
            <div className="form">
              <div className="field full">
                <label htmlFor="sr-file">{t('sr.file')}</label>
                <input id="sr-file" type="file" accept=".csv,.txt,text/csv,text/plain" onChange={(e) => void readFile(e.target.files?.[0])} />
              </div>
              <div className="field full">
                <label htmlFor="sr-text">{t('sr.paste')}{fileName && t('sr.fromFile', { name: fileName })}</label>
                <textarea id="sr-text" rows={8} spellCheck={false} placeholder={EXAMPLE} value={text}
                  onChange={(e) => { setText(e.target.value); setRefused([]); }} />
              </div>
              <div className="field">
                <label htmlFor="sr-source">{t('xr.source')}</label>
                <select id="sr-source" value={options.source} onChange={(e) => setOptions({ ...options, source: e.target.value as RateSource })}>
                  {RATE_SOURCES.map((s) => <option key={s} value={s}>{describeSource(s, locale)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="sr-ref">{t('xr.reference')}</label>
                <input id="sr-ref" maxLength={500} placeholder={t('sr.refHint')} value={options.sourceReference}
                  onChange={(e) => setOptions({ ...options, sourceReference: e.target.value })} />
              </div>
              <fieldset className="field choice">
                <legend>{t('xr.official')}</legend>
                <label>
                  <input type="checkbox" checked={options.isOfficial} onChange={(e) => setOptions({ ...options, isOfficial: e.target.checked })} />
                  {' '}{t('sr.officialLabel')}
                </label>
              </fieldset>

              {text.trim() && (
                <div className="field full" aria-live="polite">
                  {problems.length > 0 && (
                    <div className="error">
                      <p>{refused.length > 0 ? t('sr.refused') : t('sr.toFix', { n: problems.length })}</p>
                      <ul>{problems.slice(0, 50).map((p) => <li key={`${p.line}-${p.error}`}>{t('sr.line', { line: p.line, error: p.error })}</li>)}</ul>
                      {problems.length > 50 && <p>{t('sr.more', { n: problems.length - 50 })}</p>}
                    </div>
                  )}
                  {parsed.rows.length > 0 && (
                    <>
                      <p>{parsed.rows.length > MAX_ROWS ? t('sr.readTooMany', { n: parsed.rows.length, max: MAX_ROWS }) : t('sr.read', { n: parsed.rows.length })}</p>
                      <div className="table-wrap">
                        <table>
                          <thead><tr><th>{t('sr.col.line')}</th><th>{t('xr.col.pair')}</th><th className="number">{t('xr.rate')}</th><th>{t('xr.col.type')}</th><th>{t('xr.col.from')}</th></tr></thead>
                          <tbody>
                            {parsed.rows.slice(0, PREVIEW_ROWS).map((r) => (
                              <tr key={r.line}>
                                <td>{r.line}</td>
                                <td className="date-range">{t('xr.pair', { from: r.fromCurrency, to: r.toCurrency })}</td>
                                <td className="number">{r.rate}</td>
                                <td>{describeRateType(r.rateType, locale)}</td>
                                <td className="date-range">{r.effectiveAt.endsWith('T00:00:00.000Z') ? r.effectiveAt.slice(0, 10) : r.effectiveAt}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {parsed.rows.length > PREVIEW_ROWS && <p className="muted">{t('sr.first', { n: PREVIEW_ROWS })}</p>}
                    </>
                  )}
                </div>
              )}

              <div className="actions">
                <button className="button" type="button" disabled={!token || busy || parsed.rows.length === 0 || parsed.problems.length > 0}
                  onClick={() => void load()}>
                  {parsed.rows.length ? t('sr.loadButton', { n: parsed.rows.length }) : t('sr.loadButtonNone')}
                </button>
              </div>
            </div>
          </section>
        )}

        {allowed && (
          <section className="panel">
            <h2>{t('sr.listTitle')}</h2>
            <FilterForm filter={filter} onChange={(f) => { setRates(null); setFilter(f); }} />
            {token && !rates && !error && <p className="empty">{t('xr.loading')}</p>}
            {rates && rates.length === 0 && <p className="empty">{t('sr.noMatch')}</p>}
            {rates && rates.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>{t('xr.col.from')}</th><th>{t('xr.col.pair')}</th><th className="number">{t('xr.rate')}</th><th>{t('xr.col.type')}</th><th>{t('xr.source')}</th><th aria-label={t('xr.col.actions')} /></tr>
                  </thead>
                  <tbody>
                    {rates.map((r) => (
                      <tr key={r.id}>
                        <td className="date-range">{r.effectiveAt.slice(0, 10)}</td>
                        <td className="date-range">{t('xr.pair', { from: r.fromCurrency, to: r.toCurrency })}</td>
                        <td className="number">{r.rate}</td>
                        <td>{describeRateType(r.rateType, locale)}{r.isOfficial && <span className="status">{t('xr.official')}</span>}</td>
                        <td>{describeSource(r.source, locale)}{r.sourceReference && <span className="muted"> {r.sourceReference}</span>}</td>
                        <td className="row-actions">
                          {deleting !== r.id && (
                            <button className="button secondary" type="button" disabled={busy} onClick={() => setDeleting(r.id)}>{t('xr.delete')}</button>
                          )}
                          {deleting === r.id && (
                            <span className="inline-form">
                              <span>{t('sr.deleteAsk')}</span>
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
              <div className="actions">
                <button className="button secondary" type="button" disabled={busy} onClick={() => void loadMore()}>{t('xr.showMore')}</button>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}

function FilterForm({ filter, onChange }: { filter: SharedFilter; onChange: (filter: SharedFilter) => void }) {
  const { locale, t } = useLocale();
  const [draft, setDraft] = useState(filter);
  const code = (value: string) => value.trim().toUpperCase() || undefined;
  return (
    <form className="inline-form" onSubmit={(e) => { e.preventDefault(); onChange(draft); }}>
      <label htmlFor="sf-from">{t('xr.filterFrom')}</label>
      <input id="sf-from" className="narrow" maxLength={3} value={draft.fromCurrency ?? ''} onChange={(e) => setDraft({ ...draft, fromCurrency: code(e.target.value) })} />
      <label htmlFor="sf-to">{t('xr.filterIn')}</label>
      <input id="sf-to" className="narrow" maxLength={3} value={draft.toCurrency ?? ''} onChange={(e) => setDraft({ ...draft, toCurrency: code(e.target.value) })} />
      <label htmlFor="sf-type">{t('xr.filterType')}</label>
      <select id="sf-type" value={draft.rateType ?? ''} onChange={(e) => setDraft({ ...draft, rateType: e.target.value || undefined })}>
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
