'use client';

import { FormEvent, useEffect, useState } from 'react';
import { ClipboardList, Printer } from 'lucide-react';
import Link from 'next/link';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import { stockCountPrintHref } from '../lib/stock-count-print';
import { quantityText, type Item, type Warehouse } from '../lib/inventory';
import { localToday } from '../lib/periods';
import {
  cancelStockCount, changedLines, createStockCount, entriesOf, getStockCount, listStockCounts, newCountRequest, postStockCount, saveCounts,
  type CountEntry, type CountLineError, type NewCountForm, type StockCount, type StockCountStatus, type StockCountSummary,
} from '../lib/stock-counts';
import { can } from '../lib/access';
import { useSession } from './SessionProvider';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { useSeries } from './useSeries';
import { RecordDialog } from './RecordDialog';

const newKey = () => globalThis.crypto.randomUUID();
const COUNT_TONE: Record<StockCountStatus, string> = { DRAFT: 'tone-neutral', POSTED: 'tone-success', CANCELLED: 'tone-warning' };

/**
 * Stock counts: sheets made for a warehouse, filled in with what was found,
 * and posted by someone else as COUNT movements (all lines or none).
 */
export function StockCountsPanel({ token, entityId, items, warehouses, canManage, canPost, onPosted }: {
  token: string | null; entityId: string; items: Item[]; warehouses: Warehouse[]; canManage: boolean; canPost: boolean; onPosted: () => Promise<void> | void;
}) {
  const { locale, t } = useLocale();
  const { access } = useSession();
  const seesCosts = can(access, 'seeCosts');
  const [counts, setCounts] = useState<StockCountSummary[] | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState<NewCountForm | null>(null);
  const [key, setKey] = useState(newKey);
  // The stock count series: a sheet left without a number takes its next one.
  const series = useSeries(token, entityId, 'STOCK_COUNT', canManage, key, form?.countDate);
  const [open, setOpen] = useState<StockCount | null>(null);
  const [entries, setEntries] = useState<Record<string, CountEntry>>({});
  const [adding, setAdding] = useState('');
  const [problem, setProblem] = useState<Problem | string>('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    listStockCounts(token, entityId).then(
      (loaded) => { if (current) { setCounts(loaded); setError(''); } },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadStockCounts'))); },
    );
    return () => { current = false; };
  }, [token, entityId, reload, t]);

  const show = (count: StockCount) => {
    setOpen(count);
    setEntries(entriesOf(count));
    setProblem('');
  };

  // A count named in the address (?count=, from the approvals inbox) opens on load.
  useEffect(() => {
    const id = new URL(globalThis.location.href).searchParams.get('count');
    if (id && /^[0-9a-f-]{36}$/i.test(id)) void openCount(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on load
  }, []);

  async function openCount(id: string) {
    setNotice('');
    try {
      show(await getStockCount(token, entityId, id));
    } catch (e) {
      setError(errorText(e, t, t('fail.loadStockCount')));
    }
  }

  async function make(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    const request = newCountRequest(form, key, series !== null);
    if ('problem' in request) { setProblem(problemIn(request.problem, t(`stc.problem.${request.problem}`))); return; }
    setBusy(true);
    try {
      const made = await createStockCount(token, entityId, request.body);
      setForm(null);
      show(made);
      setReload((n) => n + 1);
    } catch (err) {
      setProblem(errorText(err, t, t('fail.makeStockCount')));
    } finally {
      setBusy(false);
    }
  }

  /** Saves what changed; true when the sheet holds every entry afterwards. */
  async function save(): Promise<boolean> {
    if (!open) return false;
    const changed = changedLines(open, entries);
    if ('badItem' in changed) { setProblem(problemIn(`line-${changed.itemId}-${changed.wrong}`, t('stc.problem.entry', { item: changed.badItem }))); return false; }
    if (changed.lines.length === 0) return true;
    try {
      show(await saveCounts(token, entityId, open.id, changed.lines));
      setReload((n) => n + 1);
      return true;
    } catch (err) {
      setProblem(errorText(err, t, t('fail.saveCounts')));
      return false;
    }
  }

  async function act(action: 'save' | 'post' | 'cancel') {
    if (!open) return;
    if (action === 'cancel' && !globalThis.confirm(t('stc.cancelConfirm', { number: open.countNumber }))) return;
    setBusy(true);
    setProblem('');
    setNotice('');
    try {
      if (action === 'save') {
        if (await save()) setNotice(t('stc.saved'));
      } else if (action === 'cancel') {
        show(await cancelStockCount(token, entityId, open.id));
        setReload((n) => n + 1);
      } else {
        // What was typed but not saved goes on the sheet first.
        if (canManage && !(await save())) return;
        const posted = await postStockCount(token, entityId, open.id);
        show(posted);
        setNotice(t('stc.posted', { number: posted.countNumber }));
        setReload((n) => n + 1);
        await onPosted();
      }
    } catch (err) {
      const line = (err as CountLineError).countLine;
      const reason = errorText(err, t, action === 'post' ? t('fail.postStockCount') : t('fail.cancelStockCount'));
      setProblem(line ? t('stc.lineFailed', { line: String(line.line), item: line.item, reason }) : reason);
    } finally {
      setBusy(false);
    }
  }

  function addItem() {
    if (!adding) return;
    setEntries((e) => ({ ...e, [adding]: e[adding] ?? { counted: '', unitCost: '' } }));
    setAdding('');
  }

  const warehouseName = (w: { code: string; name: string; nameAr?: string | null; name_ar?: string | null }) =>
    `${w.code} ${locale === 'ar' && (w.nameAr ?? w.name_ar) ? (w.nameAr ?? w.name_ar) : w.name}`;
  const qty = (value: string | null) => (value === null ? '—' : <bdi dir="ltr">{quantityText(value)}</bdi>);
  const draft = open?.status === 'DRAFT';
  const editable = draft && canManage;
  const unsaved = open !== null && JSON.stringify(entries) !== JSON.stringify(entriesOf(open));
  const extra = open ? Object.keys(entries).filter((id) => !open.lines.some((l) => l.itemId === id)) : [];
  const addable = open ? items.filter((i) => i.item_type === 'STOCK' && i.is_active && !(i.id in entries)) : [];

  return (
    <section className="panel stock-counts">
      <div className="panel-head">
        <h2>{t('stc.title')}</h2>
        {canManage && (
          <button className="button secondary" type="button" onClick={() => {
            setForm({ countNumber: '', warehouseId: '', countDate: localToday(new Date()), note: '', includeZero: false });
            setKey(newKey());
            setProblem('');
          }}>
            <ClipboardList size={16} aria-hidden="true" /> {t('stc.new')}
          </button>
        )}
      </div>
      <p className="muted">{t('stc.intro')}</p>
      <ScreenMessage text={error} />

      {form && (
        <FormDialog title={t('stc.new')} onClose={() => { setForm(null); setProblem(''); }}>
          <form className="form" onSubmit={(e) => void make(e)} noValidate>
            <div className="field">
              <label htmlFor="stc-number">{t('stc.number')}</label>
              <input id="stc-number" value={form.countNumber} maxLength={50} onChange={(e) => setForm({ ...form, countNumber: e.target.value })}
                placeholder={series?.next} aria-describedby={series ? 'stc-number-hint' : undefined} />
              {series && <span className="muted" id="stc-number-hint">{t('dseries.leaveEmpty', { next: series.next })}</span>}
            </div>
            <div className="field">
              <label htmlFor="stc-warehouse">{t('stk.mv.warehouse')}</label>
              <select id="stc-warehouse" value={form.warehouseId} onChange={(e) => setForm({ ...form, warehouseId: e.target.value })}>
                <option value="">{t('stc.choose')}</option>
                {warehouses.filter((w) => w.is_active).map((w) => <option key={w.id} value={w.id}>{warehouseName(w)}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="stc-date">{t('stc.date')}</label>
              <input id="stc-date" type="date" value={form.countDate} onChange={(e) => setForm({ ...form, countDate: e.target.value })} />
            </div>
            <div className="field full-line">
              <label htmlFor="stc-note">{t('stc.note')}</label>
              <input id="stc-note" value={form.note} maxLength={1000} onChange={(e) => setForm({ ...form, note: e.target.value })} />
            </div>
            <label className="check-label full-line">
              <input type="checkbox" checked={form.includeZero} onChange={(e) => setForm({ ...form, includeZero: e.target.checked })} /> {t('stc.includeZero')}
            </label>
            <FormProblem problem={problem} form="stc" />
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('stc.make')}</button>
              <button className="button secondary" type="button" onClick={() => { setForm(null); setProblem(''); }}>{t('stc.close')}</button>
            </div>
          </form>
        </FormDialog>
      )}

      {open && (
        <RecordDialog recordId={open.id} unsaved={Boolean(editable && unsaved)} onClose={() => { setOpen(null); setProblem(''); setNotice(''); }}>
          <div className="count-sheet">
            <div className="count-sheet-head">
              <h3>{t('stc.sheet', { number: open.countNumber, warehouse: warehouseName(open.warehouse), date: open.countDate })}</h3>
              <span className={`state ${COUNT_TONE[open.status]}`}>{t(`stc.status.${open.status}`)}</span>
            </div>
            <p className="muted">
              {t('stc.madeBy', { name: open.createdBy })}
              {open.countedBy && <> · {t('stc.countedBy', { name: open.countedBy })}</>}
              {open.postedBy && <> · {t('stc.postedBy', { name: open.postedBy })}</>}
              {open.note && <> · {open.note}</>}
            </p>
            <ScreenMessage ok text={notice} />
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>#</th><th>{t('stk.mv.item')}</th>
                    <th className="number">{t('stc.expected')}</th>
                    {draft && <th className="number">{t('stc.onHand')}</th>}
                    <th className="number">{t('stc.counted')}</th>
                    {editable && seesCosts && <th className="number">{t('stc.unitCost')}</th>}
                    <th className="number">{t('stc.difference')}</th>{seesCosts && <th className="number">{t('stc.value')}</th>}
                    {open.status === 'POSTED' && <th>{t('stc.movement')}</th>}
                  </tr>
                </thead>
                <tbody>
                  {open.lines.map((l) => (
                    <tr key={l.itemId}>
                      <td>{l.lineNumber}</td>
                      <td><span className="account-code">{l.itemCode}</span> {locale === 'ar' && l.itemNameAr ? l.itemNameAr : l.itemName}{l.uom && <span className="muted"> ({l.uom})</span>}</td>
                      <td className="number">{qty(l.expected)}</td>
                      {draft && <td className="number">{qty(l.onHand)}</td>}
                      <td className="number">
                        {editable ? (
                          <input id={`stc-line-${l.itemId}-count`} className="count-input" inputMode="decimal" aria-label={t('stc.countOf', { item: l.itemCode })} value={entries[l.itemId]?.counted ?? ''}
                            onChange={(e) => setEntries((x) => ({ ...x, [l.itemId]: { ...x[l.itemId]!, counted: e.target.value } }))} />
                        ) : qty(l.counted)}
                      </td>
                      {editable && seesCosts && (
                        <td className="number">
                          <input id={`stc-line-${l.itemId}-cost`} className="count-input" inputMode="decimal" aria-label={t('stc.costOf', { item: l.itemCode })} placeholder={t('stc.costHint')}
                            value={entries[l.itemId]?.unitCost ?? ''} onChange={(e) => setEntries((x) => ({ ...x, [l.itemId]: { ...x[l.itemId]!, unitCost: e.target.value } }))} />
                        </td>
                      )}
                      <td className={`number${l.difference && Number(l.difference) !== 0 ? ' strong' : ''}`}>{qty(l.difference)}</td>
                      {seesCosts && <td className="number">{l.differenceValue === null ? '—' : <bdi dir="ltr">{formatAmount(l.differenceValue)}</bdi>}</td>}
                      {open.status === 'POSTED' && <td>{l.movementNumber}</td>}
                    </tr>
                  ))}
                  {editable && extra.map((id) => {
                    const it = items.find((i) => i.id === id);
                    return (
                      <tr key={id}>
                        <td>+</td>
                        <td><span className="account-code">{it?.code}</span> {it?.name}</td>
                        <td className="number">—</td><td className="number">—</td>
                        <td className="number"><input id={`stc-line-${id}-count`} className="count-input" inputMode="decimal" aria-label={t('stc.countOf', { item: it?.code ?? '' })} value={entries[id]!.counted}
                          onChange={(e) => setEntries((x) => ({ ...x, [id]: { ...x[id]!, counted: e.target.value } }))} /></td>
                        {seesCosts && <td className="number"><input id={`stc-line-${id}-cost`} className="count-input" inputMode="decimal" aria-label={t('stc.costOf', { item: it?.code ?? '' })} placeholder={t('stc.costHint')}
                          value={entries[id]!.unitCost} onChange={(e) => setEntries((x) => ({ ...x, [id]: { ...x[id]!, unitCost: e.target.value } }))} /></td>}
                        <td className="number">—</td>{seesCosts && <td className="number">—</td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {editable && addable.length > 0 && (
              <div className="inline-form">
                <label htmlFor="stc-add">{t('stc.addFound')}</label>
                <select id="stc-add" value={adding} onChange={(e) => setAdding(e.target.value)}>
                  <option value="">{t('stc.choose')}</option>
                  {addable.map((i) => <option key={i.id} value={i.id}>{i.code} {i.name}</option>)}
                </select>
                <button className="button secondary" type="button" disabled={!adding} onClick={addItem}>{t('stc.add')}</button>
              </div>
            )}
            {!form && <FormProblem problem={problem} form="stc" className="error" />}
            <div className="actions">
              {editable && <button className="button secondary" type="button" disabled={busy} onClick={() => void act('save')}>{t('stc.save')}</button>}
              {draft && canPost && <button className="button" type="button" disabled={busy} onClick={() => void act('post')}>{t('stc.post')}</button>}
              {editable && <button className="button secondary" type="button" disabled={busy} onClick={() => void act('cancel')}>{t('stc.cancel')}</button>}
              <Link className="button secondary" href={stockCountPrintHref(open.id)}><Printer size={16} aria-hidden="true" /> {t('stc.print')}</Link>
            </div>
          </div>
        </RecordDialog>
      )}

      {counts && (counts.length === 0 ? <p className="empty">{t('stc.empty')}</p> : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('stc.date')}</th><th>{t('stc.number')}</th><th>{t('stk.mv.warehouse')}</th><th>{t('stc.statusLabel')}</th>
                <th className="number">{t('stc.progress')}</th><th>{t('stc.people')}</th>
              </tr>
            </thead>
            <tbody>
              {counts.map((c) => (
                <tr key={c.id}>
                  <td className="nowrap">{c.countDate}</td>
                  <td><button className="link-button" type="button" onClick={() => void openCount(c.id)}>{c.countNumber}</button></td>
                  <td>{warehouseName(c.warehouse)}</td>
                  <td><span className={`state ${COUNT_TONE[c.status]}`}>{t(`stc.status.${c.status}`)}</span></td>
                  <td className="number"><bdi dir="ltr">{c.countedLines}/{c.lines}</bdi></td>
                  <td>{c.createdBy}{c.postedBy && <div className="muted">{t('stc.postedBy', { name: c.postedBy })}</div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </section>
  );
}
