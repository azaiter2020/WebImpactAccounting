'use client';

import { Fragment, useEffect, useState } from 'react';
import { describeRateType } from '../lib/exchange-rates';
import { describeRun, describeSchedule, getFeedStatus, runFeedNow, type FeedStatus } from '../lib/rate-feed';
import { useLocale } from './LocaleProvider';

const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** The automatic exchange-rate feed: its source (none yet), what it leaves out, its runs, and running it now. */
export function RateFeedPanel({ token, onLoaded }: { token: string; onLoaded: () => Promise<void> }) {
  const { locale, t } = useLocale();
  const [status, setStatus] = useState<FeedStatus | null>(null);
  const [rateDate, setRateDate] = useState('');
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    let current = true;
    getFeedStatus(token).then(
      (s) => { if (current) setStatus(s); },
      (e: unknown) => { if (current) setMessage({ text: errorText(e, t('feed.loadFailed')), ok: false }); },
    );
    return () => { current = false; };
  }, [token, t]);

  async function runNow() {
    setBusy(true);
    setMessage(null);
    try {
      const run = await runFeedNow(token, rateDate || undefined);
      setMessage({ text: `${run.rate_date}: ${describeRun(run, locale)}`, ok: run.status === 'SUCCEEDED' });
      setStatus(await getFeedStatus(token));
      if (run.rates_created > 0) await onLoaded();
    } catch (e) {
      setMessage({ text: errorText(e, t('feed.runFailed')), ok: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <h2>{t('feed.title')}</h2>
      {message && <p className={message.ok ? 'success' : 'error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
      {!status && !message && <p className="empty">{t('feed.loading')}</p>}
      {status && (
        <>
          <dl className="facts">
            <dt>{t('xr.source')}</dt>
            <dd>
              {status.provider
                ? t('feed.provider', {
                  name: status.provider.name, official: status.provider.isOfficial ? t('feed.official') : t('feed.notOfficial'), source: status.provider.source,
                })
                : `${t('feed.none')} ${status.availableProviders.length > 0
                  ? t('feed.available', { list: status.availableProviders.join(', ') })
                  : t('feed.noneAvailable')}`}
            </dd>
            <dt>{t('feed.schedule')}</dt><dd>{t('feed.scheduleOf', { schedule: describeSchedule(status.schedule, locale) })}</dd>
            <dt>{t('feed.savedAs')}</dt>
            <dd>{t('feed.savedAsText', { types: status.rateTypes.map((type) => (locale === 'en' ? type : describeRateType(type, locale))).join(t('feed.and')) })}</dd>
            {status.neverFromFeed.map((c) => (
              <Fragment key={c.currency}><dt>{t('feed.never', { currency: c.currency })}</dt><dd>{c.reason}</dd></Fragment>
            ))}
          </dl>
          {status.problem && <p className="error">{status.problem}</p>}
          {status.provider && (
            <div className="inline-form">
              <label htmlFor="feed-date">{t('feed.ratesOf')}</label>
              <input id="feed-date" type="date" value={rateDate} onChange={(e) => setRateDate(e.target.value)} />
              <button className="button" type="button" disabled={busy} onClick={() => void runNow()}>{busy ? t('feed.running') : t('feed.runNow')}</button>
            </div>
          )}
          {status.runs.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('feed.col.started')}</th><th>{t('feed.ratesOf')}</th><th>{t('xr.source')}</th><th>{t('feed.col.by')}</th><th>{t('feed.col.status')}</th><th>{t('feed.col.outcome')}</th></tr></thead>
                <tbody>
                  {status.runs.map((r) => (
                    <tr key={r.id}>
                      <td className="date-range">{new Date(r.started_at).toLocaleString(locale === 'ar' ? 'ar-LB-u-nu-latn' : undefined)}</td>
                      <td className="date-range">{r.rate_date}</td>
                      <td>{r.provider}</td>
                      <td>{r.requested_by ? t('feed.operator') : t('feed.bySchedule')}</td>
                      <td><span className="status">{r.status === 'SUCCEEDED' ? t('feed.done') : t('feed.failedStatus')}</span></td>
                      <td>{describeRun(r, locale)}</td>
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
