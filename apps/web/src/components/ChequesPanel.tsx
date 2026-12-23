'use client';

import { Download } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { can } from '../lib/access';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import { saveText } from '../lib/audit';
import { chequeDue, chequesCsv, chequeWindow, getCheques, type ChequeKind, type ChequeRegister } from '../lib/cheques';
import { localToday } from '../lib/periods';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';

/** The cheque register: cheques received from customers or issued to suppliers, by the date each is drawn for. */
export function ChequesPanel() {
  const { token, entityId, access } = useSession();
  const { t, locale } = useLocale();
  const sides = ([['received', can(access, 'readSalesInvoices')], ['issued', can(access, 'readPurchaseInvoices')]] as const)
    .filter(([, allowed]) => allowed).map(([kind]) => kind as ChequeKind);
  const sidesKey = sides.join(',');
  const today = localToday(new Date());
  const [kind, setKind] = useState<ChequeKind | null>(null);
  const [from, setFrom] = useState(() => chequeWindow(today).from);
  const [to, setTo] = useState(() => chequeWindow(today).to);
  const [register, setRegister] = useState<ChequeRegister | null>(null);
  const [error, setError] = useState('');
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

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (side) void load(side, from, to); }, [side, sidesKey, load]);

  if (!side) return null;

  function show(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (side && from && to && from <= to) void load(side, from, to);
  }

  const received = side === 'received';
  const shown = register && register.kind === side ? register : null;
  const headings = {
    dueDate: t('chq.colDue'), chequeNumber: t('chq.colNumber'), bank: t('chq.colBank'), party: t(received ? 'chq.colCustomer' : 'chq.colSupplier'),
    document: t(received ? 'chq.colReceipt' : 'chq.colPayment'), date: t('chq.colDate'), amount: t('chq.colAmount'), currency: t('chq.colCurrency'), account: t('chq.colAccount'),
    bounced: t('chq.bounceDate'),
  };

  return (
    <section className="panel" aria-labelledby="chq-title">
      <div className="panel-head">
        <h2 id="chq-title">{t('chq.title')}</h2>
        <button className="button secondary" type="button" disabled={!shown || shown.cheques.length === 0}
          onClick={() => shown && saveText(`cheques-${shown.kind}-${shown.from}-${shown.to}.csv`, chequesCsv(shown, headings, locale === 'ar'))}>
          <Download size={16} aria-hidden="true" /> {t('chq.csv')}
        </button>
      </div>
      <p className="muted">{t('chq.intro')}</p>
      {sides.length > 1 && (
        <div className="tabs" role="tablist" aria-label={t('chq.view')} style={{ marginBottom: 12 }}>
          {sides.map((k) => (
            <button key={k} type="button" role="tab" aria-selected={side === k} className={`tab${side === k ? ' active' : ''}`} onClick={() => setKind(k)}>{t(`chq.${k}`)}</button>
          ))}
        </div>
      )}
      <form className="inline-form" onSubmit={show}>
        <label htmlFor="chq-from">{t('chq.from')}</label>
        <input id="chq-from" type="date" required value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
        <label htmlFor="chq-to">{t('chq.to')}</label>
        <input id="chq-to" type="date" required value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        <button className="button" type="submit">{t('chq.show')}</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {shown && shown.cheques.length === 0 && <p className="empty">{t('chq.none')}</p>}
      {shown && shown.cheques.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{headings.dueDate}</th><th>{headings.chequeNumber}</th><th>{headings.bank}</th><th>{headings.party}</th>
                <th>{headings.document}</th><th className="number">{headings.amount}</th><th>{headings.account}</th>
              </tr>
            </thead>
            <tbody>
              {shown.cheques.map((c) => (
                <tr key={c.documentId}>
                  <td className="nowrap">
                    <bdi>{c.dueDate}</bdi>{' '}
                    {c.bouncedOn ? <span className="state tone-danger">{t('chq.bouncedOn', { date: c.bouncedOn })}</span> : <>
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
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {shown && shown.totals.length > 0 && (
        <p className="muted">{shown.totals.map((x) => t('chq.total', { count: String(x.count), amount: formatAmount(x.amount), currency: x.currency })).join(' · ')}</p>
      )}
    </section>
  );
}
