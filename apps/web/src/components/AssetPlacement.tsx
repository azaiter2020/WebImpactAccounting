'use client';

import { MapPin } from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { errorText } from '../lib/api-error';
import {
  listPlacements, moveAsset, placementForm, placementParts, placementProblem, placementRequest,
  type AssetPlacement, type PlacementForm,
} from '../lib/assets';
import { listEmployees, type Employee } from '../lib/payroll';
import { today } from '../lib/reconciliation';
import { listStructure, type StructureItem } from '../lib/structure';
import { FormDialog } from './FormDialog';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { isRefusal } from '../lib/use-loads';

type Choices = { branches: StructureItem[]; departments: StructureItem[]; costCenters: StructureItem[]; employees: Employee[] };

/**
 * Where an asset sits and who holds it (branch, department, cost centre, custodian), with each move
 * dated; depreciation is charged to where it is on the run date. Moving needs assets.asset.transfer.
 */
export function AssetPlacementPanel({ token, entityId, assetId, disposed, canMove, canReadEmployees, onMoved }: {
  token: string | null; entityId: string; assetId: string; disposed: boolean; canMove: boolean; canReadEmployees: boolean; onMoved: () => void;
}) {
  const { t, locale } = useLocale();
  const [rows, setRows] = useState<AssetPlacement[] | null>(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState<PlacementForm | null>(null);
  const [choices, setChoices] = useState<Choices | null>(null);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    listPlacements(token, entityId, assetId).then(
      (list) => { if (current) { setRows(list); setError(''); } },
      (e: unknown) => { if (current) setError(errorText(e, t, t('aplace.loadFailed'))); },
    );
    return () => { current = false; };
  }, [token, entityId, assetId, t]);

  const now = rows?.[0] ?? null;
  const change = (next: PlacementForm) => { setForm(next); setProblem(''); };

  async function open() {
    setForm(placementForm(now, today()));
    setProblem('');
    if (choices) return;
    let missing = false;
    const orNone = <T,>(list: Promise<T[]>): Promise<T[]> => list.catch((e: unknown) => { if (!isRefusal(e)) missing = true; return []; });
    const [branches, departments, costCenters, employees] = await Promise.all([
      orNone(listStructure(token, entityId, 'branches')),
      orNone(listStructure(token, entityId, 'departments')),
      orNone(listStructure(token, entityId, 'cost_centers')),
      canReadEmployees ? orNone(listEmployees(token, entityId)) : Promise.resolve([]),
    ]);
    // Opened again, the form asks once more for what it did not get.
    if (missing) setProblem(t('fault.partial'));
    setChoices(missing ? null : { branches, departments, costCenters, employees });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    const stop = placementProblem(form, now);
    if (stop) { setProblem(problemIn(stop === 'unchanged' ? undefined : 'date', t(`aplace.problem.${stop}`, { date: now?.effectiveDate ?? '' }))); return; }
    setBusy(true);
    setProblem('');
    try {
      setRows(await moveAsset(token, entityId, assetId, placementRequest(form)));
      setForm(null);
      onMoved();
    } catch (e) {
      setProblem(errorText(e, t, t('aplace.failed')));
    } finally {
      setBusy(false);
    }
  }

  const label = (item: StructureItem) => [item.code, (locale === 'ar' && item.nameAr) || item.name].filter(Boolean).join(' ');
  // Active ones can be chosen; the one the asset is at now stays listed even if retired since.
  const options = (items: StructureItem[], chosen: string) => items.filter((i) => i.isActive || i.id === chosen);
  const field = (key: 'branchId' | 'departmentId' | 'costCenterId', items: StructureItem[], text: string) => form && (
    <div className="field">
      <label htmlFor={`apl-${key}`}>{text}</label>
      <select id={`apl-${key}`} value={form[key]} onChange={(e) => change({ ...form, [key]: e.target.value })}>
        <option value="">{t('aplace.none')}</option>
        {options(items, form[key]).map((i) => <option key={i.id} value={i.id}>{label(i)}</option>)}
      </select>
    </div>
  );
  const describe = (p: AssetPlacement | null) => {
    const parts = placementParts(p, locale);
    return parts.where.length ? parts.where.join(' · ') : t('aplace.nowhere');
  };

  if (error) return <p className="error" role="alert">{error}</p>;
  if (!rows) return null;
  return (
    <>
      <div className="topbar">
        <h3><MapPin size={16} aria-hidden /> {t('aplace.title')}</h3>
        {canMove && !disposed && (
          <button className="button secondary" type="button" onClick={() => void open()}>{now ? t('aplace.move') : t('aplace.place')}</button>
        )}
      </div>
      <dl className="facts">
        <dt>{t('aplace.where')}</dt><dd>{describe(now)}</dd>
        <dt>{t('aplace.custodian')}</dt><dd>{now?.custodian ? `${now.custodian.number ?? ''} ${now.custodian.name}`.trim() : t('aplace.noCustodian')}</dd>
      </dl>
      <p className="muted">{t('aplace.intro')}</p>
      {form && (
        <FormDialog title={t('aplace.formTitle')} onClose={() => setForm(null)}>
          <form className="form" onSubmit={(e) => void save(e)} noValidate aria-label={t('aplace.formTitle')}>
            <div className="field">
              <label htmlFor="apl-date">{t('aplace.date')}</label>
              <input id="apl-date" type="date" value={form.effectiveDate} onChange={(e) => change({ ...form, effectiveDate: e.target.value })} />
            </div>
            {field('branchId', choices?.branches ?? [], t('aplace.branch'))}
            {field('departmentId', choices?.departments ?? [], t('aplace.department'))}
            {field('costCenterId', choices?.costCenters ?? [], t('aplace.costCenter'))}
            <div className="field">
              <label htmlFor="apl-custodian">{t('aplace.custodian')}</label>
              <select id="apl-custodian" value={form.custodianId} onChange={(e) => change({ ...form, custodianId: e.target.value })}>
                <option value="">{t('aplace.noCustodian')}</option>
                {(choices?.employees ?? []).filter((e) => e.employment_status === 'ACTIVE' || e.id === form.custodianId).map((e) => (
                  <option key={e.id} value={e.id}>{e.employee_number} {(locale === 'ar' && e.name_ar) || `${e.first_name} ${e.last_name}`}</option>
                ))}
              </select>
            </div>
            <div className="field full-line">
              <label htmlFor="apl-note">{t('aplace.note')}</label>
              <input id="apl-note" maxLength={500} value={form.note} onChange={(e) => change({ ...form, note: e.target.value })} />
            </div>
            <FormProblem problem={problem} form="apl" />
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('aplace.save')}</button>
              <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('p4.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
      {rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>{t('aplace.from')}</th><th>{t('aplace.where')}</th><th>{t('aplace.custodian')}</th><th>{t('aplace.note')}</th><th>{t('aplace.by')}</th></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td className="nowrap">{p.effectiveDate}</td>
                  <td>{describe(p)}</td>
                  <td>{p.custodian?.name ?? '—'}</td>
                  <td>{p.note ?? ''}</td>
                  <td>{p.createdBy ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
