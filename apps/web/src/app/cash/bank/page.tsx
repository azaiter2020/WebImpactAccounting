'use client';

import { BookOpen, Check, HandCoins, ClipboardPaste, FilePlus2, FileWarning, Landmark, ListChecks, Paperclip, Plus, Printer, Trash2, TriangleAlert, Undo2, Upload, X } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, Fragment, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type ComponentRef } from 'react';
import { FormDialog } from '../../../components/FormDialog';
import { ScreenMessage } from '../../../components/ScreenMessage';
import { AttachmentsPanel } from '../../../components/AttachmentsPanel';
import { ConfirmButton } from '../../../components/ConfirmButton';
import { LoadProblem } from '../../../components/LoadProblem';
import { ListLimit } from '../../../components/ListLimit';
import { FormProblem } from '../../../components/FormProblem';
import { useLocale } from '../../../components/LocaleProvider';
import { RecordDialog } from '../../../components/RecordDialog';
import { PageHeader } from '../../../components/PageHeader';
import { SessionNotice } from '../../../components/SessionNotice';
import { useSession } from '../../../components/SessionProvider';
import { Sidebar } from '../../../components/Sidebar';
import { StatTile } from '../../../components/StatTile';
import { RateField } from '../../../components/RateField';
import { can } from '../../../lib/access';
import { accountLabel, listAccounts, postableAccounts, profitAndLossAccounts, type Account } from '../../../lib/fx-revaluation';
import { listEntities } from '../../../lib/session';
import { errorText } from '../../../lib/api-error';
import { problemIn } from '../../../lib/form-problem';
import { amountString, formatAmount } from '../../../lib/amounts';
import { listCashAccounts, movementParty, noRate, settlementHref, statedRate, type CashAccount, type RateField as Rate } from '../../../lib/ar-ap';
import {
  blankLine, bookLine, bookedFromLine, createStatement, deleteStatement, expectedClosing, getStatement, lineSpan, listKnownLines, listPastBookings, pastBookingFor, listStatements, matchLine, matchSuggested, matchesFor, newStatementForm, openingGap, repeatedLines, sameBankAccount, statementFromAddress,
  guessColumns, linesFromColumns, parseSigned, reconciliationRows, splitRows, type ColumnMap, statementProblem, statementRequest, unmatchLine,
  type BookEntry, type KnownLine, type PastBooking, type StatementDetail, type StatementForm, type StatementLine, type StatementProblem, type StatementSummary,
} from '../../../lib/bank-reconciliation';
import { looksLikeMt940, parseMt940, type Mt940Statement } from '../../../lib/mt940';
import { looksLikeCamt053, parseCamt053 } from '../../../lib/camt053';
import { looksLikeOfx, parseOfx } from '../../../lib/ofx';

/** The field a statement's problem is about; a line's is on the first line that has it. */
function wrongField(form: StatementForm, problem: StatementProblem): string | undefined {
  if (problem === 'date') return 'date';
  if (problem === 'opening') return 'open';
  if (problem === 'closing' || problem === 'balance') return 'close';
  if (problem === 'noLines') return undefined;
  const n = 1 + form.lines.findIndex((l) => (problem === 'lineDate' ? !/^\d{4}-\d{2}-\d{2}$/.test(l.date)
    : problem === 'lineAfter' ? l.date > form.statementDate : !parseSigned(l.amount)));
  return `line-${n}-${problem === 'lineAmount' ? 'amount' : 'date'}`;
}

const FORMAT_NAME = { MT940: 'MT940', CAMT053: 'camt.053', OFX: 'OFX' } as const;
import { receiptPrintHref } from '../../../lib/receipt-print';
import { today } from '../../../lib/reconciliation';
import { useLoads } from '../../../lib/use-loads';

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `stmt-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Where a book entry opens: a receipt or payment its voucher, a transfer the cash screen. */
const entryHref = (e: BookEntry) => (e.kind === 'receipt' || e.kind === 'payment' ? receiptPrintHref(e.id, e.kind === 'receipt' ? 'ar' : 'ap')
  // Salaries, payroll remittances and assets: the entry is the journal itself.
  : ['payroll_out', 'remittance_out', 'asset_out', 'asset_in'].includes(e.kind) ? `/journals?id=${encodeURIComponent(e.id)}` : '/cash');

/** A statement line being booked: against which account, described how, at what rate. */
/** suggestedOn: the day a like line was booked to the account offered, when one was. */
type Booking = { lineId: string; accountId: string; description: string; rate: Rate; suggestedOn?: string | undefined };

/**
 * Bank statements for one cash or bank account, each line matched to the
 * receipt, payment, transfer or other entry it shows. What stays unmatched on either side
 * is what the bank and the books disagree on.
 */
export default function BankReconciliationPage() {
  const { token, entityId, access } = useSession();
  const { t, locale } = useLocale();
  const loads = useLoads();
  const { settle, watch } = loads;
  const mayBook = can(access, 'bookBankEntries');
  /** False for those who only look (auditors): nothing is entered, matched or removed. */
  const mayReconcile = can(access, 'reconcileBank');
  const [ledger, setLedger] = useState<Account[]>([]);
  const [baseCurrency, setBaseCurrency] = useState('');
  const [booking, setBooking] = useState<Booking | null>(null);
  const [accounts, setAccounts] = useState<CashAccount[] | null>(null);
  const [accountId, setAccountId] = useState('');
  const [statements, setStatements] = useState<StatementSummary[] | null>(null);
  const [selected, setSelected] = useState<StatementDetail | null>(null);
  const [form, setForm] = useState<StatementForm | null>(null);
  const [pasting, setPasting] = useState<string | null>(null);
  /** How the lines got into the form: typed, pasted or loaded as CSV, or read from an MT940 export. */
  const [format, setFormat] = useState<'MANUAL' | 'CSV' | 'MT940' | 'CAMT053' | 'OFX'>('MANUAL');
  /** The statements an MT940 export held, and which of them fills the form. */
  const [mt, setMt] = useState<{ statements: Mt940Statement[]; chosen: number; format: 'MT940' | 'CAMT053' | 'OFX' } | null>(null);
  /** The columns the user chose for the pasted or loaded rows; null while the guess stands. */
  const [columns, setColumns] = useState<ColumnMap | null>(null);
  const [key, setKey] = useState(newKey);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean; field?: string | undefined } | null>(null);
  const [choice, setChoice] = useState<Record<string, string>>({});
  /** The statement line whose booked bank entry's files are shown. */
  const [filesOf, setFilesOf] = useState<string | null>(null);
  /** A statement the address asks to open (from the close checklist), until it is opened. */
  const wanted = useRef<{ accountId: string; statementId: string } | null>(null);

  useEffect(() => { wanted.current = statementFromAddress(globalThis.location?.search ?? ''); }, []);

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    watch('listCashAccounts', listCashAccounts(token, entityId).then((list) => {
      if (!current) return;
      setAccounts(list);
      const asked = wanted.current?.accountId;
      setAccountId((id) => (asked && list.some((a) => a.id === asked) ? asked : list.some((a) => a.id === id) ? id : list[0]?.id ?? ''));
    }, (e: unknown) => { if (current) setAccounts([]); throw e; }));
    return () => { current = false; };
  }, [token, entityId, watch]);

  const account = accounts?.find((a) => a.id === accountId) ?? null;

  useEffect(() => {
    if (!token || !entityId || !mayBook) return;
    let current = true;
    watch('listAccounts', listAccounts(token, entityId).then((list) => { if (current) setLedger(list); }));
    watch('listPastBookings', listPastBookings(token, entityId).then((list) => { if (current) setPastBookings(list); }));
    watch('listEntities', listEntities(token).then((list) => { if (current) setBaseCurrency(list.find((e) => e.id === entityId)?.baseCurrency ?? ''); }));
    return () => { current = false; };
  }, [token, entityId, mayBook, watch]);
  const incomeAndExpense = postableAccounts(profitAndLossAccounts(ledger));
  const [pastBookings, setPastBookings] = useState<PastBooking[]>([]);

  /** Opens the booking of a line, offering the account a like line went to before (if it may still take it). */
  function startBooking(line: StatementLine) {
    setMessage(null);
    const past = pastBookingFor(line, pastBookings);
    const type = line.amount.trim().startsWith('-') ? 'EXPENSE' : 'REVENUE';
    const usable = past && incomeAndExpense.some((a) => a.id === past.accountId && a.accountType === type) ? past : null;
    setBooking({ lineId: line.id, accountId: usable?.accountId ?? '', description: line.description ?? '', rate: noRate(), suggestedOn: usable?.date });
  }

  async function book() {
    if (!booking || !selected) return;
    if (!booking.accountId) { setMessage({ text: t('bank.book.chooseAccount'), ok: false }); return; }
    const rate = statedRate(booking.rate, selected.cashAccount.currency, baseCurrency);
    if (selected.cashAccount.currency !== baseCurrency && !rate.exchangeRate) { setMessage({ text: t('bank.book.rateNeeded'), ok: false }); return; }
    const description = booking.description.trim();
    const line = selected.lines.find((l) => l.id === booking.lineId);
    await act(async () => {
      const made = await bookLine(token, entityId, booking.lineId, { accountId: booking.accountId, ...(description ? { description } : {}), ...rate });
      setBooking(null);
      watch('listPastBookings', listPastBookings(token, entityId).then(setPastBookings));
      return made;
    }, t('bank.booked', { line: line?.lineNumber ?? '', }));
  }

  const shownAccount = useRef<string | null | undefined>(null);
  const loadStatements = useCallback(async () => {
    if (!token || !entityId || !accountId) { setStatements(null); return; }
    // When it cannot be loaded the list stays unknown: a new statement must not start from a zero balance.
    const listed = await settle('listStatements', listStatements(token, entityId, accountId), null);
    // A slower answer for an account no longer chosen is dropped.
    if (shownAccount.current === accountId) setStatements(listed);
  }, [token, entityId, accountId, settle]);

  // A new account starts with no list, so a statement is never begun from another account's balance.
  // Only a new account: the access token is renewed while a statement is being typed in, which must not lose it.
  useEffect(() => { shownAccount.current = accountId; setStatements(null); setSelected(null); setForm(null); }, [entityId, accountId]);
  useEffect(() => { void loadStatements(); }, [loadStatements]);

  // The lines earlier statements already hold over the days being entered, to flag repeats.
  const [known, setKnown] = useState<KnownLine[]>([]);
  const span = form ? lineSpan(form.lines) : null;
  const spanFrom = span?.from ?? '';
  const spanTo = span?.to ?? '';
  useEffect(() => {
    if (!token || !entityId || !accountId || !spanFrom) { setKnown([]); return; }
    let live = true;
    listKnownLines(token, entityId, accountId, spanFrom, spanTo).then((lines) => { if (live) setKnown(lines); }, () => { if (live) setKnown([]); });
    return () => { live = false; };
  }, [token, entityId, accountId, spanFrom, spanTo]);

  // Once the asked account's statements are listed, open the asked statement (once).
  useEffect(() => {
    const asked = wanted.current;
    if (!asked || !statements || asked.accountId !== accountId || !token || !entityId) return;
    wanted.current = null;
    getStatement(token, entityId, asked.statementId).then((detail) => {
      setSelected(detail);
      globalThis.requestAnimationFrame(() => globalThis.document.getElementById('statement-title')?.scrollIntoView({ block: 'start' }));
    }, (e) => setMessage({ text: errorText(e, t, t('bank.failed')), ok: false }));
  }, [statements, accountId, token, entityId, t]);

  async function open(id: string) {
    setMessage(null);
    try {
      setSelected(await getStatement(token, entityId, id));
      setChoice({});
    } catch (e) {
      setMessage({ text: errorText(e, t, t('bank.failed')), ok: false });
    }
  }

  /** gone: the work removed the statement on screen, so there is nothing to read again. */
  async function act(work: () => Promise<unknown>, done: string | null, gone = false) {
    setBusy(true);
    try {
      await work();
      if (done) setMessage({ text: done, ok: true });
      if (gone) setSelected(null);
      else if (selected) setSelected(await getStatement(token, entityId, selected.id));
      await loadStatements();
    } catch (e) {
      setMessage({ text: errorText(e, t, t('bank.failed')), ok: false });
    } finally {
      setBusy(false);
    }
  }

  function startForm() {
    const last = statements?.[0];
    const carried = last ? parseSigned(last.closingBalance) : null;
    setForm(newStatementForm(today(), carried !== null ? amountString(carried) : '0'));
    setPasting(null);
    setFormat('MANUAL');
    setMt(null);
    setColumns(null);
    setKey(newKey());
    setSelected(null);
    setMessage(null);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form || !account) return;
    const problem = statementProblem(form);
    if (problem) { setMessage({ text: t(`bank.problem.${problem}`), ok: false, field: wrongField(form, problem) }); return; }
    setBusy(true);
    try {
      const made = await createStatement(token, entityId, statementRequest(form, account.id, key, format));
      setForm(null);
      setMessage({ text: t('bank.saved', { date: form.statementDate }), ok: true });
      await loadStatements();
      await open(made.id);
    } catch (e) {
      setMessage({ text: errorText(e, t, t('bank.failed')), ok: false });
    } finally {
      setBusy(false);
    }
  }

  const pastedRows = useMemo(() => (pasting ? splitRows(pasting) : []), [pasting]);
  const columnMap = columns ?? guessColumns(pastedRows);
  const reading = useMemo(() => linesFromColumns(pastedRows, columnMap), [pastedRows, columnMap]);
  const widest = pastedRows.reduce((n, r) => Math.max(n, r.length), 0);
  const columnName = (index: number) => (columnMap.header && pastedRows[0]?.[index] ? pastedRows[0][index] : t('bank.csv.column', { n: index + 1 }));

  /** Fill the form from one statement of an MT940 export, if it is in the account's currency. */
  function fillFromMt940(statements: Mt940Statement[], chosen: number, kind: 'MT940' | 'CAMT053' | 'OFX', unread: number[] = []) {
    const s = statements[chosen];
    if (!form || !s) return;
    if (currency && s.currency && s.currency !== currency) {
      setMessage({ text: t('bank.mt.currency', { file: s.currency, account: currency }), ok: false });
      return;
    }
    setForm({ ...form, statementDate: s.closingDate, reference: s.reference.slice(0, 255), openingBalance: s.openingBalance, closingBalance: s.closingBalance,
      lines: s.lines.length ? s.lines : [blankLine()] });
    setMt({ statements, chosen, format: kind });
    setFormat(kind);
    setPasting(null);
    const otherAccount = sameBankAccount(s.account, account?.iban) === false;
    setMessage(otherAccount
      ? { text: t('bank.mt.otherAccount', { file: s.account, iban: account?.iban ?? '' }), ok: false }
      : unread.length
      ? { text: t('bank.mt.readSkipped', { format: FORMAT_NAME[kind], count: s.lines.length, date: s.closingDate, rows: unread.join(', ') }), ok: false }
      : { text: t('bank.mt.read', { format: FORMAT_NAME[kind], count: s.lines.length, date: s.closingDate }), ok: true });
  }

  /** Read an MT940 or camt.053 export into the form; true when the text was one. */
  function readExport(text: string): boolean {
    const kind = looksLikeCamt053(text) ? 'CAMT053' : looksLikeOfx(text) ? 'OFX' : looksLikeMt940(text) ? 'MT940' : null;
    if (!kind) return false;
    const reading = kind === 'CAMT053' ? parseCamt053(text) : kind === 'OFX' ? parseOfx(text) : parseMt940(text);
    if (!reading) { setMessage({ text: t('bank.camt.bad'), ok: false }); return true; }
    if (reading.statements.length === 0) { setMessage({ text: t('bank.mt.none', { format: FORMAT_NAME[kind] }), ok: false }); return true; }
    fillFromMt940(reading.statements, 0, kind, reading.unread);
    return true;
  }

  async function loadFile(event: ChangeEvent<ComponentRef<'input'>>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 2_000_000) { setMessage({ text: t('bank.csv.tooBig', { file: file.name }), ok: false }); return; }
    const text = await file.text();
    if (readExport(text)) return;
    setColumns(null);
    setPasting(text);
    setMessage(null);
  }

  function takePasted() {
    if (!form || pasting === null) return;
    if (readExport(pasting)) return;
    const { lines, bad } = reading;
    if (lines.length === 0) { setMessage({ text: t('bank.paste.none'), ok: false }); return; }
    const kept = form.lines.filter((l) => l.date || l.amount || l.description || l.reference);
    setForm({ ...form, lines: [...kept, ...lines] });
    setPasting(null);
    setColumns(null);
    setFormat('CSV');
    setMessage(bad.length ? { text: t('bank.paste.skipped', { rows: bad.join(', '), count: lines.length }), ok: false }
      : { text: t('bank.paste.taken', { count: lines.length }), ok: true });
  }

  const editLine = (index: number, change: Partial<StatementForm['lines'][number]>) =>
    setForm((f) => (f ? { ...f, lines: f.lines.map((l, i) => (i === index ? { ...l, ...change } : l)) } : f));
  const expected = form ? expectedClosing(form) : null;
  const currency = account?.currency ?? '';
  const money = (value: string) => `${formatAmount(value)} ${currency}`;
  const formGap = form ? openingGap(statements, form.statementDate, form.openingBalance) : null;
  const repeats = form ? repeatedLines(form.lines, known) : [];
  const repeatedOn = [...new Map(repeats.map((x) => [x.statement.id, x.statement])).values()]
    .map((s) => (s.reference ? `${s.statementDate} ${s.reference}` : s.statementDate)).join('; ');
  const entryLabel = (e: BookEntry) => `${e.number} · ${e.date} · ${movementParty(e, t)}`;

  return (
    <div className="shell">
      <Sidebar active="bank-reconciliation" />
      <main className="main">
        <PageHeader screen="bank-reconciliation" title="Bank reconciliation"
          actions={accounts && accounts.length > 0 ? (
            <div className="inline-form">
              <label htmlFor="bank-account">{t('bank.account')}</label>
              <select id="bank-account" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name} ({a.currency})</option>)}
              </select>
            </div>
          ) : null} />
        <SessionNotice />
        <LoadProblem loads={loads} />
        {message && (message.ok ? <ScreenMessage ok text={message.text} /> : <FormProblem problem={problemIn(message.field, message.text)} form="st" className="error" />)}
        {accounts && accounts.length === 0 && <p className="empty">{t('bank.noAccounts')} <Link href="/cash">{t('bank.toCash')}</Link></p>}

        {account && (
          <section className="panel">
            <div className="panel-head">
              <h2>{t('bank.statements')}</h2>
              {mayReconcile && <button className="button" type="button" onClick={startForm} disabled={statements === null}><Plus size={16} aria-hidden="true" /> {t('bank.new')}</button>}
            </div>
            {mayReconcile && <p className="muted">{t('bank.intro')}</p>}

            {form && (
              <FormDialog title={t('bank.new')} onClose={() => setForm(null)}>
                <form className="statement-form" onSubmit={(e) => void save(e)} noValidate>
                  <div className="form">
                    <div className="field"><label htmlFor="st-date">{t('bank.date')}</label><input id="st-date" type="date" value={form.statementDate} onChange={(e) => setForm({ ...form, statementDate: e.target.value })} /></div>
                    <div className="field"><label htmlFor="st-ref">{t('bank.reference')}</label><input id="st-ref" maxLength={255} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></div>
                    <div className="field"><label htmlFor="st-open">{t('bank.opening', { currency })}</label><input id="st-open" inputMode="decimal" dir="ltr" value={form.openingBalance} onChange={(e) => setForm({ ...form, openingBalance: e.target.value })} /></div>
                    <div className="field"><label htmlFor="st-close">{t('bank.closing', { currency })}</label><input id="st-close" inputMode="decimal" dir="ltr" value={form.closingBalance} onChange={(e) => setForm({ ...form, closingBalance: e.target.value })} /></div>
                  </div>
                  {formGap && (
                    <p className="warning-text" role="note"><TriangleAlert size={16} aria-hidden="true" /> {t('bank.gap', {
                      opening: money(amountString(parseSigned(form.openingBalance) ?? 0n)), closing: money(formGap.closingBalance),
                      previous: formGap.reference ? `${formGap.statementDate} ${formGap.reference}` : formGap.statementDate,
                    })}</p>
                  )}
                  <p className="muted">{t('bank.signs')}</p>
                  {pasting !== null ? (
                    <div className="field">
                      <label htmlFor="st-paste">{t('bank.paste.label')}</label>
                      <textarea id="st-paste" rows={6} dir="ltr" value={pasting} placeholder="2026-12-05, Customer transfer, TRF-1, 500" onChange={(e) => { setColumns(null); setPasting(e.target.value); }} />
                      {widest >= 2 && (
                        <fieldset className="csv-columns">
                          <legend>{t('bank.csv.columns')}</legend>
                          <label className="checkbox"><input type="checkbox" checked={columnMap.header} onChange={(e) => setColumns({ ...columnMap, header: e.target.checked })} /> {t('bank.csv.header')}</label>
                          <div className="csv-column-grid">
                            {(['date', 'description', 'reference', 'amount', 'debit', 'credit'] as const).map((field) => (
                              <div className="field" key={field}>
                                <label htmlFor={`csv-${field}`}>{t(`bank.csv.${field}`)}</label>
                                <select id={`csv-${field}`} value={columnMap[field] === null ? '' : String(columnMap[field])}
                                  onChange={(e) => {
                                    const v = e.target.value;
                                    const value = v === '' ? null : v === 'last' ? 'last' : Number(v);
                                    if (field === 'date') { if (typeof value === 'number') setColumns({ ...columnMap, date: value }); return; }
                                    if (field === 'amount') { setColumns({ ...columnMap, amount: value, ...(value !== null ? { debit: null, credit: null } : {}) }); return; }
                                    if (field === 'debit' || field === 'credit') { setColumns({ ...columnMap, [field]: typeof value === 'number' ? value : null, ...(value !== null ? { amount: null } : {}) }); return; }
                                    setColumns({ ...columnMap, [field]: typeof value === 'number' ? value : null });
                                  }}>
                                  {field !== 'date' && <option value="">{t('bank.csv.none')}</option>}
                                  {field === 'amount' && <option value="last">{t('bank.csv.last')}</option>}
                                  {Array.from({ length: widest }, (_, i) => <option key={i} value={i}>{columnName(i)}</option>)}
                                </select>
                              </div>
                            ))}
                          </div>
                          <p className={reading.bad.length ? 'warning-text' : 'muted'} role="status">
                            {reading.bad.length ? t('bank.csv.readSkipped', { count: reading.lines.length, rows: reading.bad.join(', ') }) : t('bank.csv.read', { count: reading.lines.length })}
                          </p>
                        </fieldset>
                      )}
                      <div className="actions">
                        <button className="button" type="button" onClick={takePasted}>{t('bank.paste.take')}</button>
                        <button className="button secondary" type="button" onClick={() => setPasting(null)}>{t('stk.cancel')}</button>
                      </div>
                    </div>
                  ) : (
                    <div className="actions">
                      <button className="button secondary" type="button" onClick={() => { setColumns(null); setPasting(''); }}><ClipboardPaste size={16} aria-hidden="true" /> {t('bank.paste.open')}</button>
                      <label className="button secondary">
                        <Upload size={16} aria-hidden="true" /> {t('bank.csv.load')}
                        <input type="file" accept=".csv,.txt,.sta,.mt940,.940,.xml,.053,.ofx,.qfx,text/csv,text/plain,application/xml,text/xml" className="visually-hidden" onChange={(e) => void loadFile(e)} />
                      </label>
                      {mt && mt.statements.length > 1 && (
                        <div className="field">
                          <label htmlFor="mt-which">{t('bank.mt.which', { count: mt.statements.length })}</label>
                          <select id="mt-which" value={mt.chosen} onChange={(e) => fillFromMt940(mt.statements, Number(e.target.value), mt.format)}>
                            {mt.statements.map((s, i) => <option key={i} value={i}>{s.closingDate} · {s.reference} ({s.lines.length})</option>)}
                          </select>
                        </div>
                      )}
                    </div>
                  )}
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr><th>#</th><th>{t('bank.col.date')}</th><th>{t('bank.col.description')}</th><th>{t('bank.col.reference')}</th><th className="number">{t('bank.col.amount')}</th><th aria-label={t('stk.wh.actions')} /></tr>
                      </thead>
                      <tbody>
                        {form.lines.map((line, index) => (
                          <tr key={index}>
                            <td>{index + 1}</td>
                            <td><input id={`st-line-${index + 1}-date`} aria-label={`${t('bank.col.date')} ${index + 1}`} type="date" value={line.date} onChange={(e) => editLine(index, { date: e.target.value })} /></td>
                            <td><input aria-label={`${t('bank.col.description')} ${index + 1}`} maxLength={1000} value={line.description} onChange={(e) => editLine(index, { description: e.target.value })} /></td>
                            <td><input aria-label={`${t('bank.col.reference')} ${index + 1}`} maxLength={255} value={line.reference} onChange={(e) => editLine(index, { reference: e.target.value })} /></td>
                            <td><input id={`st-line-${index + 1}-amount`} aria-label={`${t('bank.col.amount')} ${index + 1}`} inputMode="decimal" dir="ltr" className="number" value={line.amount} onChange={(e) => editLine(index, { amount: e.target.value })} /></td>
                            <td className="row-actions">
                              <button className="icon-button" type="button" title={t('bank.removeLine')} aria-label={`${t('bank.removeLine')} ${index + 1}`}
                                onClick={() => setForm({ ...form, lines: form.lines.filter((_, i) => i !== index) })}><X size={16} aria-hidden="true" /></button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {repeats.length > 0 && (
                    <p className="warning-text" role="note"><TriangleAlert size={16} aria-hidden="true" /> {t('bank.repeat', {
                      statements: repeatedOn, // Isolated left to right, so the list keeps its order in Arabic.
                      lines: `\u2066${repeats.map((x) => `#${x.line}`).join(', ')}\u2069`,
                    })}</p>
                  )}
                  <button className="button secondary" type="button" onClick={() => setForm({ ...form, lines: [...form.lines, blankLine()] })}><Plus size={16} aria-hidden="true" /> {t('bank.addLine')}</button>
                  <p className={expected !== null && expected === parseSigned(form.closingBalance) ? 'success' : 'muted'} role="status">
                    {expected === null ? t('bank.check.waiting')
                      : expected === parseSigned(form.closingBalance) ? t('bank.check.agrees', { amount: money(amountString(expected)) })
                        : t('bank.check.expected', { amount: money(amountString(expected)) })}
                  </p>
                  <div className="actions">
                    <button className="button" type="submit" disabled={busy}>{t('bank.save')}</button>
                    <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('stk.cancel')}</button>
                  </div>
                </form>
              </FormDialog>
            )}

            {statements && statements.length === 0 && <p className="empty">{t('bank.none')}</p>}
            {statements && statements.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>{t('bank.date')}</th><th>{t('bank.reference')}</th><th className="number">{t('bank.col.opening')}</th><th className="number">{t('bank.col.closing')}</th><th>{t('bank.col.matched')}</th><th aria-label={t('stk.wh.actions')} /></tr>
                  </thead>
                  <tbody>
                    {statements.map((s) => (
                      <tr key={s.id} className={selected?.id === s.id ? 'selected' : undefined}>
                        <td className="nowrap">{s.statementDate}</td>
                        <td>{s.reference ?? ''}</td>
                        <td className="number">{formatAmount(s.openingBalance)}</td>
                        <td className="number">{formatAmount(s.closingBalance)}</td>
                        <td><span className={`state ${s.matchedCount === s.lineCount ? 'tone-success' : 'tone-warning'}`}>{t('bank.matchedOf', { matched: s.matchedCount, count: s.lineCount })}</span></td>
                        <td className="row-actions"><button className="button secondary" type="button" onClick={() => void open(s.id)}>{t('bank.open')}</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {statements && <ListLimit count={statements.length} max={100} />}
          </section>
        )}

        {selected && (
          <RecordDialog recordId={selected.id} onClose={() => setSelected(null)}>
            <section className="panel" aria-labelledby="statement-title">
              <div className="panel-head">
                <h2 id="statement-title">{t('bank.statementOf', { date: selected.statementDate, code: selected.cashAccount.code })}</h2>
                <div className="actions">
                  {mayReconcile && selected.lines.some((l) => l.status !== 'MATCHED' && l.suggestion) && (
                    <button className="button" type="button" disabled={busy}
                      onClick={() => void act(async () => {
                        const done = await matchSuggested(token, entityId, selected.id);
                        setMessage({ text: t('bank.all.done', { count: done.matched }), ok: true });
                      }, null)}>
                      <ListChecks size={16} aria-hidden="true" /> {t('bank.all.match', { count: selected.lines.filter((l) => l.status !== 'MATCHED' && l.suggestion).length })}
                    </button>
                  )}
                  <Link className="button secondary" href={`/cash/bank/print?id=${selected.id}`}><Printer size={16} aria-hidden="true" /> {t('bankprint.open')}</Link>
                  {mayReconcile && selected.lines.every((l) => l.status !== 'MATCHED') && (
                    <ConfirmButton key={selected.id} disabled={busy} question={t('bank.removeAsk', { count: selected.lines.length })}
                      onConfirm={() => void act(async () => { await deleteStatement(token, entityId, selected.id); }, t('bank.removed'), true)}>
                      <Trash2 size={16} aria-hidden="true" /> {t('bank.remove')}
                    </ConfirmButton>
                  )}
                </div>
              </div>
              <div className="kpi-row kpi-3">
                <StatTile label={t('bank.sum.closing')} icon={<Landmark size={16} />} value={money(selected.closingBalance)} />
                <StatTile label={t('bank.sum.lines')} icon={<FileWarning size={16} />} value={money(selected.totals.unmatchedLines)}
                  foot={<span className="muted">{t('bank.sum.linesCount', { count: selected.lines.filter((l) => l.status !== 'MATCHED').length })}</span>} />
                <StatTile label={t('bank.sum.book')} icon={<BookOpen size={16} />} value={money(selected.totals.unmatchedBook)}
                  foot={<span className="muted">{t('bank.sum.bookCount', { count: selected.unmatchedBook.length })}</span>} />
              </div>
              {selected.openingDiffers && selected.previous && (
                <p className="warning-text" role="note"><TriangleAlert size={16} aria-hidden="true" /> {t('bank.gap', {
                  opening: money(selected.openingBalance), closing: money(selected.previous.closingBalance),
                  previous: selected.previous.reference ? `${selected.previous.statementDate} ${selected.previous.reference}` : selected.previous.statementDate,
                })}</p>
              )}
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>#</th><th>{t('bank.col.date')}</th><th>{t('bank.col.description')}</th><th className="number">{t('bank.col.amount')}</th><th>{t('bank.col.match')}</th></tr>
                  </thead>
                  <tbody>
                    {selected.lines.map((line) => (
                      <Fragment key={line.id}>
                        <LineRow line={line} book={selected.unmatchedBook} busy={busy} mayMatch={mayReconcile} choice={choice[line.id] ?? ''}
                          onChoose={(id) => setChoice((c) => ({ ...c, [line.id]: id }))} label={entryLabel}
                          onMatch={(entry) => void act(() => matchLine(token, entityId, line.id, entry), t('bank.matched', { line: line.lineNumber, number: entry.number }))}
                          onUndo={() => void act(() => unmatchLine(token, entityId, line.id), t('bank.unmatched', { line: line.lineNumber }))}
                          filesOpen={filesOf === line.id}
                          onFiles={can(access, 'readAttachments') && line.match && bookedFromLine(line.match)
                            ? () => setFilesOf(filesOf === line.id ? null : line.id) : null}
                          recordHref={can(access, line.amount.trim().startsWith('-') ? 'createPayment' : 'createReceipt') ? settlementHref(selected.cashAccount.id, line, selected.id) : null}
                          onBook={mayBook && booking?.lineId !== line.id
                            ? () => startBooking(line)
                            : null} />
                        {filesOf === line.id && line.match && entityId && (
                          <tr className="booking-row">
                            <td colSpan={5}>
                              <p className="muted">{t('bank.entryFiles', { number: line.match.number })}</p>
                              <AttachmentsPanel token={token} entityId={entityId} ownerType="cash_transaction" ownerId={line.match.id} status="POSTED"
                                canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} />
                            </td>
                          </tr>
                        )}
                        {booking?.lineId === line.id && (
                          <tr className="booking-row">
                            <td colSpan={5}>
                              <div className="form">
                                <div className="field">
                                  <label htmlFor="book-account">{t(Number(line.amount) < 0 ? 'bank.book.expense' : 'bank.book.income')}</label>
                                  <select id="book-account" value={booking.accountId} onChange={(e) => setBooking({ ...booking, accountId: e.target.value, suggestedOn: undefined })}>
                                    <option value="">{t('bank.book.choose')}</option>
                                    {incomeAndExpense.filter((a) => a.accountType === (Number(line.amount) < 0 ? 'EXPENSE' : 'REVENUE'))
                                      .map((a) => <option key={a.id} value={a.id}>{accountLabel(ledger, a.id, locale)}</option>)}
                                  </select>
                                  {booking.suggestedOn && <p className="note">{t('bank.book.suggested', { date: booking.suggestedOn })}</p>}
                                </div>
                                <div className="field">
                                  <label htmlFor="book-description">{t('bank.book.description')}</label>
                                  <input id="book-description" maxLength={1000} value={booking.description} onChange={(e) => setBooking({ ...booking, description: e.target.value })} />
                                </div>
                                <RateField id="book-rate" token={token} currency={selected.cashAccount.currency} baseCurrency={baseCurrency} date={line.date}
                                  value={booking.rate} onChange={(rate) => setBooking({ ...booking, rate })} required />
                                <div className="actions">
                                  <button className="button" type="button" disabled={busy} onClick={() => void book()}>{t('bank.book.save', { amount: formatAmount(line.amount) })}</button>
                                  <button className="button secondary" type="button" onClick={() => setBooking(null)}>{t('stk.cancel')}</button>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
              <h3>{t('bank.bookTitle')}</h3>
              <p className="muted">{t('bank.bookIntro', { date: selected.statementDate })}</p>
              {selected.unmatchedBook.length === 0 ? <p className="muted">{t('bank.bookNone')}</p> : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>{t('bank.col.date')}</th><th>{t('cashact.col.number')}</th><th>{t('cashact.col.party')}</th><th>{t('bank.col.reference')}</th><th className="number">{t('bank.col.amount')}</th></tr></thead>
                    <tbody>
                      {selected.unmatchedBook.map((e) => (
                        <tr key={`${e.kind}-${e.id}`}>
                          <td className="nowrap">{e.date}</td>
                          <td className="nowrap"><Link href={entryHref(e)}>{e.number}</Link></td>
                          <td>{movementParty(e, t)}</td>
                          <td>{e.reference ?? ''}</td>
                          <td className="number">{formatAmount(e.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {selected.ledger && selected.reconciliation && (() => {
                const book = selected.ledger;
                const known = ledger.find((a) => a.code === book.accountCode);
                const account = known ? accountLabel(ledger, known.id, locale) : `${book.accountCode} ${book.accountName}`;
                const rec = selected.reconciliation;
                return (
                  <>
                    <div className="recon-head">
                      <h3 id="recon-title">{t('bank.rec.title')}</h3>
                      <span className={`state ${rec.reconciled ? 'tone-success' : 'tone-danger'}`}>{t(rec.reconciled ? 'bank.rec.agrees' : 'bank.rec.differs')}</span>
                    </div>
                    <p className="muted">{t('bank.rec.intro')}</p>
                    <div className="table-wrap recon-table">
                      <table aria-labelledby="recon-title">
                        <tbody>
                          {reconciliationRows(selected).map((row) => (
                            <tr key={row.key} className={row.total ? 'recon-total' : undefined}>
                              <th scope="row">{row.key === 'bank' ? t('bank.rec.bank', { date: selected.statementDate })
                                : row.key === 'ledger' ? t('bank.rec.ledger', { account }) : t(`bank.rec.${row.key}`)}</th>
                              <td className={`number${row.key === 'difference' && !rec.reconciled ? ' tone-text-danger' : ''}`}>{money(row.amount)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {!rec.reconciled && <p className="muted">{t('bank.rec.differsHint')}</p>}
                    {book.sharedWith > 0 && <p className="muted">{t('bank.rec.shared', { code: book.accountCode, count: book.sharedWith })}</p>}
                  </>
                );
              })()}
              {entityId && (
                <AttachmentsPanel token={token} entityId={entityId} ownerType="bank_statement" ownerId={selected.id}
                  status={selected.lines.some((l) => l.status === 'MATCHED') ? 'MATCHED' : 'OPEN'}
                  canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} />
              )}
            </section>
          </RecordDialog>
        )}
      </main>
    </div>
  );
}

function LineRow({ line, book, busy, mayMatch, choice, onChoose, onMatch, onUndo, onBook, onFiles, filesOpen, label, recordHref }: {
  line: StatementLine; book: BookEntry[]; busy: boolean; choice: string;
  /** Offer matching and undoing a match. */
  mayMatch: boolean; label: (e: BookEntry) => string;
  onChoose: (id: string) => void; onMatch: (entry: BookEntry) => void; onUndo: () => void;
  /** Book the line against an income or expense account (null: not offered). */
  onBook: (() => void) | null;
  /** Show or hide the files of the bank entry booked from this line (null: not offered). */
  onFiles: (() => void) | null; filesOpen: boolean;
  /** Where the line is recorded as a customer receipt or supplier payment (null: not offered). */
  recordHref: string | null;
}) {
  const { t } = useLocale();
  const options = matchesFor(line, book);
  const chosen = options.find((e) => `${e.kind}:${e.id}` === choice) ?? line.suggestion ?? null;
  return (
    <tr>
      <td>{line.lineNumber}</td>
      <td className="nowrap">{line.date}</td>
      <td>{[line.description, line.reference].filter(Boolean).join(' · ')}</td>
      <td className="number">{formatAmount(line.amount)}</td>
      <td>
        {line.match ? (
          <span className="match-cell">
            <span className="state tone-success"><Check size={14} aria-hidden="true" /> {label(line.match)}</span>
            {mayMatch && !bookedFromLine(line.match) && (
              <button className="icon-button" type="button" disabled={busy} title={t('bank.undo')} aria-label={`${t('bank.undo')} ${line.lineNumber}`} onClick={onUndo}><Undo2 size={16} aria-hidden="true" /></button>
            )}
            {onFiles && (
              <button className="icon-button" type="button" aria-pressed={filesOpen} onClick={onFiles}
                title={t('bank.entryFiles', { number: line.match.number })} aria-label={t('bank.entryFiles', { number: line.match.number })}><Paperclip size={16} aria-hidden="true" /></button>
            )}
          </span>
        ) : !mayMatch ? (
          <span className="muted">{t('bank.notMatched')}</span>
        ) : options.length === 0 ? (
          <span className="match-cell">
            <span className="muted">{t('bank.noCandidate')}</span>
            {onBook && <button className="button secondary" type="button" disabled={busy} onClick={onBook}><FilePlus2 size={16} aria-hidden="true" /> {t('bank.book.open')}</button>}
            {recordHref && <Link className="button secondary" href={recordHref}><HandCoins size={16} aria-hidden="true" /> {t(line.amount.trim().startsWith('-') ? 'bank.record.ap' : 'bank.record.ar')}</Link>}
          </span>
        ) : (
          <span className="match-cell">
            <select aria-label={`${t('bank.col.match')} ${line.lineNumber}`} value={chosen ? `${chosen.kind}:${chosen.id}` : ''} onChange={(e) => onChoose(e.target.value)}>
              {options.map((e) => <option key={`${e.kind}:${e.id}`} value={`${e.kind}:${e.id}`}>{label(e)}{line.suggestion?.id === e.id ? ` (${t('bank.suggested')})` : ''}</option>)}
            </select>
            <button className="button secondary" type="button" disabled={busy || !chosen} onClick={() => chosen && onMatch(chosen)}>{t('bank.match')}</button>
          </span>
        )}
      </td>
    </tr>
  );
}
