'use client';

import { ClipboardCheck, Plus, Printer } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { formatAmount } from '../lib/amounts';
import { assetCountPrintHref } from '../lib/asset-count-print';
import { errorText } from '../lib/api-error';
import {
  RESULTS, changedLines, createVerification, fillVerification, followUp, getVerification, listVerifications, nextNumber, verificationStep,
  type CountResult, type Verification, type VerificationSummary,
} from '../lib/asset-verification';
import { today } from '../lib/reconciliation';
import { listStructure, type StructureItem } from '../lib/structure';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { ConfirmButton } from './ConfirmButton';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { useSeries } from './useSeries';
import { isRefusal } from '../lib/use-loads';
import { RecordDialog } from './RecordDialog';

type Notify = (text: string, ok: boolean) => void;
type Typed = Record<string, { result: CountResult | ''; note: string }>;
const TONE = { DRAFT: 'tone-neutral', COMPLETED: 'tone-success', CANCELLED: 'tone-neutral' } as const;
const RESULT_TONE = { FOUND: 'tone-success', MISSING: 'tone-danger', DAMAGED: 'tone-warning' } as const;

/**
 * Asset counts: a sheet for a day (a branch, or every asset), each asset marked found, missing or
 * damaged, completed by someone who neither made nor filled it in. Nothing is posted; missing or
 * damaged assets are followed up from a completed sheet: a write-off (disposal for nothing) for one
 * missing, an impairment for one damaged. The register's own forms do the posting.
 */
export function AssetCountsPanel({ token, entityId, canManage, canComplete, notify, onWriteOff, onImpair, refresh = 0 }: {
  token: string | null; entityId: string; canManage: boolean; canComplete: boolean; notify: Notify;
  /** Opens the disposal form for the asset, dated the count's day; absent without the right to dispose. */
  onWriteOff?: ((assetId: string, date: string) => void) | undefined;
  /** Opens the impairment form for the asset; absent without the right to impair. */
  onImpair?: ((assetId: string) => void) | undefined;
  /** Bumped by the page after a disposal or impairment, so the open sheet shows the asset's new state. */
  refresh?: number;
}) {
  const { t, locale } = useLocale();
  const [list, setList] = useState<VerificationSummary[] | null>(null);
  const [error, setError] = useState('');
  const [making, setMaking] = useState<{ number: string; date: string; branchId: string; note: string; key: string } | null>(null);
  // The asset count series: a sheet left without a number takes its next one (else one made from the day).
  const series = useSeries(token, entityId, 'ASSET_COUNT', canManage, making?.key, making?.date);
  const suggested = making ? (series?.next ?? nextNumber(making.date, (list ?? []).map((v) => v.number))) : '';
  const [branches, setBranches] = useState<StructureItem[]>([]);
  const [open, setOpen] = useState<Verification | null>(null);
  const [typed, setTyped] = useState<Typed>({});
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setList(await listVerifications(token, entityId)); setError(''); } catch (e) { setError(errorText(e, t, t('acount.loadFailed'))); }
  }, [token, entityId, t]);
  useEffect(() => { void load(); }, [load]);

  const show = (sheet: Verification) => {
    setOpen(sheet);
    setTyped(Object.fromEntries(sheet.lines.map((l) => [l.assetId, { result: l.result ?? '', note: l.note ?? '' }])));
    setProblem('');
  };

  // A count named in the address (?count=, from the approvals inbox) opens on load.
  useEffect(() => {
    const id = new URL(globalThis.location.href).searchParams.get('count');
    if (id && /^[0-9a-f-]{36}$/i.test(id)) void getVerification(token, entityId, id).then(show, (e: unknown) => setError(errorText(e, t, t('acount.loadFailed'))));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on load
  }, []);

  // After a write-off or impairment from the open sheet, show where its assets stand now.
  useEffect(() => {
    if (!refresh || !open) return;
    void getVerification(token, entityId, open.id).then(setOpen, () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the page says something changed
  }, [refresh]);

  async function startNew() {
    setMaking({ number: '', date: today(), branchId: '', note: '', key: globalThis.crypto.randomUUID() });
    setOpen(null);
    setProblem('');
    if (branches.length === 0) {
      try {
        setBranches(await listStructure(token, entityId, 'branches'));
      } catch (e) {
        if (!isRefusal(e)) setProblem(t('fault.partial'));
      }
    }
  }

  async function make(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!making) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(making.date)) { setProblem(problemIn('date', t('acount.problem.date'))); return; }
    setBusy(true);
    setProblem('');
    try {
      const sheet = await createVerification(token, entityId, {
        verificationNumber: making.number.trim() || (series ? '' : suggested), verificationDate: making.date,
        branchId: making.branchId || null, ...(making.note.trim() ? { note: making.note.trim() } : {}), idempotencyKey: making.key,
      });
      setMaking(null);
      show(sheet);
      notify(t('acount.made', { number: sheet.number }), true);
      await load();
    } catch (e) {
      setProblem(errorText(e, t, t('acount.failed')));
    } finally {
      setBusy(false);
    }
  }

  async function act(work: () => Promise<Verification>, done: string) {
    setBusy(true);
    setProblem('');
    try {
      const sheet = await work();
      show(sheet);
      notify(done, true);
      await load();
    } catch (e) {
      setProblem(errorText(e, t, t('acount.failed')));
    } finally {
      setBusy(false);
    }
  }

  const branchName = (b: { name: string; nameAr: string | null } | null) => (b ? (locale === 'ar' && b.nameAr) || b.name : t('acount.allBranches'));
  const draft = open?.status === 'DRAFT';
  const unsaved = open ? changedLines(open, typed).length > 0 : false;

  return (
    <section className="panel" aria-label={t('acount.title')}>
      <div className="panel-head">
        <h2><ClipboardCheck size={18} aria-hidden /> {t('acount.title')}</h2>
        {canManage && <button className="button secondary" type="button" onClick={() => void startNew()}><Plus size={16} aria-hidden /> {t('acount.new')}</button>}
      </div>
      <p className="muted">{t('acount.intro')}</p>
      <ScreenMessage text={error} />

      {making && (
        <FormDialog title={t('acount.new')} onClose={() => setMaking(null)}>
          <form className="form" onSubmit={(e) => void make(e)} noValidate aria-label={t('acount.new')}>
            <div className="field"><label htmlFor="acount-number">{t('acount.numberField')}</label>
              <input id="acount-number" maxLength={50} value={making.number} placeholder={suggested} aria-describedby="acount-number-hint"
                onChange={(e) => setMaking({ ...making, number: e.target.value })} />
              <span className="muted" id="acount-number-hint">{t('dseries.leaveEmpty', { next: suggested })}</span></div>
            <div className="field"><label htmlFor="acount-date">{t('acount.date')}</label>
              <input id="acount-date" type="date" value={making.date} onChange={(e) => setMaking({ ...making, date: e.target.value })} /></div>
            <div className="field"><label htmlFor="acount-branch">{t('acount.branch')}</label>
              <select id="acount-branch" value={making.branchId} onChange={(e) => setMaking({ ...making, branchId: e.target.value })}>
                <option value="">{t('acount.allBranches')}</option>
                {branches.filter((b) => b.isActive).map((b) => <option key={b.id} value={b.id}>{(locale === 'ar' && b.nameAr) || b.name}</option>)}
              </select></div>
            <div className="field full-line"><label htmlFor="acount-note">{t('acount.note')}</label>
              <input id="acount-note" maxLength={1000} value={making.note} onChange={(e) => setMaking({ ...making, note: e.target.value })} /></div>
            <FormProblem problem={problem} form="acount" />
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('acount.make')}</button>
              <button className="button secondary" type="button" onClick={() => setMaking(null)}>{t('p4.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}

      {open && (() => {
        const followsUp = open.lines.some((l) => followUp(open, l) !== null);
        return (
        <RecordDialog recordId={open.id} unsaved={Boolean(draft && canManage && unsaved)} onClose={() => setOpen(null)}>
          <div className="run-view" role="region" aria-label={open.number}>
            <div className="panel-head">
              <h3>{open.number} · {open.date} · {branchName(open.branch)} <span className={`state ${TONE[open.status]}`}>{t(`acount.status.${open.status}`)}</span></h3>
              <div className="actions">
                <Link className="button secondary" href={assetCountPrintHref(open.id)}><Printer size={16} aria-hidden="true" /> {t('acount.print')}</Link>
              </div>
            </div>
            <p className="muted">{t('acount.tally', { found: open.totals.found, missing: open.totals.missing, damaged: open.totals.damaged, open: open.totals.open })}
              {' · '}{t('acount.madeBy', { name: open.createdBy })}{open.countedBy ? ` · ${t('acount.countedBy', { name: open.countedBy })}` : ''}
              {open.completedBy ? ` · ${t('acount.completedBy', { name: open.completedBy })}` : ''}</p>
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('p4.col.number')}</th><th>{t('p4.name')}</th><th>{t('acount.expectedAt')}</th><th>{t('aplace.custodian')}</th>
                  <th className="number">{t('p4.bookValue')}</th><th>{t('acount.result')}</th><th>{t('acount.note')}</th>
                  {followsUp && <th>{t('acount.followUpCol')}</th>}</tr></thead>
                <tbody>
                  {open.lines.map((l) => {
                    const now = typed[l.assetId] ?? { result: '', note: '' };
                    return (
                      <tr key={l.assetId}>
                        <td><span className="account-code">{l.assetNumber}</span></td>
                        <td>{l.name}</td>
                        <td>{l.branch ? branchName(l.branch) : '—'}</td>
                        <td>{l.custodian ? `${l.custodian.number} ${l.custodian.name}` : '—'}</td>
                        <td className="number">{formatAmount(l.bookValue)}</td>
                        <td>{draft && canManage ? (
                          <select aria-label={t('acount.resultFor', { number: l.assetNumber })} value={now.result}
                            onChange={(e) => setTyped({ ...typed, [l.assetId]: { ...now, result: e.target.value as CountResult | '' } })}>
                            <option value="">{t('acount.notYet')}</option>
                            {RESULTS.map((r) => <option key={r} value={r}>{t(`acount.result.${r}`)}</option>)}
                          </select>
                        ) : l.result ? <span className={`state ${RESULT_TONE[l.result]}`}>{t(`acount.result.${l.result}`)}</span> : '—'}</td>
                        <td>{draft && canManage ? (
                          <input aria-label={t('acount.noteFor', { number: l.assetNumber })} maxLength={500} value={now.note}
                            onChange={(e) => setTyped({ ...typed, [l.assetId]: { ...now, note: e.target.value } })} />
                        ) : l.note ?? ''}</td>
                        {followsUp && <td className="nowrap">{(() => {
                          const next = followUp(open, l);
                          if (next === 'disposed') return <span className="muted">{t('acount.writtenOff')}</span>;
                          if (next === 'writeOff' && onWriteOff) return <button className="button secondary" type="button" onClick={() => onWriteOff(l.assetId, open.date)}>{t('acount.writeOff')}</button>;
                          if (next === 'impair' && onImpair) return <button className="button secondary" type="button" onClick={() => onImpair(l.assetId)}>{t('acount.impair')}</button>;
                          return null;
                        })()}</td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {open.status === 'COMPLETED' && open.totals.missing + open.totals.damaged > 0 && <p className="muted">{t('acount.followUp')}</p>}
            <FormProblem problem={problem} form="acount" className="error" />
            {draft && (
              <div className="actions">
                {canManage && <button className="button" type="button" disabled={busy || !unsaved}
                  onClick={() => void act(() => fillVerification(token, entityId, open.id, changedLines(open, typed)), t('acount.saved'))}>{t('acount.save')}</button>}
                {canComplete && <button className="button secondary" type="button" disabled={busy || unsaved}
                  onClick={() => void act(() => verificationStep(token, entityId, open.id, 'complete'), t('acount.completed', { number: open.number }))}>{t('acount.complete')}</button>}
                {canManage && <ConfirmButton key={open.id} disabled={busy} question={t('acount.cancelAsk', { number: open.number })} yes={t('acount.cancel')}
                  onConfirm={() => void act(() => verificationStep(token, entityId, open.id, 'cancel'), t('acount.cancelled', { number: open.number }))}>{t('acount.cancel')}</ConfirmButton>}
              </div>
            )}
          </div>
        </RecordDialog>
        );
      })()}

      {list && list.length === 0 && <p className="muted">{t('acount.none')}</p>}
      {list && list.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>{t('acount.number')}</th><th>{t('acount.date')}</th><th>{t('acount.branch')}</th><th className="number">{t('acount.assets')}</th>
              <th className="number">{t('acount.checked')}</th><th className="number">{t('acount.problems')}</th><th>{t('p4.col.status')}</th></tr></thead>
            <tbody>
              {list.map((v) => (
                <tr key={v.id} className={open?.id === v.id ? 'selected' : undefined}>
                  <td><button className="link-button" type="button" onClick={() => void getVerification(token, entityId, v.id).then(show, (e: unknown) => setError(errorText(e, t, t('acount.loadFailed'))))}>
                    <span className="account-code">{v.number}</span></button></td>
                  <td className="nowrap">{v.date}</td>
                  <td>{branchName(v.branch)}</td>
                  <td className="number">{v.assets}</td>
                  <td className="number">{v.checked}</td>
                  <td className="number">{v.problems}</td>
                  <td><span className={`state ${TONE[v.status]}`}>{t(`acount.status.${v.status}`)}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
