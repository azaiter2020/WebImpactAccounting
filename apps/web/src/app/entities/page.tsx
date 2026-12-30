'use client';

import { errorText } from '../../lib/api-error';
import { localToday } from '../../lib/periods';
import { Pencil, Plus, Power, PowerOff, Printer, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { can } from '../../lib/access';
import { listCatalogue, type Currency } from '../../lib/currencies';
import {
  changedEntityFields, createEntity, createEntityBody, emptyEntityForm, entityFormProblem, formFromEntity, getEntity, listAllEntities,
  monthName, sortEntities, updateEntity,
  type EntityDetail, type EntityForm, type EntitySummary,
} from '../../lib/entities';
import { FormProblem } from '../../components/FormProblem';
import type { Problem } from '../../lib/form-problem';

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

/** The add/edit form: `editing` is the company changed, null when adding one. */
type Editor = { editing: EntityDetail | null; form: EntityForm };

export default function EntitiesPage() {
  const { token, entityId, access, session, setSession } = useSession();
  const { locale, t } = useLocale();
  const [entities, setEntities] = useState<EntitySummary[] | null>(null);
  const [currencies, setCurrencies] = useState<Currency[] | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  /** The company waiting for the user to confirm its deactivation. */
  const [confirming, setConfirming] = useState<EntitySummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem | string>('');
  const [notice, setNotice] = useState('');
  const canAdd = can(access, 'addEntity');
  const canEdit = can(access, 'editEntity');

  const load = useCallback(async () => {
    if (!token) return;
    setEntities(await listAllEntities(token));
  }, [token]);

  useEffect(() => {
    load().catch((e: unknown) => setError(errorText(e, t, t('ent.err.load'))));
  }, [load, t]);

  // The currencies a company can keep its books in: the active catalogue.
  useEffect(() => {
    if (!editor || currencies || !token) return;
    listCatalogue(token).then((list) => setCurrencies(list.filter((c) => c.isActive)), () => setCurrencies([]));
  }, [editor, currencies, token]);

  const shown = useMemo(() => (entities ? sortEntities(entities) : null), [entities]);

  function reset() {
    setError('');
    setNotice('');
    setConfirming(null);
  }

  async function startEdit(entity: EntitySummary) {
    reset();
    try {
      const detail = await getEntity(token, entity.id);
      setEditor({ editing: detail, form: formFromEntity(detail) });
    } catch (e) {
      setError(errorText(e, t, t('ent.err.load')));
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editor) return;
    const problem = entityFormProblem(editor.form, locale);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError('');
    try {
      const name = editor.form.name.trim();
      if (editor.editing) {
        const change = changedEntityFields(editor.editing, editor.form);
        if (Object.keys(change).length > 0) await updateEntity(token, editor.editing.id, change);
        // The menu shows the current company's name: keep it in step.
        if (editor.editing.id === entityId && session && session.entityName !== name) setSession({ ...session, entityName: name });
        setNotice(t('ent.saved', { name }));
      } else {
        await createEntity(token, createEntityBody(editor.form));
        setNotice(t('ent.added', { name }));
      }
      setEditor(null);
      await load();
    } catch (e) {
      setError(errorText(e, t, t('ent.err.save')));
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(entity: EntitySummary, status: 'ACTIVE' | 'INACTIVE') {
    setBusy(true);
    reset();
    try {
      await updateEntity(token, entity.id, { status });
      setNotice(t(status === 'ACTIVE' ? 'ent.reactivated' : 'ent.deactivated', { name: entity.name }));
      if (editor?.editing?.id === entity.id) setEditor(null);
      await load();
    } catch (e) {
      setError(errorText(e, t, t('ent.err.save')));
    } finally {
      setBusy(false);
    }
  }

  const set = <K extends keyof EntityForm>(key: K, value: EntityForm[K]) =>
    setEditor((current) => (current ? { ...current, form: { ...current.form, [key]: value } } : current));
  const currencyName = (c: Currency) => (locale === 'ar' && c.nameAr ? c.nameAr : c.nameEn);
  // The company's own currency stays offered even if the catalogue no longer lists it.
  const offered = editor && currencies && editor.form.baseCurrency && !currencies.some((c) => c.code === editor.form.baseCurrency)
    ? [{ code: editor.form.baseCurrency, nameEn: editor.form.baseCurrency, nameAr: null } as Currency, ...currencies]
    : currencies;

  return (
    <div className="shell">
      <Sidebar active="entities" />
      <main className="main">
        <PageHeader screen="entities" title="Legal entities" actionsClassName="no-print" actions={<>
          <button type="button" className="button secondary" disabled={!shown || shown.length === 0} onClick={() => globalThis.print()}>
            <Printer size={16} aria-hidden="true" /> {t('report.print')}
          </button>
          {canAdd && token && (
            <button type="button" className="button" onClick={() => { reset(); setEditor({ editing: null, form: emptyEntityForm() }); }}>
              <Plus size={16} aria-hidden="true" /> {t('ent.new')}
            </button>
          )}
        </>} />

        <SessionNotice />
        <FormProblem problem={error} form="ent" className="error" />
        {notice && <p className="success" role="status">{notice}</p>}

        {editor && (
          <section className="panel no-print" aria-labelledby="ent-form-title">
            <div className="panel-head">
              <h2 id="ent-form-title">{editor.editing ? t('ent.edit', { name: editor.editing.name }) : t('ent.new')}</h2>
              <button type="button" className="icon-button" aria-label={t('ent.close')} onClick={() => setEditor(null)}><X size={18} aria-hidden="true" /></button>
            </div>
            <form className="form" onSubmit={save}>
              <div className="field">
                <label htmlFor="ent-name">{t('ent.name')}</label>
                <input id="ent-name" required maxLength={255} value={editor.form.name} onChange={(e) => set('name', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="ent-legal">{t('ent.legalName')}</label>
                <input id="ent-legal" required maxLength={255} value={editor.form.legalName} onChange={(e) => set('legalName', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="ent-reg">{t('ent.registration')}</label>
                <input id="ent-reg" dir="ltr" maxLength={100} value={editor.form.registrationNumber} onChange={(e) => set('registrationNumber', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="ent-tax">{t('ent.taxId')}</label>
                <input id="ent-tax" dir="ltr" maxLength={100} value={editor.form.taxId} onChange={(e) => set('taxId', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="ent-currency">{t('ent.baseCurrency')}</label>
                <select id="ent-currency" required value={editor.form.baseCurrency} disabled={!offered} onChange={(e) => set('baseCurrency', e.target.value)}>
                  {!offered && <option value="">{t('ent.loadingCurrencies')}</option>}
                  {offered && !editor.form.baseCurrency && <option value="">{t('ent.chooseCurrency')}</option>}
                  {offered?.map((c) => <option key={c.code} value={c.code}>{c.code} {currencyName(c)}</option>)}
                </select>
                {editor.editing && <span className="muted">{t('ent.currencyLocked')}</span>}
              </div>
              <div className="field">
                <label htmlFor="ent-month">{t('ent.yearStart')}</label>
                <select id="ent-month" value={editor.form.fiscalYearStart} onChange={(e) => set('fiscalYearStart', e.target.value)}>
                  {MONTHS.map((m) => <option key={m} value={String(m)}>{monthName(m, locale)}</option>)}
                </select>
                {editor.editing && <span className="muted">{t('ent.monthLocked')}</span>}
              </div>
              {!editor.editing && <p className="muted full-line">{t('ent.nextSteps')}</p>}
              <div className="actions">
                <button type="button" className="button secondary" onClick={() => setEditor(null)}>{t('ent.cancel')}</button>
                <button type="submit" className="button" disabled={busy}>{busy ? t('ent.saving') : editor.editing ? t('ent.save') : t('ent.add')}</button>
              </div>
            </form>
          </section>
        )}

        {confirming && (
          <section className="panel no-print" aria-labelledby="ent-confirm-title">
            <h2 id="ent-confirm-title">{t('ent.confirmTitle', { name: confirming.name })}</h2>
            <p>{t('ent.confirmText')}</p>
            {confirming.id === entityId && <p className="warning-text">{t('ent.confirmCurrent')}</p>}
            <div className="actions">
              <button type="button" className="button secondary" onClick={() => setConfirming(null)}>{t('ent.back')}</button>
              <button type="button" className="button danger" disabled={busy} onClick={() => void setStatus(confirming, 'INACTIVE')}>
                <PowerOff size={15} aria-hidden="true" /> {t('ent.deactivate')}
              </button>
            </div>
          </section>
        )}

        <section className="panel">
          <h2>{t('ent.all')}</h2>
          <p className="muted no-print">{t('ent.inactiveNote')}</p>
          {shown && shown.length > 0 && <p className="print-only muted">{t('lst.printAsOf', { date: localToday(new Date()) })}</p>}
          {token && !shown && !error && <p className="empty">{t('ent.loading')}</p>}
          {shown && shown.length === 0 && <p className="empty">{t('ent.none')}</p>}
          {shown && shown.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('ent.name')}</th><th>{t('ent.legalName')}</th><th>{t('ent.baseCurrency')}</th><th>{t('ent.status')}</th>
                    {canEdit && <th className="no-print"><span className="visually-hidden">{t('ent.actions')}</span></th>}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((e) => {
                    const active = e.status === 'ACTIVE';
                    return (
                      <tr key={e.id} className={active ? undefined : 'muted-row'}>
                        <td>
                          <strong>{e.name}</strong>
                          {e.id === entityId && <> <span className="state tone-info">{t('ent.current')}</span></>}
                        </td>
                        <td>{e.legalName}</td>
                        <td><span className="account-code">{e.baseCurrency}</span></td>
                        <td><span className={`state ${active ? 'tone-success' : 'tone-neutral'}`}>{t(active ? 'ent.active' : 'ent.inactive')}</span></td>
                        {canEdit && (
                          <td className="row-actions no-print">
                            {active && (
                              <button type="button" className="icon-button" aria-label={t('ent.edit', { name: e.name })} title={t('ent.edit', { name: e.name })}
                                onClick={() => void startEdit(e)}><Pencil size={16} aria-hidden="true" /></button>
                            )}
                            {active ? (
                              <button type="button" className="icon-button" disabled={busy} aria-label={t('ent.deactivateLabel', { name: e.name })} title={t('ent.deactivateLabel', { name: e.name })}
                                onClick={() => { reset(); setEditor(null); setConfirming(e); }}><PowerOff size={16} aria-hidden="true" /></button>
                            ) : (
                              <button type="button" className="button secondary" disabled={busy} onClick={() => void setStatus(e, 'ACTIVE')}>
                                <Power size={15} aria-hidden="true" /> {t('ent.reactivate')}
                              </button>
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
