'use client';

import { Fragment, useEffect, useState } from 'react';
import { describeRun, describeSchedule, getFeedStatus, runFeedNow, type FeedStatus } from '../lib/rate-feed';

const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** The automatic exchange-rate feed: its source (none yet), what it leaves out, its runs, and running it now. */
export function RateFeedPanel({ token, onLoaded }: { token: string; onLoaded: () => Promise<void> }) {
  const [status, setStatus] = useState<FeedStatus | null>(null);
  const [rateDate, setRateDate] = useState('');
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    let current = true;
    getFeedStatus(token).then(
      (s) => { if (current) setStatus(s); },
      (e: unknown) => { if (current) setMessage({ text: errorText(e, 'Unable to load the exchange-rate feed'), ok: false }); },
    );
    return () => { current = false; };
  }, [token]);

  async function runNow() {
    setBusy(true);
    setMessage(null);
    try {
      const run = await runFeedNow(token, rateDate || undefined);
      setMessage({ text: `${run.rate_date}: ${describeRun(run)}`, ok: run.status === 'SUCCEEDED' });
      setStatus(await getFeedStatus(token));
      if (run.rates_created > 0) await onLoaded();
    } catch (e) {
      setMessage({ text: errorText(e, 'Unable to run the exchange-rate feed'), ok: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <h2>Automatic feed</h2>
      {message && <p className={message.ok ? 'success' : 'error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
      {!status && !message && <p className="empty">Loading the feed…</p>}
      {status && (
        <>
          <dl className="facts">
            <dt>Source</dt>
            <dd>
              {status.provider
                ? `${status.provider.name} (${status.provider.isOfficial ? 'official' : 'not official'}, saved as ${status.provider.source})`
                : `None set up: the feed loads nothing. ${status.availableProviders.length > 0
                  ? `Available: ${status.availableProviders.join(', ')}; set EXCHANGE_RATE_FEED_PROVIDER on the API server to turn one on.`
                  : 'No source is available yet.'}`}
            </dd>
            <dt>Schedule</dt><dd>{describeSchedule(status.schedule)}, for that day&apos;s rates</dd>
            <dt>Saved as</dt><dd>{status.rateTypes.join(' and ')} rates (FX revaluation policies set to either use them)</dd>
            {status.neverFromFeed.map((c) => (
              <Fragment key={c.currency}><dt>Never {c.currency}</dt><dd>{c.reason}</dd></Fragment>
            ))}
          </dl>
          {status.problem && <p className="error">{status.problem}</p>}
          {status.provider && (
            <div className="inline-form">
              <label htmlFor="feed-date">Rates of</label>
              <input id="feed-date" type="date" value={rateDate} onChange={(e) => setRateDate(e.target.value)} />
              <button className="button" type="button" disabled={busy} onClick={() => void runNow()}>{busy ? 'Running…' : 'Run now'}</button>
            </div>
          )}
          {status.runs.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Started</th><th>Rates of</th><th>Source</th><th>By</th><th>Status</th><th>Outcome</th></tr></thead>
                <tbody>
                  {status.runs.map((r) => (
                    <tr key={r.id}>
                      <td>{new Date(r.started_at).toLocaleString()}</td>
                      <td>{r.rate_date}</td>
                      <td>{r.provider}</td>
                      <td>{r.requested_by ? 'An operator' : 'Schedule'}</td>
                      <td><span className="status">{r.status === 'SUCCEEDED' ? 'Done' : 'Failed'}</span></td>
                      <td>{describeRun(r)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
