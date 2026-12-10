'use client';

import { useEffect, useState } from 'react';
import { RateFeedPanel } from '../../../components/RateFeedPanel';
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

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const PREVIEW_ROWS = 20;
const EXAMPLE = 'from,to,type,rate,date\nEUR,USD,CLOSING,1.0821,2026-11-30\nUSD,LBP,CLOSING,89500,2026-11-30';

export default function SharedRatesPage() {
  const { token, access } = useSession();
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

  const parsed = parseRatesFile(text);
  const problems = refused.length > 0 ? refused : parsed.problems;

  useEffect(() => {
    if (!token || !allowed) return;
    let current = true;
    listSharedRates(token, filter).then(
      (page) => { if (current) { setRates(page.rates); setNextCursor(page.nextCursor); } },
      (e: unknown) => { if (current) setError(message(e, 'Unable to load the shared rates')); },
    );
    return () => { current = false; };
  }, [token, allowed, filter]);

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
      setNotice(`Loaded ${result.created} new rate(s)${result.unchanged ? `; ${result.unchanged} already on file unchanged` : ''}. Every company now reads them.`);
      setText('');
      setFileName('');
      setOptions((o) => ({ ...o, sourceReference: '' }));
      await reload();
    } catch (e) {
      if (e instanceof LoadRefusedError) setRefused(e.problems);
      setError(message(e, 'Unable to load the rates'));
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
      setNotice(`Deleted the shared ${rate.fromCurrency}/${rate.toCurrency} rate of ${rate.effectiveAt.slice(0, 10)}.`);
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
      const page = await listSharedRates(token, filter, nextCursor);
      setRates((list) => [...(list ?? []), ...page.rates.filter((r) => !list?.some((k) => k.id === r.id))]);
      setNextCursor(page.nextCursor);
    } catch (e) {
      setError(message(e, 'Unable to load the shared rates'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <Sidebar active="platform-rates" />
      <main className="main">
        <PageHeader screen="platform-rates" title="Shared exchange rates" subtitle="Platform: central-bank rates loaded by the feed, shared with every company."
          actions={<a className="button secondary" href="/exchange-rates">Company rates</a>} />

        <SessionNotice needsEntity={false} />
        {access && !allowed && <p className="error">This screen is for platform operators.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {allowed && <RateFeedPanel token={token} onLoaded={reload} />}

        {allowed && (
          <section className="panel">
            <h2>Load rates</h2>
            <p className="muted">
              Shared rates are market data: every company reads them in journal entry and FX revaluation, and none can change them.
              {' '}A load is all or none. Loading the same file again changes nothing; a rate already on file with a different value is refused.
            </p>
            <div className="form">
              <div className="field full">
                <label htmlFor="sr-file">File (CSV: from, to, type, rate, date)</label>
                <input id="sr-file" type="file" accept=".csv,.txt,text/csv,text/plain" onChange={(e) => void readFile(e.target.files?.[0])} />
              </div>
              <div className="field full">
                <label htmlFor="sr-text">Or paste the rates{fileName && ` (from ${fileName})`}</label>
                <textarea id="sr-text" rows={8} spellCheck={false} placeholder={EXAMPLE} value={text}
                  onChange={(e) => { setText(e.target.value); setRefused([]); }} />
              </div>
              <div className="field">
                <label htmlFor="sr-source">Source</label>
                <select id="sr-source" value={options.source} onChange={(e) => setOptions({ ...options, source: e.target.value as RateSource })}>
                  {RATE_SOURCES.map((s) => <option key={s} value={s}>{describeSource(s)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="sr-ref">Reference</label>
                <input id="sr-ref" maxLength={500} placeholder="e.g. bulletin 2026/48" value={options.sourceReference}
                  onChange={(e) => setOptions({ ...options, sourceReference: e.target.value })} />
              </div>
              <fieldset className="field choice">
                <legend>Official</legend>
                <label>
                  <input type="checkbox" checked={options.isOfficial} onChange={(e) => setOptions({ ...options, isOfficial: e.target.checked })} />
                  {' '}Official published rates
                </label>
              </fieldset>

              {text.trim() && (
                <div className="field full" aria-live="polite">
                  {problems.length > 0 && (
                    <div className="error">
                      <p>{refused.length > 0 ? 'The API refused the load; nothing was loaded:' : `${problems.length} line(s) to fix before loading:`}</p>
                      <ul>{problems.slice(0, 50).map((p) => <li key={`${p.line}-${p.error}`}>Line {p.line}: {p.error}</li>)}</ul>
                      {problems.length > 50 && <p>…and {problems.length - 50} more.</p>}
                    </div>
                  )}
                  {parsed.rows.length > 0 && (
                    <>
                      <p>{parsed.rows.length} rate(s) read{parsed.rows.length > MAX_ROWS && `: at most ${MAX_ROWS} in one load`}.</p>
                      <div className="table-wrap">
                        <table>
                          <thead><tr><th>Line</th><th>Pair</th><th className="number">Rate</th><th>Type</th><th>From</th></tr></thead>
                          <tbody>
                            {parsed.rows.slice(0, PREVIEW_ROWS).map((r) => (
                              <tr key={r.line}>
                                <td>{r.line}</td>
                                <td>1 {r.fromCurrency} in {r.toCurrency}</td>
                                <td className="number">{r.rate}</td>
                                <td>{describeRateType(r.rateType)}</td>
                                <td>{r.effectiveAt.endsWith('T00:00:00.000Z') ? r.effectiveAt.slice(0, 10) : r.effectiveAt}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {parsed.rows.length > PREVIEW_ROWS && <p className="muted">Showing the first {PREVIEW_ROWS}.</p>}
                    </>
                  )}
                </div>
              )}

              <div className="actions">
                <button className="button" type="button" disabled={!token || busy || parsed.rows.length === 0 || parsed.problems.length > 0}
                  onClick={() => void load()}>
                  Load {parsed.rows.length || ''} rate(s)
                </button>
              </div>
            </div>
          </section>
        )}

        {allowed && (
          <section className="panel">
            <h2>Shared rates</h2>
            <FilterForm filter={filter} onChange={(f) => { setRates(null); setFilter(f); }} />
            {token && !rates && !error && <p className="empty">Loading the rates…</p>}
            {rates && rates.length === 0 && <p className="empty">No shared rate matches.</p>}
            {rates && rates.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>From</th><th>Pair</th><th className="number">Rate</th><th>Type</th><th>Source</th><th aria-label="Actions" /></tr>
                  </thead>
                  <tbody>
                    {rates.map((r) => (
                      <tr key={r.id}>
                        <td>{r.effectiveAt.slice(0, 10)}</td>
                        <td>1 {r.fromCurrency} in {r.toCurrency}</td>
                        <td className="number">{r.rate}</td>
                        <td>{describeRateType(r.rateType)}{r.isOfficial && <span className="status">Official</span>}</td>
                        <td>{describeSource(r.source)}{r.sourceReference && <span className="muted"> {r.sourceReference}</span>}</td>
                        <td className="row-actions">
                          {deleting !== r.id && (
                            <button className="button secondary" type="button" disabled={busy} onClick={() => setDeleting(r.id)}>Delete</button>
                          )}
                          {deleting === r.id && (
                            <span className="inline-form">
                              <span>Delete this shared rate for every company?</span>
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
        )}
      </main>
    </div>
  );
}

function FilterForm({ filter, onChange }: { filter: SharedFilter; onChange: (filter: SharedFilter) => void }) {
  const [draft, setDraft] = useState(filter);
  const code = (value: string) => value.trim().toUpperCase() || undefined;
  return (
    <form className="inline-form" onSubmit={(e) => { e.preventDefault(); onChange(draft); }}>
      <label htmlFor="sf-from">From</label>
      <input id="sf-from" className="narrow" maxLength={3} value={draft.fromCurrency ?? ''} onChange={(e) => setDraft({ ...draft, fromCurrency: code(e.target.value) })} />
      <label htmlFor="sf-to">In</label>
      <input id="sf-to" className="narrow" maxLength={3} value={draft.toCurrency ?? ''} onChange={(e) => setDraft({ ...draft, toCurrency: code(e.target.value) })} />
      <label htmlFor="sf-type">Type</label>
      <select id="sf-type" value={draft.rateType ?? ''} onChange={(e) => setDraft({ ...draft, rateType: e.target.value || undefined })}>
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
