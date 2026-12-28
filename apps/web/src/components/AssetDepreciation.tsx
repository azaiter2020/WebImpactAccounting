'use client';

import { CalendarClock } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { formatAmount } from '../lib/amounts';
import { errorText } from '../lib/api-error';
import { listDepreciationRuns, periodsToDepreciate, runDepreciation, type DepreciationRunRow } from '../lib/depreciation';
import { listPeriods, periodLabel, type Period } from '../lib/periods';
import { today } from '../lib/reconciliation';
import { EmptyState } from './EmptyState';
import { LoadProblem } from './LoadProblem';
import { AppLink } from './AppLink';
import { useLocale } from './LocaleProvider';
import { useLoads } from '../lib/use-loads';

type Notify = (text: string, ok: boolean) => void;

/**
 * Depreciation runs: each charges every asset in service for one period and posts one journal.
 * The nightly job runs each ended period by itself; someone allowed to can run the next one now.
 * Only the oldest period waiting is offered, so periods are run in order, as the job runs them.
 */
export function DepreciationRunsPanel({ token, entityId, canRun, notify, onRun }: {
  token: string | null; entityId: string; canRun: boolean; notify: Notify;
  /** Called after a run, so the register shows the new book values. */
  onRun: () => void | Promise<void>;
}) {
  const { t, locale } = useLocale();
  const [runs, setRuns] = useState<DepreciationRunRow[] | null>(null);
  const [periods, setPeriods] = useState<Period[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const loads = useLoads();
  const { settle } = loads;

  const load = useCallback(async () => {
    try {
      const [loadedRuns, loadedPeriods] = await Promise.all([
        listDepreciationRuns(token, entityId),
        canRun ? settle('listPeriods', listPeriods(token ?? '', entityId), []) : Promise.resolve([]),
      ]);
      setRuns(loadedRuns);
      setPeriods(loadedPeriods);
      setError('');
    } catch (e) {
      setError(errorText(e, t, t('dep.loadFailed')));
    }
  }, [token, entityId, canRun, t, settle]);
  useEffect(() => { void load(); }, [load]);

  const next = runs ? periodsToDepreciate(periods, runs, today())[0] : undefined;
  const nameOf = (p: Pick<Period, 'name' | 'periodNumber' | 'startDate'>) => periodLabel(p, locale);

  async function run(period: Period) {
    const name = nameOf(period);
    if (!globalThis.confirm(t('dep.confirm', { period: name, date: period.endDate }))) return;
    setBusy(true);
    try {
      const outcome = await runDepreciation(token, entityId, period, `ui-depreciation-${period.id}`);
      const left = outcome.skipped.map((s) => `${s.assetNumber} (${s.reason})`).join('; ');
      const done = outcome.id
        ? t('dep.posted', { period: name, amount: formatAmount(outcome.totalDepreciation ?? '0'), n: outcome.lines?.length ?? 0 })
        : t('dep.nothing', { period: name });
      notify(left ? `${done} ${t('dep.skipped', { list: left })}` : done, true);
      await Promise.all([load(), onRun()]);
    } catch (e) {
      notify(errorText(e, t, t('dep.failed')), false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="dep-title">
      <div className="panel-head">
        <h2 id="dep-title">{t('dep.title')}</h2>
        {canRun && runs && (next ? (
          <div className="inline-form">
            <span className="muted">{t('dep.next', { period: nameOf(next), date: next.endDate })}</span>
            <button className="button" type="button" disabled={busy} onClick={() => void run(next)}>
              {busy ? t('dep.running') : t('dep.run')}
            </button>
          </div>
        ) : <span className="muted">{t('dep.noneWaiting')}</span>)}
      </div>
      <p className="muted">{t('dep.intro')}</p>
      <LoadProblem loads={loads} />
      {error && <p className="error" role="alert">{error}</p>}
      {runs && runs.length === 0 && <EmptyState icon={CalendarClock} title={t('dep.empty')}>{t('dep.emptyBody')}</EmptyState>}
      {runs && runs.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('dep.col.period')}</th><th>{t('dep.col.date')}</th><th className="number">{t('dep.col.assets')}</th>
                <th className="number">{t('dep.col.total')}</th><th>{t('dep.col.journal')}</th><th>{t('dep.col.by')}</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td>{r.periodNumber === null ? '' : nameOf({ name: r.periodName, periodNumber: r.periodNumber, startDate: r.periodStart ?? '' })}</td>
                  <td className="date-range">{r.runDate.slice(0, 10)}</td>
                  <td className="number">{r.assetCount}</td>
                  <td className="number">{formatAmount(r.totalDepreciation ?? '0')}</td>
                  <td>{r.journalId ? <AppLink href={`/journals?id=${encodeURIComponent(r.journalId)}`}>{r.journalNumber ?? t('dep.journal')}</AppLink> : <span className="muted">{t('dep.noJournal')}</span>}</td>
                  <td>{r.createdByName ?? <span className="muted">{t('dep.byJob')}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
