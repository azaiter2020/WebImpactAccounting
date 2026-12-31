'use client';

import { Pencil, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { FormDialog } from '../../../components/FormDialog';
import { FormProblem } from '../../../components/FormProblem';
import { problemIn, type Problem } from '../../../lib/form-problem';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { ScreenMessage } from '../../../components/ScreenMessage';
import { SessionNotice } from '../../../components/SessionNotice';
import { Sidebar } from '../../../components/Sidebar';
import { useSession } from '../../../components/SessionProvider';
import { can } from '../../../lib/access';
import { errorText } from '../../../lib/api-error';
import {
  SERIES_GROUPS, bulkForms, listSeries, removeSeries, saveSeries, seriesForm, seriesPreview, seriesProblem, withReset,
  type Series, type SeriesForm, type SeriesList, type SeriesReset,
} from '../../../lib/document-series';

const RESETS: readonly SeriesReset[] = ['NEVER', 'YEARLY', 'MONTHLY'];

/**
 * Settings › Document numbering: every series the company's documents and records take their numbers
 * from when they are saved without one: the next number, when the numbers restart and with which one.
 */
export default function NumberingPage() {
  const { token, entityId, access } = useSession();
  const { t } = useLocale();
  const mayManage = can(access, 'manageSeries');
  const [list, setList] = useState<SeriesList | null>(null);
  const [editing, setEditing] = useState<{ series: Series; form: SeriesForm } | null>(null);
  const [all, setAll] = useState<{ reset: SeriesReset; startNumber: string } | null>(null);
  const [error, setError] = useState<Problem | string>('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!token || !entityId) return;
    try {
      setList(await listSeries(token, entityId));
    } catch (e) {
      setError(errorText(e, t, t('dseries.loadFailed')));
    }
  }, [token, entityId, t]);
  useEffect(() => { void load(); }, [load]);

  async function run(work: () => Promise<string>) {
    setBusy(true); setError(''); setNotice('');
    try {
      const done = await work();
      await load();
      setEditing(null);
      setAll(null);
      setNotice(done);
    } catch (e) {
      await load();
      setError(errorText(e, t, t('dseries.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    if (!editing || !entityId) return;
    const { series, form } = editing;
    const wrong = seriesProblem(form);
    if (wrong) { setError(problemIn(wrong === 'period' ? 'prefix' : wrong, t(`dseries.problem.${wrong}`))); return; }
    // The next number goes along when it was changed, or when the count it belonged to is another one now.
    const nextChanged = form.nextNumber.trim() !== String(series.nextNumber);
    void run(async () => t('dseries.saved', { next: (await saveSeries(token, entityId, series.type, form, nextChanged)).next }));
  }

  const changes = all && list && Number(all.startNumber) >= 1 ? bulkForms(list.series, all.reset, all.startNumber) : [];
  function saveAll(e: FormEvent) {
    e.preventDefault();
    if (!all || !entityId) return;
    if (!/^\d{1,12}$/.test(all.startNumber.trim()) || Number(all.startNumber) < 1) { setError(problemIn('all-start', t('dseries.problem.start'))); return; }
    void run(async () => {
      let done = 0;
      for (const { type, form } of changes) {
        try {
          await saveSeries(token, entityId, type, form, false);
        } catch (failed) {
          throw new Error(t('dseries.allStopped', { done, count: changes.length, name: t(`dseries.type.${type}`), reason: errorText(failed, t, t('dseries.saveFailed')) }), { cause: failed });
        }
        done += 1;
      }
      return t('dseries.allSaved', { count: done });
    });
  }

  const resetSelect = (id: string, value: SeriesReset, onChange: (reset: SeriesReset) => void) => (
    <div className="field">
      <label htmlFor={id}>{t('dseries.restartField')}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as SeriesReset)}>
        {RESETS.map((reset) => <option key={reset} value={reset}>{t(`dseries.reset.${reset}`)}</option>)}
      </select>
    </div>
  );
  const form = editing?.form;
  const set = (patch: Partial<SeriesForm>) => setEditing((now) => now && { ...now, form: { ...now.form, ...patch } });
  const preview = form && list ? seriesPreview(form, list.date, list.fiscalYearStart) : null;

  return (
    <div className="shell">
      <Sidebar active="numbering" />
      <main className="main">
        <PageHeader screen="numbering" title="Document numbering" actions={mayManage && list ? (
          <button className="button" type="button" onClick={() => { setError(''); setNotice(''); setAll({ reset: 'YEARLY', startNumber: '1' }); }}>
            <RotateCcw size={16} aria-hidden="true" /> {t('dseries.all')}
          </button>
        ) : undefined} />
        <SessionNotice />
        <FormProblem problem={error} form="dseries" className="error" />
        <ScreenMessage ok text={notice} />
        <p className="muted">{t('dseries.intro')}</p>
        {list && SERIES_GROUPS.map((group) => (
          <section key={group.key} className="panel" aria-labelledby={`dseries-${group.key}`}>
            <h2 id={`dseries-${group.key}`}>{t(`dseries.group.${group.key}`)}</h2>
            <div className="table-wrap">
              <table className="series-table">
                <thead>
                  <tr>
                    <th>{t('dseries.col.what')}</th><th>{t('dseries.nextNumber')}</th><th>{t('dseries.col.restarts')}</th>
                    <th className="number">{t('dseries.col.start')}</th><th>{t('dseries.col.numbering')}</th>
                    {mayManage && <th><span className="visually-hidden">{t('dseries.edit')}</span></th>}
                  </tr>
                </thead>
                <tbody>
                  {group.types.map((type) => {
                    const s = list.series.find((x) => x.type === type);
                    if (!s) return null;
                    const name = t(`dseries.type.${type}`);
                    return (
                      <tr key={type}>
                        <td>{name}</td>
                        <td>{s.active ? <span className="account-code" dir="ltr">{s.next}</span> : '—'}</td>
                        <td>{s.active ? t(`dseries.reset.${s.reset}`) : '—'}</td>
                        <td className="number">{s.active ? s.startNumber : '—'}</td>
                        <td><span className={`state ${s.active ? 'tone-success' : 'tone-neutral'}`}>{t(s.active ? 'dseries.automatic' : 'dseries.typed')}</span></td>
                        {mayManage && (
                          <td className="row-actions">
                            <button className="button secondary small" type="button" aria-label={t('dseries.editOf', { name })}
                              onClick={() => { setError(''); setNotice(''); setEditing({ series: s, form: seriesForm(s) }); }}>
                              <Pencil size={14} aria-hidden="true" /> {t('dseries.edit')}
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        ))}

        {editing && form && (
          <FormDialog title={t(`dseries.type.${editing.series.type}`)} onClose={() => setEditing(null)}>
            <form className="form" noValidate onSubmit={save}>
              {resetSelect('dseries-reset', form.reset, (reset) => set(reset === editing.series.reset
                ? { ...seriesForm(editing.series), startNumber: form.startNumber, digits: form.digits } : withReset(form, reset)))}
              <div className="field">
                <label htmlFor="dseries-prefix">{t('dseries.prefix')}</label>
                <input id="dseries-prefix" dir="ltr" maxLength={30} value={form.prefix} aria-describedby="dseries-prefix-hint" onChange={(e) => set({ prefix: e.target.value })} />
                <span className="muted" id="dseries-prefix-hint">{t('dseries.prefixHint')}</span>
              </div>
              <div className="field">
                <label htmlFor="dseries-start">{t('dseries.startField')}</label>
                {/* Until a count has begun, the next number is the first one. */}
                <input id="dseries-start" inputMode="numeric" value={form.startNumber} aria-describedby={form.reset === 'NEVER' ? undefined : 'dseries-start-hint'}
                  onChange={(e) => set({ startNumber: e.target.value, ...(form.nextNumber === form.startNumber ? { nextNumber: e.target.value } : {}) })} />
                {form.reset !== 'NEVER' && <span className="muted" id="dseries-start-hint">{t('dseries.startHint')}</span>}
              </div>
              <div className="field">
                <label htmlFor="dseries-next">{t('dseries.nextNumber')}</label>
                <input id="dseries-next" inputMode="numeric" value={form.nextNumber} aria-describedby={form.reset === 'NEVER' ? undefined : 'dseries-next-hint'} onChange={(e) => set({ nextNumber: e.target.value })} />
                {form.reset !== 'NEVER' && <span className="muted" id="dseries-next-hint">{t('dseries.nextHint')}</span>}
              </div>
              <div className="field">
                <label htmlFor="dseries-digits">{t('dseries.digits')}</label>
                <input id="dseries-digits" inputMode="numeric" value={form.digits} onChange={(e) => set({ digits: e.target.value })} />
              </div>
              <p className="full-line" role="status">{preview ? <strong dir="auto">{t('dseries.preview', { next: preview })}</strong>
                : <span className="warning-text">{t(`dseries.problem.${seriesProblem(form) ?? 'next'}`)}</span>}</p>
              <div className="actions">
                {editing.series.active && !editing.series.alwaysOn && (
                  <button className="button secondary" type="button" disabled={busy}
                    onClick={() => entityId && void run(async () => { await removeSeries(token, entityId, editing.series.type); return t('dseries.stopped'); })}>{t('dseries.stop')}</button>
                )}
                <button className="button" type="submit" disabled={busy}>{t('dseries.save')}</button>
                <button className="button secondary" type="button" onClick={() => setEditing(null)}>{t('dseries.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {all && (
          <FormDialog title={t('dseries.all')} onClose={() => setAll(null)}>
            <p className="muted">{t('dseries.allIntro')}</p>
            <form className="form" noValidate onSubmit={saveAll}>
              {resetSelect('dseries-all-reset', all.reset, (reset) => setAll({ ...all, reset }))}
              <div className="field">
                <label htmlFor="dseries-all-start">{t('dseries.startField')}</label>
                <input id="dseries-all-start" inputMode="numeric" value={all.startNumber} onChange={(e) => setAll({ ...all, startNumber: e.target.value })} />
              </div>
              {changes.length === 0 && Number(all.startNumber) >= 1 && <p className="full-line muted">{t('dseries.allSame')}</p>}
              <div className="actions">
                <button className="button" type="submit" disabled={busy || changes.length === 0}>{t('dseries.allApply', { count: changes.length })}</button>
                <button className="button secondary" type="button" onClick={() => setAll(null)}>{t('dseries.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}
      </main>
    </div>
  );
}
