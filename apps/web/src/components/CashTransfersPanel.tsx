'use client';

import Link from 'next/link';
import { ArrowRightLeft, Paperclip } from 'lucide-react';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { AttachmentsPanel } from './AttachmentsPanel';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { LoadProblem } from './LoadProblem';
import { ListLimit } from './ListLimit';
import { FormProblem } from './FormProblem';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';
import { RateField } from './RateField';
import { can } from '../lib/access';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import { listCashAccounts, type CashAccount } from '../lib/ar-ap';
import {
  createTransfer, listTransfers, newTransferForm, transferCurrency, transferProblem, transferRequest,
  type CashTransfer, type TransferForm,
} from '../lib/cash-transfers';
import { today } from '../lib/reconciliation';
import { transferPrintHref } from '../lib/transfer-print';
import { listEntities } from '../lib/session';
import { useSeries } from './useSeries';
import { useLoads } from '../lib/use-loads';
import { RecordDialog } from './RecordDialog';

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `xfer-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * Money moved between the company's own cash and bank accounts, posted at once.
 * `changed` tells the page to refresh what shows account balances.
 */
export function CashTransfersPanel({ changed }: { changed: () => void }) {
  const { token, entityId, access } = useSession();
  /** The transfer whose attached files are shown. */
  const [filesOf, setFilesOf] = useState<string | null>(null);
  const { t } = useLocale();
  const canTransfer = can(access, 'transferCash');
  const [accounts, setAccounts] = useState<CashAccount[]>([]);
  const [transfers, setTransfers] = useState<CashTransfer[] | null>(null);
  const filesTransfer = transfers?.find((x) => x.id === filesOf) ?? null;
  const [baseCurrency, setBaseCurrency] = useState('');
  const [form, setForm] = useState<TransferForm | null>(null);
  const [key, setKey] = useState(newKey);
  const [busy, setBusy] = useState(false);
  // The transfer series, read again after each transfer so the next number shown is current.
  const series = useSeries(token, entityId, 'CASH_TRANSFER', canTransfer, key, form?.transferDate);
  const [message, setMessage] = useState<{ text: string; ok: boolean; field?: string } | null>(null);

  const loads = useLoads();
  const { settle } = loads;

  const load = useCallback(async () => {
    if (!token || !entityId) return;
    setTransfers(await settle('listTransfers', listTransfers(token, entityId), []));
  }, [token, entityId, settle]);

  useEffect(() => { void load(); }, [load]);
  // The accounts as they are when the form opens (one may have been added or retired since).
  const open = useCallback(async () => {
    setMessage(null);
    const [list, entities] = await Promise.all([settle('listCashAccounts', listCashAccounts(token, entityId), []), settle('listEntities', listEntities(token), [])]);
    setAccounts(list);
    setBaseCurrency(entities.find((e) => e.id === entityId)?.baseCurrency ?? '');
    setForm(newTransferForm(today()));
  }, [token, entityId, settle]);

  const active = accounts.filter((a) => a.isActive);
  const edit = (change: Partial<TransferForm>) => setForm((f) => (f ? { ...f, ...change } : f));
  const currency = form ? transferCurrency(form, active) : '';
  // Receiving accounts: the other active accounts in the sending one's currency.
  const targets = active.filter((a) => a.id !== form?.fromAccountId && (!currency || a.currency === currency));

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    const problem = transferProblem(form, active, baseCurrency, series !== null);
    if (problem) { setMessage({ text: t(`xfer.problem.${problem}`), ok: false, field: problem === 'same' || problem === 'currency' ? 'to' : problem }); return; }
    setBusy(true);
    try {
      const made = await createTransfer(token, entityId, transferRequest(form, active, baseCurrency, key));
      setMessage({ text: t('xfer.done', { number: made.number || form.transferNumber.trim() }), ok: true });
      setForm(null);
      setKey(newKey());
      await load();
      changed();
    } catch (e) {
      setMessage({ text: errorText(e, t, t('xfer.failed')), ok: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('xfer.title')}</h2>
        {canTransfer && (
          <button className="button secondary" type="button" onClick={() => void open()}>
            <ArrowRightLeft size={16} aria-hidden="true" /> {t('xfer.new')}
          </button>
        )}
      </div>
      <p className="muted">{t('xfer.intro')}</p>
      <LoadProblem loads={loads} />
      {message && (message.ok ? <ScreenMessage ok text={message.text} /> : <FormProblem problem={message} form="xfer" className="error" />)}

      {form && (
        <FormDialog title={t('xfer.new')} onClose={() => setForm(null)}>
          <form className="form" onSubmit={(e) => void send(e)} noValidate>
            <div className="field">
              <label htmlFor="xfer-from">{t('xfer.from')}</label>
              <select id="xfer-from" value={form.fromAccountId}
                onChange={(e) => {
                  const next = active.find((a) => a.id === e.target.value);
                  const keep = active.find((a) => a.id === form.toAccountId && a.id !== next?.id && a.currency === next?.currency);
                  edit({ fromAccountId: e.target.value, toAccountId: keep ? keep.id : '' });
                }}>
                <option value="">{t('xfer.choose')}</option>
                {active.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name} ({a.currency})</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="xfer-to">{t('xfer.to')}</label>
              <select id="xfer-to" value={form.toAccountId} onChange={(e) => edit({ toAccountId: e.target.value })}>
                <option value="">{t('xfer.choose')}</option>
                {targets.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name} ({a.currency})</option>)}
              </select>
            </div>
            <div className="field"><label htmlFor="xfer-number">{t('xfer.number')}</label><input id="xfer-number" maxLength={100} value={form.transferNumber} onChange={(e) => edit({ transferNumber: e.target.value })}
              placeholder={series?.next} aria-describedby={series ? "xfer-number-hint" : undefined} />
              {series && <span className="muted" id="xfer-number-hint">{t("dseries.leaveEmpty", { next: series.next })}</span>}</div>
            <div className="field"><label htmlFor="xfer-date">{t('xfer.date')}</label><input id="xfer-date" type="date" value={form.transferDate} onChange={(e) => edit({ transferDate: e.target.value })} /></div>
            <div className="field">
              <label htmlFor="xfer-amount">{currency ? t('xfer.amountIn', { currency }) : t('xfer.amount')}</label>
              <input id="xfer-amount" inputMode="decimal" value={form.amount} onChange={(e) => edit({ amount: e.target.value })} />
            </div>
            <RateField id="xfer-rate" token={token} currency={currency} baseCurrency={baseCurrency} date={form.transferDate}
              value={form.rate} onChange={(rate) => edit({ rate })} required />
            <div className="field"><label htmlFor="xfer-reference">{t('xfer.reference')}</label><input id="xfer-reference" maxLength={255} value={form.reference} onChange={(e) => edit({ reference: e.target.value })} /></div>
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('xfer.save')}</button>
              <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('stk.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}

      {transfers && transfers.length === 0 && <p className="empty">{t('xfer.none')}</p>}
      {transfers && transfers.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('cashact.col.date')}</th><th>{t('cashact.col.number')}</th><th>{t('xfer.from')}</th><th>{t('xfer.to')}</th>
                <th>{t('cashact.col.reference')}</th><th className="number">{t('xfer.amount')}</th><th><span className="visually-hidden">{t('xfer.print')}</span></th>
              </tr>
            </thead>
            <tbody>
              {transfers.map((x) => (
                <tr key={x.id}>
                  <td className="nowrap">{x.date}</td>
                  <td className="nowrap">{x.journalId ? <Link href={`/journals?id=${encodeURIComponent(x.journalId)}`}>{x.number}</Link> : x.number}</td>
                  <td><span className="account-code">{x.from.code}</span> {x.from.name}</td>
                  <td><span className="account-code">{x.to.code}</span> {x.to.name}</td>
                  <td>{x.reference ?? ''}</td>
                  <td className="number">{formatAmount(x.amount)} {x.currency}</td>
                  <td className="nowrap">
                    <Link href={transferPrintHref(x.id)} aria-label={t('xfer.printOne', { number: x.number })}>{t('xfer.print')}</Link>
                    {can(access, 'readAttachments') && (
                      <>{' '}<button className="button secondary small" type="button" onClick={() => setFilesOf(filesOf === x.id ? null : x.id)}
                        aria-label={t('xfer.files', { number: x.number })} title={t('xfer.files', { number: x.number })}><Paperclip size={14} aria-hidden="true" /></button></>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {transfers && <ListLimit count={transfers.length} max={20} />}
      {filesTransfer && entityId && (
        <RecordDialog title={t('xfer.files', { number: filesTransfer.number })} recordId={filesTransfer.id} onClose={() => setFilesOf(null)}>
          <AttachmentsPanel token={token} entityId={entityId} ownerType="cash_transaction" ownerId={filesTransfer.id} status="POSTED"
            canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} />
        </RecordDialog>
      )}
    </section>
  );
}
