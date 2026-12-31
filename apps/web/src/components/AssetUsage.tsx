'use client';

import { Gauge } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { formatAmount, subtractAmounts } from '../lib/amounts';
import { errorText } from '../lib/api-error';
import { listUsage, recordUsage, usagePeriods, usageProblem, type AssetUsage } from '../lib/assets';
import { listDepreciationRuns } from '../lib/depreciation';
import { problemIn, type Problem } from '../lib/form-problem';
import { listPeriods, periodLabel, type Period } from '../lib/periods';
import { today } from '../lib/reconciliation';
import { FormDialog } from './FormDialog';
import { FormProblem } from './FormProblem';
import { useLocale } from './LocaleProvider';

/**
 * Units used per period by an asset depreciated by units of production: each depreciation run
 * charges the units recorded up to its period. Shows nothing for assets depreciated another way.
 * Recording needs assets.usage.record, and only periods not depreciated yet are offered.
 */
export function AssetUsagePanel({ token, entityId, assetId, disposed, canRecord }: {
  token: string | null; entityId: string; assetId: string; disposed: boolean; canRecord: boolean;
}) {
  const { t, locale } = useLocale();
  const [usage, setUsage] = useState<AssetUsage | null>(null);
  const [periods, setPeriods] = useState<Period[]>([]);
  const [error, setError] = useState('');
  const [form, setForm] = useState<{ periodId: string; units: string; note: string } | null>(null);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => listUsage(token, entityId, assetId), [token, entityId, assetId]);
  useEffect(() => {
    let current = true;
    load().then(
      (u) => { if (current) { setUsage(u); setError(''); } },
      (e: unknown) => { if (current) setError(errorText(e, t, t('usage.loadFailed'))); },
    );
    return () => { current = false; };
  }, [load, t]);

  /** The form for a period, filled with what is already recorded in it. */
  const formFor = (periodId: string) => {
    const recorded = usage?.usage.find((u) => u.periodId === periodId);
    return { periodId, units: recorded ? String(Number(recorded.units)) : '', note: recorded?.note ?? '' };
  };

  async function open() {
    setBusy(true);
    setProblem('');
    try {
      const [all, runs] = await Promise.all([listPeriods(token ?? '', entityId), listDepreciationRuns(token, entityId)]);
      const choices = usagePeriods(all, runs, today());
      setPeriods(choices);
      setForm(formFor(choices.at(-1)?.id ?? ''));
    } catch (e) {
      setError(errorText(e, t, t('usage.loadFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    const stop = usageProblem(form);
    if (stop) { setProblem(problemIn(stop, t(`usage.problem.${stop}`))); return; }
    setBusy(true);
    setProblem('');
    try {
      await recordUsage(token, entityId, assetId, form);
      setUsage(await load());
      setForm(null);
    } catch (e) {
      setProblem(errorText(e, t, t('usage.failed')));
    } finally {
      setBusy(false);
    }
  }

  if (error) return <p className="error" role="alert">{error}</p>;
  if (!usage || usage.totalUnits === null) return null;
  return (
    <>
      <div className="topbar">
        <h3><Gauge size={16} aria-hidden /> {t('usage.title')}</h3>
        {canRecord && !disposed && (
          <button className="button secondary" type="button" disabled={busy} onClick={() => void open()}>{t('usage.record')}</button>
        )}
      </div>
      <dl className="facts">
        <dt>{t('p4.totalUnits')}</dt><dd>{formatAmount(usage.totalUnits)}</dd>
        <dt>{t('usage.recorded')}</dt><dd>{formatAmount(usage.unitsRecorded)}</dd>
        <dt>{t('usage.left')}</dt><dd>{formatAmount(subtractAmounts(usage.totalUnits, usage.unitsRecorded))}</dd>
      </dl>
      <p className="muted">{t('usage.intro')}</p>
      {form && periods.length === 0 && <p className="muted" role="status">{t('usage.noPeriod')}</p>}
      {form && periods.length > 0 && (
        <FormDialog title={t('usage.record')} onClose={() => setForm(null)}>
          <form className="form" onSubmit={(e) => void save(e)} noValidate aria-label={t('usage.record')}>
            <div className="field">
              <label htmlFor="usage-period">{t('dep.col.period')}</label>
              <select id="usage-period" value={form.periodId} onChange={(e) => { setForm(formFor(e.target.value)); setProblem(''); }}>
                {periods.map((p) => <option key={p.id} value={p.id}>{periodLabel(p, locale)}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="usage-units">{t('usage.units')}</label>
              <input id="usage-units" type="number" min="0" step="any" value={form.units} onChange={(e) => { setForm({ ...form, units: e.target.value }); setProblem(''); }} />
            </div>
            <div className="field full-line">
              <label htmlFor="usage-note">{t('aplace.note')}</label>
              <input id="usage-note" maxLength={1000} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
            </div>
            <FormProblem problem={problem} form="usage" />
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('usage.save')}</button>
              <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('p4.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
      {usage.usage.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>{t('dep.col.period')}</th><th className="number">{t('usage.units')}</th><th>{t('aplace.note')}</th></tr></thead>
            <tbody>
              {usage.usage.map((u) => (
                <tr key={u.periodId}>
                  <td>{periodLabel({ name: u.periodName ?? '', periodNumber: 0, startDate: u.startDate.slice(0, 10) }, locale)}</td>
                  <td className="number">{formatAmount(u.units)}</td>
                  <td>{u.note ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
