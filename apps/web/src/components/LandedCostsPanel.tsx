'use client';

import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { Ship } from 'lucide-react';
import { errorText } from '../lib/api-error';
import { formatAmount, isZeroAmount } from '../lib/amounts';
import { accountName, listAccounts, type Account } from '../lib/fx-revaluation';
import { quantityText } from '../lib/inventory';
import {
  clearingAccounts, landedCostForm, landedCostRequest, listLandedCosts, listLandedReceipts, postLandedCost,
  type LandedCost, type LandedCostForm, type LandedReceipt,
} from '../lib/landed-costs';
import { localToday } from '../lib/periods';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { useSeries } from './useSeries';

const newKey = () => globalThis.crypto.randomUUID();

/**
 * Landed costs: freight, duties and the like added to the cost of goods received.
 * The vouchers so far and, for those who may post them, a form choosing the goods
 * receipts, previewing how the amount spreads (to stock or to cost of sales) and posting it.
 */
export function LandedCostsPanel({ token, entityId, canPost, onPosted }:
  { token: string | null; entityId: string; canPost: boolean; onPosted: () => Promise<void> | void }) {
  const { locale, t } = useLocale();
  const [vouchers, setVouchers] = useState<LandedCost[] | null>(null);
  const [error, setError] = useState('');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [form, setForm] = useState<LandedCostForm | null>(null);
  const [fromDate, setFromDate] = useState('');
  const [receipts, setReceipts] = useState<LandedReceipt[] | null>(null);
  const [key, setKey] = useState(newKey);
  // The landed cost series: one posted without a number takes its next one.
  const series = useSeries(token, entityId, 'LANDED_COST', canPost, key, form?.landedCostDate);
  const [preview, setPreview] = useState<LandedCost | null>(null);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const [posted, setPosted] = useState<LandedCost | null>(null);

  useEffect(() => {
    let current = true;
    listLandedCosts(token, entityId).then(
      (loaded) => { if (current) { setVouchers(loaded); setError(''); } },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadLandedCosts'))); },
    );
    return () => { current = false; };
  }, [token, entityId, t, posted]);

  const toDate = form?.landedCostDate ?? '';
  const formOpen = form !== null;
  useEffect(() => {
    if (!formOpen) return;
    let current = true;
    listLandedReceipts(token, entityId, fromDate, /^\d{4}-\d{2}-\d{2}$/.test(toDate) ? toDate : '').then(
      (loaded) => { if (current) setReceipts(loaded); },
      (e: unknown) => { if (current) { setReceipts([]); setProblem(errorText(e, t, t('fail.loadLandedReceipts'))); } },
    );
    return () => { current = false; };
  }, [token, entityId, formOpen, fromDate, toDate, t]);

  async function open() {
    const today = localToday(new Date());
    setForm(landedCostForm(today));
    const start = new Date(`${today}T00:00:00Z`);
    start.setUTCMonth(start.getUTCMonth() - 3);
    setFromDate(start.toISOString().slice(0, 10));
    setPreview(null);
    setProblem('');
    setPosted(null);
    setKey(newKey());
    if (accounts.length === 0 && token) {
      try {
        setAccounts(await listAccounts(token, entityId));
      } catch (e) {
        setProblem(errorText(e, t, t('fail.loadTheAccounts')));
      }
    }
  }

  const change = (next: Partial<LandedCostForm>) => {
    setForm((f) => (f ? { ...f, ...next } : f));
    setPreview(null);
  };
  const toggle = (id: string, on: boolean) => {
    if (!form) return;
    change({ receiptIds: on ? [...form.receiptIds, id] : form.receiptIds.filter((r) => r !== id) });
  };

  async function submit(e: FormEvent, dryRun: boolean) {
    e.preventDefault();
    if (!form) return;
    const request = landedCostRequest(form, receipts ?? [], key, dryRun, series !== null);
    if ('problem' in request) { setProblem(problemIn(request.problem === 'receipts' ? undefined : request.problem === 'beforeReceipt' ? 'date' : request.problem, t(`lc.problem.${request.problem}`))); return; }
    setProblem('');
    setBusy(true);
    try {
      const result = await postLandedCost(token, entityId, request.body);
      if (dryRun) {
        setPreview(result);
      } else {
        setForm(null);
        setPreview(null);
        setReceipts(null);
        setPosted(result);
        await onPosted();
      }
    } catch (err) {
      setProblem(errorText(err, t, dryRun ? t('fail.previewLandedCost') : t('fail.postLandedCost')));
    } finally {
      setBusy(false);
    }
  }

  const money = (value: string) => <bdi dir="ltr">{formatAmount(value)}</bdi>;
  const itemName = (r: { itemCode: string; itemName: string | null; itemNameAr: string | null }) =>
    (locale === 'ar' && r.itemNameAr ? r.itemNameAr : r.itemName) ?? '';
  const clearingName = (v: LandedCost) => (locale === 'ar' && v.clearingAccount.nameAr ? v.clearingAccount.nameAr : v.clearingAccount.name);

  return (
    <section className="panel landed-costs">
      <div className="panel-head">
        <h2>{t('lc.title')}</h2>
        {canPost && (
          <button className="button" type="button" onClick={() => void open()}>
            <Ship size={16} aria-hidden="true" /> {t('lc.new')}
          </button>
        )}
      </div>
      <p className="muted">{t('lc.intro')}</p>
      <ScreenMessage text={error} />
      {posted && (
        <p className="success" role="status">
          {t('lc.posted', { number: posted.landedCostNumber, stock: formatAmount(posted.toStock), cogs: formatAmount(posted.toCostOfSales) })}
          {posted.journalId && <> <Link href={`/journals?id=${encodeURIComponent(posted.journalId)}`}>{posted.journalNumber}</Link></>}
        </p>
      )}

      {form && (
        <FormDialog title={t('lc.new')} onClose={() => { setForm(null); setPreview(null); setProblem(''); setReceipts(null); }}>
          <form className="form" onSubmit={(e) => void submit(e, true)} noValidate>
            <div className="field">
              <label htmlFor="lc-number">{t('lc.number')}</label>
              <input id="lc-number" value={form.landedCostNumber} maxLength={50} onChange={(e) => change({ landedCostNumber: e.target.value })}
                placeholder={series?.next} aria-describedby={series ? 'lc-number-hint' : undefined} />
              {series && <span className="muted" id="lc-number-hint">{t('dseries.leaveEmpty', { next: series.next })}</span>}
            </div>
            <div className="field">
              <label htmlFor="lc-date">{t('lc.date')}</label>
              <input id="lc-date" type="date" value={form.landedCostDate} onChange={(e) => change({ landedCostDate: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="lc-amount">{t('lc.amount')}</label>
              <input id="lc-amount" inputMode="decimal" value={form.amount} onChange={(e) => change({ amount: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="lc-method">{t('lc.method')}</label>
              <select id="lc-method" value={form.method} onChange={(e) => change({ method: e.target.value as LandedCostForm['method'] })}>
                <option value="VALUE">{t('lc.method.VALUE')}</option>
                <option value="QUANTITY">{t('lc.method.QUANTITY')}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="lc-account">{t('lc.clearing')}</label>
              <select id="lc-account" value={form.clearingAccountId} onChange={(e) => change({ clearingAccountId: e.target.value })}>
                <option value="">{t('lc.choose')}</option>
                {clearingAccounts(accounts, form.landedCostDate, form.clearingAccountId).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
              </select>
            </div>
            <div className="field full-line">
              <label htmlFor="lc-description">{t('lc.description')}</label>
              <input id="lc-description" value={form.description} maxLength={2000} placeholder={t('lc.descriptionHint')} onChange={(e) => change({ description: e.target.value })} />
            </div>

            <fieldset className="full-line">
              <legend>{t('lc.receipts')}</legend>
              <div className="inline-form">
                <label htmlFor="lc-from">{t('lc.receivedFrom')}</label>
                <input id="lc-from" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
                <span className="muted">{t('lc.receivedTo', { date: form.landedCostDate })}</span>
              </div>
              {receipts && (receipts.length === 0 ? <p className="empty">{t('lc.noReceipts')}</p> : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th><span className="visually-hidden">{t('lc.choose')}</span></th>
                        <th>{t('stk.mv.date')}</th><th>{t('stk.mv.number')}</th><th>{t('stk.mv.item')}</th><th>{t('stk.mv.warehouse')}</th>
                        <th className="number">{t('stk.mv.quantity')}</th><th className="number">{t('stk.mv.colValue')}</th><th className="number">{t('lc.landed')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {receipts.map((r) => (
                        <tr key={r.id}>
                          <td>
                            <input type="checkbox" checked={form.receiptIds.includes(r.id)} aria-label={t('lc.pick', { number: r.movementNumber })}
                              onChange={(e) => toggle(r.id, e.target.checked)} />
                          </td>
                          <td className="nowrap">{r.movementDate}</td>
                          <td>{r.movementNumber}</td>
                          <td><span className="account-code">{r.itemCode}</span> {itemName(r)}</td>
                          <td>{r.warehouseCode}</td>
                          <td className="number">{quantityText(r.quantity)}</td>
                          <td className="number">{money(r.value)}</td>
                          <td className="number">{isZeroAmount(r.landed) ? '—' : money(r.landed)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </fieldset>

            <FormProblem problem={problem} form="lc" />
            {preview && (
              <div className="full-line">
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>{t('stk.mv.number')}</th><th>{t('stk.mv.item')}</th><th>{t('stk.mv.warehouse')}</th>
                        <th className="number">{t('lc.share')}</th><th className="number">{t('lc.toStock')}</th><th className="number">{t('lc.toCogs')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.receipts.map((l) => {
                        const chosen = receipts?.find((r) => r.id === l.receiptId);
                        return (
                          <tr key={l.receiptId}>
                            <td>{l.movementNumber}</td>
                            <td><span className="account-code">{l.itemCode}</span> {chosen ? itemName(chosen) : ''}</td>
                            <td>{l.warehouseCode}</td>
                            <td className="number">{money(l.allocated)}</td>
                            <td className="number">{money(l.toStock)}</td>
                            <td className="number">{money(l.toCostOfSales)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr>
                        <th colSpan={3}>{t('rep.total')}</th>
                        <th className="number">{money(preview.amount)}</th><th className="number">{money(preview.toStock)}</th><th className="number">{money(preview.toCostOfSales)}</th>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                <p className="muted">{t('lc.previewNote', { account: preview.clearingAccount.code })}</p>
              </div>
            )}
            <div className="actions">
              <button className="button secondary" type="submit" disabled={busy}>{t('lc.preview')}</button>
              <button className="button" type="button" disabled={busy || !preview} onClick={(e) => void submit(e, false)}>{t('lc.post')}</button>
              <button className="button secondary" type="button" onClick={() => { setForm(null); setPreview(null); setProblem(''); setReceipts(null); }}>{t('lc.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}

      {vouchers && (vouchers.length === 0 ? <p className="empty">{t('lc.empty')}</p> : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('lc.date')}</th><th>{t('lc.number')}</th><th>{t('lc.description')}</th><th>{t('lc.clearing')}</th>
                <th className="number">{t('lc.amount')}</th><th className="number">{t('lc.toStock')}</th><th className="number">{t('lc.toCogs')}</th><th>{t('lc.journal')}</th>
              </tr>
            </thead>
            <tbody>
              {vouchers.map((v) => (
                <tr key={v.id ?? v.landedCostNumber}>
                  <td className="nowrap">{v.landedCostDate}</td>
                  <td>{v.landedCostNumber}</td>
                  <td>
                    {v.description}
                    <div className="muted">{t(`lc.method.${v.method}`)} · {v.receipts.map((r) => r.movementNumber).join(', ')}</div>
                  </td>
                  <td><span className="account-code">{v.clearingAccount.code}</span> {clearingName(v)}</td>
                  <td className="number">{money(v.amount)}</td>
                  <td className="number">{money(v.toStock)}</td>
                  <td className="number">{money(v.toCostOfSales)}</td>
                  <td>{v.journalId ? <Link href={`/journals?id=${encodeURIComponent(v.journalId)}`}>{v.journalNumber}</Link> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </section>
  );
}
