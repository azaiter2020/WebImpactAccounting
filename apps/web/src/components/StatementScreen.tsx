'use client';

import { errorText } from '../lib/api-error';
import { ArrowLeft, FileDown, Mail, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';
import { formatAmount, formatDeducted } from '../lib/amounts';
import { listCurrencies, type Currency } from '../lib/currencies';
import { loadSeller, type PrintSeller } from '../lib/invoice-print';
import { localToday } from '../lib/periods';
import { can } from '../lib/access';
import { emailStatusKey } from '../lib/payment-reminders';
import { saveFile } from '../lib/save-file';
import {
  AGE_BUCKETS, AGE_LABEL, downloadStatementPdf, emailStatement, getPartyStatement, listStatementEmails, statementEmailState, type StatementEmail, isZeroAmount, rangeProblem, readStatementQuery, statementHref, takenOffTotal, addedTotal,
  type PartyStatement, type StatementRange, type StatementSide,
} from '../lib/statements';


/** Per side: the words that differ between a customer's statement and a supplier's. */
const SIDE_TEXT = {
  ar: { back: 'stmt.back', party: 'stmt.customer', code: 'stmt.account', settlement: 'stmt.receipt', none: 'stmt.noCustomer', inCredit: 'stmt.inCredit' },
  ap: { back: 'stmt.ap.back', party: 'stmt.ap.party', code: 'stmt.ap.account', settlement: 'stmt.ap.payment', none: 'stmt.ap.noParty', inCredit: 'stmt.ap.inCredit' },
} as const;

/** A customer's (ar) or supplier's (ap) statement of account for a date range: print it, or save it as a PDF from the print dialog. */
export function StatementScreen({ side }: { side: StatementSide }) {
  const words = SIDE_TEXT[side];
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const [partyId, setPartyId] = useState<string | null | undefined>(undefined);
  const [range, setRange] = useState<StatementRange | null>(null);
  const [draft, setDraft] = useState<StatementRange | null>(null);
  const [statement, setStatement] = useState<PartyStatement | null>(null);
  const [seller, setSeller] = useState<PrintSeller | null>(null);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [error, setError] = useState('');
  const [emails, setEmails] = useState<StatementEmail[]>([]);
  const [language, setLanguage] = useState<'en' | 'ar' | null>(null);
  const [mailing, setMailing] = useState(false);
  const [mailMessage, setMailMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  // Customers only: whoever sends payment reminders may email a statement.
  const maySend = side === 'ar' && can(access, 'sendReminders');

  useEffect(() => {
    const read = readStatementQuery(globalThis.location.search, localToday(new Date()));
    setPartyId(read.partyId);
    setRange(read.range);
    setDraft(read.range);
  }, []);

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    loadSeller(token, entityId).then(({ seller: s }) => { if (current) setSeller(s); }, () => {});
    listCurrencies(token).then((list) => { if (current) setCurrencies(list); }, () => {});
    return () => { current = false; };
  }, [token, entityId]);

  useEffect(() => {
    if (!token || !entityId || !partyId || !range || rangeProblem(range)) return;
    let current = true;
    setError('');
    getPartyStatement(token, entityId, side, partyId, range).then(
      (s) => { if (current) setStatement(s); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheStatement'))); },
    );
    return () => { current = false; };
  }, [token, entityId, side, partyId, range, t]);

  useEffect(() => {
    if (!token || !entityId || !partyId || side !== 'ar') return;
    let current = true;
    listStatementEmails(token, entityId, partyId).then((list) => { if (current) setEmails(list); }, () => { /* The history then stays empty. */ });
    return () => { current = false; };
  }, [token, entityId, side, partyId]);

  async function sendEmail() {
    if (!statement || !partyId) return;
    setMailing(true);
    setMailMessage(null);
    try {
      const sent = await emailStatement(token, entityId, partyId, statement, language ?? locale);
      setEmails([sent, ...emails]);
      setMailMessage({ ok: true, text: t('stmt.mail.queued', { email: sent.emailedTo }) });
    } catch (e) {
      setMailMessage({ ok: false, text: errorText(e, t, t('stmt.mail.failedSend')) });
    } finally {
      setMailing(false);
    }
  }

  const problem = draft ? rangeProblem(draft) : null;
  function apply() {
    if (!draft || problem || !partyId) return;
    const next = { ...draft, currency: draft.currency || statement?.currency };
    globalThis.history.replaceState(null, '', statementHref(side, partyId, next));
    setStatement(null);
    setRange(next);
  }

  const partyName = statement ? (locale === 'ar' && statement.party.nameAr ? statement.party.nameAr : statement.party.name) : '';
  const heading = statement ? `${t('stmt.title')} ${partyName} ${statement.to}` : null;

  // Customer statements: the API's PDF of the statement shown, in the screen's language (the file its email carries).
  async function downloadPdf() {
    if (!statement || !partyId) return;
    setPdfBusy(true);
    setError('');
    try {
      saveFile(await downloadStatementPdf(token, entityId, partyId, statement, locale), `Statement-${statement.party.code}-${statement.to}.pdf`);
    } catch (e) {
      setError(errorText(e, t, t('stmt.pdfFailed')));
    } finally {
      setPdfBusy(false);
    }
  }
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);
  // Isolated left to right, so a minus sign stays in front of the number in Arabic too.
  const money = (value: string) => <bdi dir="ltr">{formatAmount(value)}</bdi>;
  const inCredit = !!statement && statement.closingBalance.trim().startsWith('-') && !isZeroAmount(statement.closingBalance);
  const sellerDetails = [
    seller?.taxId ? t('print.taxId', { value: seller.taxId }) : null,
    seller?.registrationNumber ? t('print.registration', { value: seller.registrationNumber }) : null,
  ].filter((line): line is string => !!line);

  return (
    <div className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={`/${side}`}><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t(words.back)}</Link>
        {draft && (
          <form className="statement-range" onSubmit={(e) => { e.preventDefault(); apply(); }}>
            <label>{t('stmt.from')} <input type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} /></label>
            <label>{t('stmt.to')} <input type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} /></label>
            <label>{t('print.currency')}{' '}
              <select value={draft.currency ?? statement?.currency ?? ''} onChange={(e) => setDraft({ ...draft, currency: e.target.value })}>
                {statement && !currencies.some((c) => c.enabled && c.code === statement.currency) && <option value={statement.currency}>{statement.currency}</option>}
                {currencies.filter((c) => c.enabled).map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}
              </select>
            </label>
            <button className="button secondary" type="submit" disabled={!!problem}>{t('stmt.show')}</button>
          </form>
        )}
        <button className="button" type="button" disabled={!statement} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
        {side === 'ar' && (
          <button className="button secondary" type="button" disabled={!statement || !partyId || pdfBusy} onClick={() => void downloadPdf()}>
            <FileDown size={16} aria-hidden="true" /> {pdfBusy ? t('print.pdfMaking') : t('print.pdf')}
          </button>
        )}
      </div>

      {statement && maySend && (() => {
        const state = statementEmailState(statement, emails);
        return (
          <div className="print-toolbar no-print mail-bar statement-mail">
            {state === 'ready' && (
              <>
                <label className="check-label" htmlFor="stmt-mail-language">{t('stmt.mail.language')}</label>
                <select id="stmt-mail-language" value={language ?? locale} onChange={(e) => setLanguage(e.target.value as 'en' | 'ar')}>
                  <option value="en">English</option>
                  <option value="ar">العربية</option>
                </select>
                <button className="button secondary" type="button" disabled={mailing} onClick={() => void sendEmail()}>
                  <Mail size={16} aria-hidden="true" /> {t('stmt.mail.send', { email: statement.party.email ?? '' })}
                </button>
              </>
            )}
            {state === 'noAddress' && <p className="muted">{t('stmt.mail.noAddress')}</p>}
            {state === 'pending' && <p className="muted">{t('stmt.mail.pending')}</p>}
            {mailMessage && <p className={mailMessage.ok ? 'success' : 'error'} role={mailMessage.ok ? 'status' : 'alert'}>{mailMessage.text}</p>}
            {emails.length > 0 && (
              <details className="statement-mail-history">
                <summary>{t('stmt.mail.history', { count: emails.length })}</summary>
                <ul>
                  {emails.map((e) => (
                    <li key={e.id}>
                      {t('stmt.mail.item', { from: e.from, to: e.to, currency: e.currency, email: e.emailedTo, date: e.emailedAt.slice(0, 10), name: e.emailedBy.name, status: t(emailStatusKey(e.status)) })}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        );
      })()}

      {problem && <p className="error no-print" role="alert">{t(problem)}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {partyId === null && <p className="muted">{t(words.none)}</p>}
      {partyId && !statement && !error && !problem && <p className="muted" role="status">{t('stmt.loading')}</p>}

      {statement && (
        <article className="invoice-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{seller?.legalName || seller?.name}</div>
              {sellerDetails.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t('stmt.title')}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t(words.party)}</div>
              <div className="invoice-buyer">{partyName}</div>
              {statement.party.taxId && <div className="invoice-muted">{t('print.taxId', { value: statement.party.taxId })}</div>}
              {statement.party.email && <div className="invoice-muted"><bdi>{statement.party.email}</bdi></div>}
              {statement.party.phone && <div className="invoice-muted"><bdi>{statement.party.phone}</bdi></div>}
            </div>
            <dl className="invoice-facts">
              <dt>{t(words.code)}</dt><dd><bdi>{statement.party.code}</bdi></dd>
              <dt>{t('stmt.period')}</dt><dd><bdi>{statement.from}</bdi> – <bdi>{statement.to}</bdi></dd>
              <dt>{t('print.currency')}</dt><dd>{statement.currency}</dd>
              <dt>{t(inCredit ? words.inCredit : 'stmt.balanceDue')}</dt><dd><bdi dir="ltr">{formatAmount(statement.closingBalance)} {statement.currency}</bdi></dd>
            </dl>
          </section>

          <table className="invoice-lines">
            <thead>
              <tr>
                <th>{t('stmt.date')}</th><th>{t('stmt.document')}</th><th>{t('stmt.details')}</th>
                <th className="number">{t('stmt.invoiced')}</th><th className="number">{t('stmt.paid')}</th><th className="number">{t('stmt.balance')}</th>
              </tr>
            </thead>
            <tbody>
              <tr className="statement-carried">
                <td><bdi>{statement.from}</bdi></td><td colSpan={4}>{t('stmt.opening')}</td><td className="number">{money(statement.openingBalance)}</td>
              </tr>
              {statement.entries.map((e) => (
                <tr key={`${e.type}-${e.id}`}>
                  <td><bdi>{e.date}</bdi></td>
                  <td>{t(e.type === 'INVOICE' ? 'stmt.invoice' : e.type === 'CREDIT_NOTE' ? 'stmt.creditNote' : e.type === 'REFUND' ? 'stmt.refund' : e.type === 'BOUNCED_CHEQUE' ? 'stmt.bounced' : words.settlement, { number: e.number })}</td>
                  <td className="invoice-muted">{e.type === 'INVOICE' ? t('stmt.due', { date: e.dueDate ?? '' }) : (e.reference ?? '')}</td>
                  <td className="number">{isZeroAmount(e.invoiced) ? '' : money(e.invoiced)}</td>
                  <td className="number">{isZeroAmount(e.paid) ? '' : money(e.paid)}</td>
                  <td className="number">{money(e.balance)}</td>
                </tr>
              ))}
              {statement.entries.length === 0 && <tr><td colSpan={6} className="invoice-muted">{t('stmt.nothing')}</td></tr>}
              <tr className="statement-closing">
                <td><bdi>{statement.to}</bdi></td><td colSpan={2}>{t('stmt.closing')}</td>
                <td className="number">{money(addedTotal(statement.totals))}</td><td className="number">{money(takenOffTotal(statement.totals))}</td>
                <td className="number">{money(statement.closingBalance)}</td>
              </tr>
            </tbody>
          </table>

          <h2 className="statement-subhead">{t('stmt.ageing', { date: statement.to })}</h2>
          <table className="invoice-lines statement-ageing">
            <thead>
              <tr>
                {AGE_BUCKETS.map((b) => <th key={b} className="number">{t(AGE_LABEL[b])}</th>)}
                {!isZeroAmount(statement.ageing.unapplied) && <th className="number">{t('stmt.unapplied')}</th>}
                <th className="number">{t(inCredit ? words.inCredit : 'stmt.balanceDue')}</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                {AGE_BUCKETS.map((b) => <td key={b} className="number">{money(statement.ageing[b])}</td>)}
                {!isZeroAmount(statement.ageing.unapplied) && <td className="number"><bdi dir="ltr">{formatDeducted(statement.ageing.unapplied)}</bdi></td>}
                <td className="number"><strong>{money(statement.ageing.total)}</strong></td>
              </tr>
            </tbody>
          </table>
        </article>
      )}
    </div>
  );
}
