'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { FormProblem } from '../../../components/FormProblem';
import { problemIn, type Problem } from '../../../lib/form-problem';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { SessionNotice } from '../../../components/SessionNotice';
import { Sidebar } from '../../../components/Sidebar';
import { useSession } from '../../../components/SessionProvider';
import { can } from '../../../lib/access';
import { errorText } from '../../../lib/api-error';
import {
  SERIES_GROUPS, SERIES_TYPES, blankSeries, listSeries, removeSeries, saveSeries, seriesForm, seriesPreview, seriesProblem, type Series, type SeriesForm, type SeriesType,
} from '../../../lib/document-series';

/**
 * Settings › Document numbering: the series documents (invoices, credit notes, quotations, orders, requisitions, receipts, payments, transfers and stock movements) take their numbers from
 * when they are saved without one.
 */
export default function NumberingPage() {
  const { token, entityId, access } = useSession();
  const { t } = useLocale();
  const mayManage = can(access, 'manageSeries');
  const [series, setSeries] = useState<Series[] | null>(null);
  const [forms, setForms] = useState<Partial<Record<SeriesType, SeriesForm>>>({});
  const [error, setError] = useState<Problem | string>('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!token || !entityId) return;
    try {
      const loaded = await listSeries(token, entityId);
      setSeries(loaded);
      setForms(Object.fromEntries(SERIES_TYPES.map((type) => {
        const s = loaded.find((x) => x.type === type);
        return [type, s ? seriesForm(s) : blankSeries(type)];
      })));
      setError('');
    } catch (e) {
      setError(errorText(e, t, t('dseries.loadFailed')));
    }
  }, [token, entityId, t]);
  useEffect(() => { void load(); }, [load]);

  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true); setError(''); setNotice('');
    try {
      await work();
      setNotice(done);
      await load();
    } catch (e) {
      setError(errorText(e, t, t('dseries.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  function save(type: SeriesType, e: FormEvent) {
    e.preventDefault();
    const f = forms[type];
    if (!f || !entityId) return;
    const p = seriesProblem(f);
    if (p) { setError(problemIn(`${type}-${p}`, t(`dseries.problem.${p}`))); return; }
    void run(() => saveSeries(token, entityId, type, f), t('dseries.saved', { next: seriesPreview(f) ?? '' }));
  }

  return (
    <div className="shell">
      <Sidebar active="numbering" />
      <main className="main">
        <PageHeader screen="numbering" title="Document numbering" />
        <SessionNotice />
        <FormProblem problem={error} form="dseries" className="error" />
        {notice && <p className="success" role="status">{notice}</p>}
        <p className="muted">{t('dseries.intro')}</p>
        {series && SERIES_GROUPS.map((group) => (
        <section key={group.key} className="panel" aria-labelledby={`dseries-${group.key}`}>
          <div className="panel-head">
            <h2 id={`dseries-${group.key}`}>{t(`dseries.group.${group.key}`)}</h2>
            <span className="muted">{t('dseries.groupCount', { on: String(group.types.filter((type) => series.some((s) => s.type === type)).length), all: String(group.types.length) })}</span>
          </div>
          {group.types.map((type) => {
            const f = forms[type] ?? blankSeries(type);
            const current = series.find((s) => s.type === type) ?? null;
            const set = (patch: Partial<SeriesForm>) => setForms({ ...forms, [type]: { ...f, ...patch } });
            const preview = seriesPreview(f);
            return (
              <form key={type} className="series-row" noValidate onSubmit={(e) => save(type, e)} aria-label={t(`dseries.type.${type}`)}>
                <div className="series-name">
                  <h3>{t(`dseries.type.${type}`)}</h3>
                  <span className={current ? 'state tone-success' : 'muted'}>{current ? t('dseries.current', { next: current.next }) : t('dseries.off')}</span>
                </div>
                <div className="field"><label htmlFor={`dseries-${type}-prefix`}>{t('dseries.prefix')}</label>
                  <input id={`dseries-${type}-prefix`} dir="ltr" maxLength={30} value={f.prefix} disabled={!mayManage} onChange={(e) => set({ prefix: e.target.value })} /></div>
                <div className="field"><label htmlFor={`dseries-${type}-next`}>{t('dseries.nextNumber')}</label>
                  <input id={`dseries-${type}-next`} inputMode="numeric" value={f.nextNumber} disabled={!mayManage} onChange={(e) => set({ nextNumber: e.target.value })} /></div>
                <div className="field"><label htmlFor={`dseries-${type}-digits`}>{t('dseries.digits')}</label>
                  <input id={`dseries-${type}-digits`} inputMode="numeric" value={f.digits} disabled={!mayManage} onChange={(e) => set({ digits: e.target.value })} /></div>
                <p className="series-preview">{preview ? t('dseries.preview', { next: preview }) : <span className="warning-text">{t(`dseries.problem.${seriesProblem(f) ?? 'next'}`)}</span>}</p>
                {mayManage && (
                  <div className="series-actions">
                    <button className="button" type="submit" disabled={busy}>{t(current ? 'dseries.save' : 'dseries.start')}</button>
                    {current && (
                      <button className="button secondary" type="button" disabled={busy}
                        onClick={() => entityId && void run(() => removeSeries(token, entityId, type), t('dseries.stopped'))}>{t('dseries.stop')}</button>
                    )}
                  </div>
                )}
              </form>
            );
          })}
        </section>
        ))}
      </main>
    </div>
  );
}
