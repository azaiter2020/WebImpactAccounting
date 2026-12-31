'use client';

import { Download, Printer } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { can, canOpen } from '../lib/access';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import { saveText } from '../lib/audit';
import {
  chequeDue, chequeOutstanding, chequesCsv, chequeWindow, depositable, depositCheques, depositFormProblem, depositHolding, getCheques,
  type ChequeDeposit, type ChequeKind, type ChequeRegister,
} from '../lib/cheques';
import { listCashAccounts, type CashAccount } from '../lib/ar-ap';
import { localToday } from '../lib/periods';
import { transferPrintHref } from '../lib/transfer-print';
import { chequeRegisterHref } from '../lib/cheque-register-print';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { FormProblem } from './FormProblem';
import { problemIn } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';
import { useSeries } from './useSeries';
import { TabList } from './TabList';

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `dep-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** The cheque register: cheques received from customers or issued to suppliers, by the date each is drawn for. */
export function ChequesPanel() {
  const { token, entityId, access } = useSession();
  const { t, locale } = useLocale();
  const sides = ([['received', can(access, 'readSalesInvoices')], ['issued', can(access, 'readPurchaseInvoices')]] as const)
    .filter(([, allowed]) => allowed).map(([kind]) => kind as ChequeKind);
  const sidesKey = sides.join(',');
  const canDeposit = can(access, 'transferCash');
  const today = localToday(new Date());
  const [kind, setKind] = useState<ChequeKind | null>(null);
  const [from, setFrom] = useState(() => chequeWindow(today).from);
  const [to, setTo] = useState(() => chequeWindow(today).to);
  const [register, setRegister] = useState<ChequeRegister | null>(null);
  const [error, setError] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [accounts, setAccounts] = useState<CashAccount[]>([]);
  const [deposit, setDeposit] = useState<ChequeDeposit | null>(null);
  const [depositKey, setDepositKey] = useState(newKey);
  // A deposit is a transfer: left without a number it takes the transfer series' next one.
  const series = useSeries(token, entityId, 'CASH_TRANSFER', canDeposit, depositKey, deposit?.date);
  const [depositTried, setDepositTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [outstandingOnly, setOutstandingOnly] = useState(false);
  const side = kind && sides.includes(kind) ? kind : sides[0] ?? null;

  const load = useCallback(async (which: ChequeKind, start: string, end: string) => {
    if (!entityId) return;
    setError('');
    try {
      setRegister(await getCheques(token, entityId, which, start, end));
    } catch (e) {
      setRegister(null);
      setError(errorText(e, t, t('chq.failed')));
    }
  }, [token, entityId, t]);

  const clearDeposit = () => { setChosen([]); setDeposit(null); };
  // Another side or company starts over; a renewed access token only reads the list again, keeping a deposit being made.
  useEffect(clearDeposit, [side, entityId]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (side) void load(side, from, to); }, [side, sidesKey, load]);

  useEffect(() => {
    if (!canDeposit || !entityId) return;
    let current = true;
    listCashAccounts(token, entityId).then((list) => { if (current) setAccounts(list.filter((a) => a.isActive)); }, () => { /* The form says none fits. */ });
    return () => { current = false; };
  }, [token, entityId, canDeposit]);

  if (!side) return null;

  function show(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (side && from && to && from <= to) { clearDeposit(); void load(side, from, to); }
  }

  const received = side === 'received';
  const shown = register && register.kind === side ? register : null;
  const selecting = received && canDeposit;
  const picked = shown ? shown.cheques.filter((c) => chosen.includes(c.documentId)) : [];
  const holding = depositHolding(picked);
  const banks = holding ? accounts.filter((a) => a.id !== holding.accountId && a.currency === holding.currency) : [];
  const depositIssue = deposit ? depositFormProblem(deposit, picked, series !== null) : null;
  const toggle = (id: string) => setChosen((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));

  async function makeDeposit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!deposit || !entityId || !side) return;
    setDepositTried(true);
    if (depositIssue || !holding) return;
    setBusy(true);
    setError('');
    try {
      const done = await depositCheques(token ?? '', entityId, picked.map((c) => c.documentId), deposit, depositKey);
      setDepositKey(newKey());
      setDepositTried(false);
      clearDeposit();
      await load(side, from, to);
      setNotice(t('chq.depositDone', { count: String(done.count), amount: formatAmount(done.amount), currency: done.currency }));
    } catch (e) {
      setError(errorText(e, t, t('fail.depositCheques')));
    } finally {
      setBusy(false);
    }
  }
  const headings = {
    dueDate: t('chq.colDue'), chequeNumber: t('chq.colNumber'), bank: t('chq.colBank'), party: t(received ? 'chq.colCustomer' : 'chq.colSupplier'),
    document: t(received ? 'chq.colReceipt' : 'chq.colPayment'), date: t('chq.colDate'), amount: t('chq.colAmount'), currency: t('chq.colCurrency'), account: t('chq.colAccount'),
    bounced: t(received ? 'chq.bounceDate' : 'chq.voidDate'), deposited: t('chq.colDeposited'), cleared: t('chq.colCleared'),
  };

  return (
    <section className="panel" aria-labelledby="chq-title">
      <div className="panel-head">
        <h2 id="chq-title">{t('chq.title')}</h2>
        <div className="inline-form">
        <button className="button secondary" type="button" disabled={!shown || shown.cheques.length === 0}
          onClick={() => shown && saveText(`cheques-${shown.kind}-${shown.from}-${shown.to}.csv`, chequesCsv(shown, headings, locale === 'ar'))}>
          <Download size={16} aria-hidden="true" /> {t('chq.csv')}
        </button>
        {shown && shown.cheques.length > 0 && (
          <Link className="button secondary" href={chequeRegisterHref(shown.kind, shown.from, shown.to, outstandingOnly)}><Printer size={16} aria-hidden="true" /> {t('chqprint.print')}</Link>
        )}
        </div>
      </div>
      <p className="muted">{t('chq.intro')}</p>
      {sides.length > 1 && (
        <TabList className="tabs" aria-label={t('chq.view')} style={{ marginBottom: 12 }}>
          {sides.map((k) => (
            <button key={k} type="button" role="tab" aria-selected={side === k} className={`tab${side === k ? ' active' : ''}`} onClick={() => setKind(k)}>{t(`chq.${k}`)}</button>
          ))}
        </TabList>
      )}
      <form className="inline-form" onSubmit={show}>
        <label htmlFor="chq-from">{t('chq.from')}</label>
        <input id="chq-from" type="date" required value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
        <label htmlFor="chq-to">{t('chq.to')}</label>
        <input id="chq-to" type="date" required value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        <button className="button" type="submit">{t('chq.show')}</button>
        <label className="checkbox">
          <input type="checkbox" checked={outstandingOnly} onChange={(e) => setOutstandingOnly(e.target.checked)} /> {t('chq.outstandingOnly')}
        </label>
      </form>
      <ScreenMessage text={error} />
      <ScreenMessage ok text={notice} />
      {shown && shown.cheques.length === 0 && <p className="empty">{t('chq.none')}</p>}
      {shown && shown.cheques.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {selecting && <th><span className="visually-hidden">{t('chq.pick')}</span></th>}
                <th>{headings.dueDate}</th><th>{headings.chequeNumber}</th><th>{headings.bank}</th><th>{headings.party}</th>
                <th>{headings.document}</th><th className="number">{headings.amount}</th><th>{headings.account}</th>
                {received && <th>{headings.deposited}</th>}
              </tr>
            </thead>
            <tbody>
              {shown.cheques.filter((c) => !outstandingOnly || chequeOutstanding(c)).map((c) => (
                <tr key={c.documentId}>
                  {selecting && (
                    <td>
                      {depositable(c, today) && (
                        <input type="checkbox" checked={chosen.includes(c.documentId)} onChange={() => { toggle(c.documentId); setNotice(''); }}
                          aria-label={t('chq.pickOne', { number: c.chequeNumber })} />
                      )}
                    </td>
                  )}
                  <td className="nowrap">
                    <bdi>{c.dueDate}</bdi>{' '}
                    {c.bouncedOn ? <span className="state tone-danger">{t(received ? 'chq.bouncedOn' : 'chq.voidedOn', { date: c.bouncedOn })}</span>
                      : c.clearedOn ? <span className="state tone-success">{t('chq.clearedOn', { date: c.clearedOn })}</span> : <>
                      {c.postDated && !chequeDue(c, today) && <span className="state tone-info">{t('chq.postDated')}</span>}
                      {c.postDated && chequeDue(c, today) && <span className="state tone-warning">{t('chq.dueNow')}</span>}
                    </>}
                  </td>
                  <td><bdi>{c.chequeNumber}</bdi></td>
                  <td>{c.bank ?? <span className="muted">—</span>}</td>
                  <td><span className="account-code">{c.party.code}</span> {locale === 'ar' && c.party.nameAr ? c.party.nameAr : c.party.name}</td>
                  <td><Link href={`/${received ? 'ar/receipts' : 'ap/payments'}/print?id=${encodeURIComponent(c.documentId)}`}>{c.documentNumber}</Link> <span className="muted"><bdi>{c.documentDate}</bdi></span></td>
                  <td className="number">{formatAmount(c.amount)} {c.currency}</td>
                  <td>{c.cashAccount ? <><span className="account-code">{c.cashAccount.code}</span> {c.cashAccount.name}</> : <span className="muted">—</span>}</td>
                  {received && (
                    <td>{c.deposit
                      ? <><bdi>{c.deposit.date}</bdi> <span className="account-code">{c.deposit.account.code}</span> {canOpen(transferPrintHref(c.deposit.id), access)
                        ? <Link href={transferPrintHref(c.deposit.id)} aria-label={t('chq.depositSlip', { number: c.deposit.number })}><bdi>{c.deposit.number}</bdi></Link>
                        : <span className="muted"><bdi>{c.deposit.number}</bdi></span>}</>
                      : <span className="muted">—</span>}</td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {selecting && picked.length > 0 && !deposit && (
        <div className="actions">
          <span>{holding
            ? t('chq.picked', { count: String(picked.length), amount: formatAmount(holding.total), currency: holding.currency })
            : t('chq.pickedMixed')}</span>
          <button className="button" type="button" disabled={!holding}
            onClick={() => { setDeposit({ toAccountId: banks.length === 1 ? banks[0]!.id : '', depositNumber: '', date: today, reference: '' }); setDepositTried(false); }}>
            {t('chq.deposit')}
          </button>
        </div>
      )}
      {selecting && deposit && holding && (
        <FormDialog title={t('chq.depositTitle', { count: String(picked.length), amount: formatAmount(holding.total), currency: holding.currency })} onClose={() => setDeposit(null)}>
          <form className="form" onSubmit={(e) => void makeDeposit(e)} noValidate>
            <p className="muted full-line">{t('chq.depositText')}</p>
            <div className="field">
              <label htmlFor="chq-dep-account">{t('chq.depositInto')}</label>
              <select id="chq-dep-account" value={deposit.toAccountId} onChange={(e) => setDeposit({ ...deposit, toAccountId: e.target.value })}>
                <option value="">{t('chq.depositChoose')}</option>
                {banks.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="chq-dep-date">{t('chq.depositDate')}</label>
              <input id="chq-dep-date" type="date" value={deposit.date} onChange={(e) => setDeposit({ ...deposit, date: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="chq-dep-number">{t('chq.depositNumber')}</label>
              <input id="chq-dep-number" maxLength={100} value={deposit.depositNumber} onChange={(e) => setDeposit({ ...deposit, depositNumber: e.target.value })}
              placeholder={series?.next} aria-describedby={series ? 'chq-dep-number-hint' : undefined} />
              {series && <span className="muted" id={'chq-dep-number-hint'}>{t('dseries.leaveEmpty', { next: series.next })}</span>}
            </div>
            <div className="field">
              <label htmlFor="chq-dep-reference">{t('chq.depositReference')}</label>
              <input id="chq-dep-reference" maxLength={255} value={deposit.reference} onChange={(e) => setDeposit({ ...deposit, reference: e.target.value })} />
            </div>
            {banks.length === 0 && <p className="muted full-line">{t('chq.depositNoBank', { currency: holding.currency })}</p>}
            {depositTried && depositIssue && <FormProblem form="chq-dep" problem={problemIn(depositIssue === 'chq.depositNeedsAccount' ? 'account' : depositIssue === 'chq.depositNeedsNumber' ? 'number' : 'date', t(depositIssue))} />}
            <div className="actions full-line">
              <button className="button" type="submit" disabled={busy}>{t('chq.depositSave')}</button>
              <button className="button secondary" type="button" disabled={busy} onClick={() => setDeposit(null)}>{t('inv.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
      {shown && shown.totals.length > 0 && (
        <p className="muted">{shown.totals.map((x) => t('chq.total', { count: String(x.count), amount: formatAmount(x.amount), currency: x.currency })
          + (x.outstandingCount !== undefined && x.outstandingAmount !== undefined
            ? t('chq.totalOutstanding', { count: String(x.outstandingCount), amount: formatAmount(x.outstandingAmount) }) : '')).join(' · ')}</p>
      )}
    </section>
  );
}
