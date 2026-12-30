'use client';

import { errorText } from '../../lib/api-error';
import { Pencil, Plus, Printer, TrendingUp, X } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { Sidebar } from '../../components/Sidebar';
import { LebanonPackPanel } from '../../components/LebanonPackPanel';
import { useSession } from '../../components/SessionProvider';
import { can } from '../../lib/access';
import { localToday } from '../../lib/periods';
import {
  RECOVERABILITY, TAX_TYPES, addNewRate, changesFrom, createTaxCode, emptyForm, filterTaxCodes, formFrom, formProblem, formatRate,
  listTaxCodes, newRateProblem, newTaxCodeBody, recoverabilityLabel, typeLabel, updateTaxCode, versionState,
  type TaxCode, type TaxCodeForm, type TaxType,
} from '../../lib/tax-codes';
import { FormProblem } from '../../components/FormProblem';
import type { Problem } from '../../lib/form-problem';


/** The add/edit form: `editing` is the tax code changed, null when adding one. */
type Editor = { editing: TaxCode | null; form: TaxCodeForm };
type NewRate = { current: TaxCode; rate: string; from: string; nameEn: string; nameAr: string };

const STATE_TONE = { current: 'tone-success', future: 'tone-info', ended: 'tone-neutral', inactive: 'tone-warning' } as const;

export default function TaxCodesPage() {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const canCreate = can(access, 'createTaxCode');
  const canEdit = can(access, 'editTaxCode');
  const [codes, setCodes] = useState<TaxCode[] | null>(null);
  const [search, setSearch] = useState('');
  const [type, setType] = useState<TaxType | ''>('');
  const [showEnded, setShowEnded] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [newRate, setNewRate] = useState<NewRate | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem | string>('');
  const [notice, setNotice] = useState('');
  const today = localToday(new Date());

  async function load() {
    if (!token || !entityId) return;
    try {
      setCodes(await listTaxCodes(token, entityId));
    } catch (e) {
      setError(errorText(e, t, t('tax.err.load')));
    }
  }

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    listTaxCodes(token, entityId).then(
      (loaded) => { if (current) setCodes(loaded); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('tax.err.load'))); },
    );
    return () => { current = false; };
  }, [token, entityId, t]);

  const shown = useMemo(() => (codes ? filterTaxCodes(codes, search, type, showEnded, today) : null), [codes, search, type, showEnded, today]);
  const endedCount = codes ? codes.filter((c) => versionState(c, today) === 'ended').length : 0;

  function open(next: Editor | null) {
    setEditor(next);
    setNewRate(null);
    setError('');
    setNotice('');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editor) return;
    const problem = formProblem(editor.form, locale);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError('');
    try {
      if (editor.editing) {
        const change = changesFrom(editor.editing, editor.form);
        if (Object.keys(change).length === 0) { setEditor(null); return; }
        await updateTaxCode(token, entityId, editor.editing.id, change);
        setNotice(t('tax.saved', { code: editor.form.code.trim() }));
      } else {
        await createTaxCode(token, entityId, newTaxCodeBody(editor.form));
        setNotice(t('tax.added', { code: editor.form.code.trim() }));
      }
      setEditor(null);
      await load();
    } catch (e) {
      setError(errorText(e, t, t('tax.err.save')));
    } finally {
      setBusy(false);
    }
  }

  async function saveNewRate(event: FormEvent) {
    event.preventDefault();
    if (!newRate) return;
    const problem = newRateProblem(newRate.current, newRate.rate, newRate.from, locale);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError('');
    try {
      if (!newRate.nameEn.trim()) { setError(t('tax.pv.name')); return; }
      await addNewRate(token, entityId, newRate.current, Number(newRate.rate), newRate.from, { nameEn: newRate.nameEn, nameAr: newRate.nameAr });
      setNotice(t('tax.nr.done', { code: newRate.current.code, rate: formatRate(Number(newRate.rate)), date: newRate.from }));
      setNewRate(null);
      await load();
    } catch (e) {
      setError(errorText(e, t, t('tax.err.save')));
    } finally {
      setBusy(false);
    }
  }

  async function accept(c: TaxCode) {
    setBusy(true);
    setError('');
    try {
      await updateTaxCode(token, entityId, c.id, { source: null });
      setNotice(t('lp.accepted', { code: c.code }));
      await load();
    } catch (e) {
      setError(errorText(e, t, t('tax.err.save')));
    } finally {
      setBusy(false);
    }
  }

  const set = <K extends keyof TaxCodeForm>(key: K, value: TaxCodeForm[K]) =>
    setEditor((current) => (current ? { ...current, form: { ...current.form, [key]: value } } : current));
  const locked = Boolean(editor?.editing?.inUse);
  const name = (c: TaxCode) => (locale === 'ar' && c.nameAr ? c.nameAr : c.nameEn);
  const otherName = (c: TaxCode) => (locale === 'ar' ? (c.nameAr ? c.nameEn : null) : c.nameAr);
  // A code's latest version is the one a new rate follows.
  const latest = (c: TaxCode) => !(codes ?? []).some((o) => o.code === c.code && o.effectiveFrom > c.effectiveFrom);

  return (
    <div className="shell">
      <Sidebar active="tax-codes" />
      <main className="main">
        <PageHeader screen="tax-codes" title="Tax codes" actionsClassName="no-print" actions={<>
          <button type="button" className="button secondary" disabled={!shown || shown.length === 0} onClick={() => globalThis.print()}>
            <Printer size={16} aria-hidden="true" /> {t('report.print')}
          </button>
          {canCreate && entityId && (
            <button type="button" className="button" onClick={() => open({ editing: null, form: { ...emptyForm(), effectiveFrom: today } })}>
              <Plus size={16} aria-hidden="true" /> {t('tax.new')}
            </button>
          )}
        </>} />

        <SessionNotice />
        <FormProblem problem={error} form={newRate ? 'nr' : 'tc'} className="error" />
        {notice && <p className="success" role="status">{notice}</p>}
        {canCreate && entityId && <LebanonPackPanel token={token} entityId={entityId} part="taxCodes" onLoaded={load} />}

        {editor && (
          <section className="panel no-print" aria-labelledby="tax-form-title">
            <div className="panel-head">
              <h2 id="tax-form-title">{editor.editing ? t('tax.edit', { code: editor.editing.code }) : t('tax.new')}</h2>
              <button type="button" className="icon-button" aria-label={t('tax.close')} onClick={() => setEditor(null)}><X size={18} aria-hidden="true" /></button>
            </div>
            {locked && <p className="note">{t('tax.lockedNote')}</p>}
            <form className="form" onSubmit={save}>
              <div className="field">
                <label htmlFor="tc-code">{t('tax.col.code')}</label>
                <input id="tc-code" dir="ltr" required maxLength={50} disabled={locked} value={editor.form.code} onChange={(e) => set('code', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="tc-type">{t('tax.col.type')}</label>
                <select id="tc-type" disabled={locked} value={editor.form.type} onChange={(e) => set('type', e.target.value as TaxType)}>
                  {TAX_TYPES.map((v) => <option key={v} value={v}>{typeLabel(v, locale)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="tc-name">{t('tax.nameEn')}</label>
                <input id="tc-name" dir="ltr" required maxLength={255} value={editor.form.nameEn} onChange={(e) => set('nameEn', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="tc-name-ar">{t('tax.nameAr')}</label>
                <input id="tc-name-ar" dir="rtl" maxLength={255} value={editor.form.nameAr} onChange={(e) => set('nameAr', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="tc-rate">{t('tax.rate')}</label>
                <input id="tc-rate" dir="ltr" inputMode="decimal" required disabled={locked} value={editor.form.rate} onChange={(e) => set('rate', e.target.value)} />
                <span className="note">{t('tax.rateNote')}</span>
              </div>
              <div className="field">
                <label htmlFor="tc-rec">{t('tax.col.recoverability')}</label>
                <select id="tc-rec" disabled={locked} value={editor.form.recoverability} onChange={(e) => set('recoverability', e.target.value as TaxCodeForm['recoverability'])}>
                  <option value="">{t('tax.rec.none')}</option>
                  {RECOVERABILITY.map((v) => <option key={v} value={v}>{recoverabilityLabel(v, locale)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="tc-from">{t('tax.from')}</label>
                <input id="tc-from" type="date" required disabled={locked} value={editor.form.effectiveFrom} onChange={(e) => set('effectiveFrom', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="tc-to">{t('tax.to')}</label>
                <input id="tc-to" type="date" value={editor.form.effectiveTo} onChange={(e) => set('effectiveTo', e.target.value)} />
                <span className="note">{t('tax.toNote')}</span>
              </div>
              <div className="field">
                <label htmlFor="tc-box">{t('tax.col.box')}</label>
                <input id="tc-box" dir="ltr" maxLength={50} value={editor.form.reportingBox} onChange={(e) => set('reportingBox', e.target.value)} />
                <span className="note">{t('tax.boxNote')}</span>
              </div>
              <div className="field">
                <label htmlFor="tc-basis">{t('tax.basis')}</label>
                <input id="tc-basis" dir="ltr" maxLength={50} disabled={locked} value={editor.form.calculationBasis} onChange={(e) => set('calculationBasis', e.target.value)} />
              </div>
              <fieldset className="choice full">
                <legend>{t('tax.options')}</legend>
                <label><input type="checkbox" checked={editor.form.isActive} onChange={(e) => set('isActive', e.target.checked)} /> {t('tax.active')}</label>
              </fieldset>
              <div className="actions">
                <button type="button" className="button secondary" onClick={() => setEditor(null)}>{t('tax.cancel')}</button>
                <button type="submit" className="button" disabled={busy}>{busy ? t('tax.saving') : editor.editing ? t('tax.save') : t('tax.add')}</button>
              </div>
            </form>
          </section>
        )}

        {newRate && (
          <section className="panel no-print" aria-labelledby="tax-rate-title">
            <div className="panel-head">
              <h2 id="tax-rate-title">{t('tax.nr.title', { code: newRate.current.code })}</h2>
              <button type="button" className="icon-button" aria-label={t('tax.close')} onClick={() => setNewRate(null)}><X size={18} aria-hidden="true" /></button>
            </div>
            <p className="note">{newRate.current.effectiveTo
              ? t('tax.nr.explainEnded', { date: newRate.current.effectiveTo })
              : t('tax.nr.explain', { rate: formatRate(newRate.current.rate) })}</p>
            <form className="form" onSubmit={saveNewRate}>
              <div className="field">
                <label htmlFor="nr-rate">{t('tax.rate')}</label>
                <input id="nr-rate" dir="ltr" inputMode="decimal" required autoFocus value={newRate.rate} onChange={(e) => setNewRate({ ...newRate, rate: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="nr-from">{t('tax.nr.from')}</label>
                <input id="nr-from" type="date" required value={newRate.from} onChange={(e) => setNewRate({ ...newRate, from: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="nr-name">{t('tax.nameEn')}</label>
                <input id="nr-name" dir="ltr" required maxLength={255} value={newRate.nameEn} onChange={(e) => setNewRate({ ...newRate, nameEn: e.target.value })} />
                <span className="note">{t('tax.nr.nameNote')}</span>
              </div>
              <div className="field">
                <label htmlFor="nr-name-ar">{t('tax.nameAr')}</label>
                <input id="nr-name-ar" dir="rtl" maxLength={255} value={newRate.nameAr} onChange={(e) => setNewRate({ ...newRate, nameAr: e.target.value })} />
              </div>
              <div className="actions">
                <button type="button" className="button secondary" onClick={() => setNewRate(null)}>{t('tax.cancel')}</button>
                <button type="submit" className="button" disabled={busy}>{busy ? t('tax.saving') : t('tax.nr.save')}</button>
              </div>
            </form>
          </section>
        )}

        <section className="panel">
          <h2>{t('tax.listTitle')}</h2>
          <p className="muted">{t('tax.explain')}</p>
          <div className="inline-form no-print">
            <label htmlFor="tc-search">{t('tax.find')}</label>
            <input id="tc-search" type="search" placeholder={t('tax.findHint')} value={search} onChange={(e) => setSearch(e.target.value)} />
            <label htmlFor="tc-type-filter">{t('tax.col.type')}</label>
            <select id="tc-type-filter" className="compact-select" value={type} onChange={(e) => setType(e.target.value as TaxType | '')}>
              <option value="">{t('tax.allTypes')}</option>
              {TAX_TYPES.map((v) => <option key={v} value={v}>{typeLabel(v, locale)}</option>)}
            </select>
            <label><input type="checkbox" checked={showEnded} onChange={(e) => setShowEnded(e.target.checked)} /> {t('tax.showEnded', { n: endedCount })}</label>
          </div>
          {shown && shown.length > 0 && (
            <p className="print-only muted">
              {[
                `${t('tax.printAsOf')} ${today}`,
                type ? `${t('tax.col.type')}: ${typeLabel(type, locale)}` : null,
                search.trim() ? `${t('tax.find')}: ${search.trim()}` : null,
                t(showEnded ? 'tax.printWithEnded' : 'tax.printCurrent'),
                t('tax.printCount', { count: String(shown.length) }),
              ].filter(Boolean).join(' · ')}
            </p>
          )}
          {token && entityId && !codes && !error && <p className="empty">{t('tax.loading')}</p>}
          {codes && codes.length === 0 && <p className="empty">{t('tax.none')}</p>}
          {shown && codes && codes.length > 0 && shown.length === 0 && <p className="empty">{t('tax.noMatch')}</p>}
          {shown && shown.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('tax.col.code')}</th><th>{t('tax.col.name')}</th><th>{t('tax.col.type')}</th><th className="number">{t('tax.col.rate')}</th>
                    <th>{t('tax.col.recoverability')}</th><th>{t('tax.col.valid')}</th><th>{t('tax.col.box')}</th><th>{t('tax.col.state')}</th>
                    {(canEdit || canCreate) && <th className="no-print"><span className="visually-hidden">{t('tax.col.actions')}</span></th>}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((c) => {
                    const state = versionState(c, today);
                    const other = otherName(c);
                    return (
                      <tr key={c.id}>
                        <td><strong className="account-code">{c.code}</strong></td>
                        <td>{name(c)}{other && <span className="secondary-name" dir={locale === 'ar' ? 'ltr' : 'rtl'}>{other}</span>}</td>
                        <td>{typeLabel(c.type, locale)}</td>
                        <td className="number">{formatRate(c.rate)}</td>
                        <td>{c.recoverability ? recoverabilityLabel(c.recoverability, locale) : '—'}</td>
                        <td className="date-range">{c.effectiveTo ? t('tax.range', { from: c.effectiveFrom, to: c.effectiveTo }) : t('tax.rangeOpen', { from: c.effectiveFrom })}</td>
                        <td>{c.reportingBox ?? '—'}</td>
                        <td>
                          <span className={`state ${STATE_TONE[state]}`}>{t(`tax.state.${state}`)}</span>
                          {c.inUse && <span className="tag" title={t('tax.inUseNote')}>{t('tax.inUse')}</span>}
                          {c.source && <span className="tag tone-warning" title={c.source}>{t('lp.notReviewed')}</span>}
                        </td>
                        {(canEdit || canCreate) && (
                          <td className="row-actions no-print">
                            {canEdit && (
                              <button type="button" className="icon-button" aria-label={t('tax.editLabel', { code: c.code })} title={t('tax.editLabel', { code: c.code })}
                                onClick={() => open({ editing: c, form: formFrom(c) })}><Pencil size={16} aria-hidden="true" /></button>
                            )}
                            {canEdit && c.source && (
                              <button type="button" className="button secondary small" disabled={busy} title={c.source}
                                onClick={() => void accept(c)}>{t('lp.accept')}</button>
                            )}
                            {canEdit && canCreate && latest(c) && (
                              <button type="button" className="icon-button" aria-label={t('tax.nr.label', { code: c.code })} title={t('tax.nr.label', { code: c.code })}
                                onClick={() => { open(null); setNewRate({ current: c, rate: '', from: '', nameEn: c.nameEn, nameAr: c.nameAr ?? '' }); }}><TrendingUp size={16} aria-hidden="true" /></button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
