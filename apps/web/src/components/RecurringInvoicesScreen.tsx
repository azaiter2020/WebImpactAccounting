'use client';

import { SeriesHint } from './SeriesHint';
import { useSeries } from './useSeries';
import { Plus, Printer, Repeat } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { EmptyState } from './EmptyState';
import { useLocale } from './LocaleProvider';
import { RecordDialog } from './RecordDialog';
import { PageHeader } from './PageHeader';
import { Sidebar } from './Sidebar';
import { useSession } from './SessionProvider';
import { useRecordInAddress } from './useRecordInAddress';
import { SessionNotice } from './SessionNotice';
import { ApiError, errorText } from '../lib/api-error';
import { can, canOpen } from '../lib/access';
import { amountString, formatAmount } from '../lib/amounts';
import {
  addDays, invoiceStatusLabel, lineWithItem, paymentTerms, invoiceTotals, listParties, type InvoiceForm, type InvoiceLineForm, type Kind, type Party,
} from '../lib/ar-ap';
import { listCurrencies, type Currency } from '../lib/currencies';
import { listAccounts, postableAccounts, type Account } from '../lib/fx-revaluation';
import type { MessageKey } from '../lib/i18n';
import { localToday } from '../lib/periods';
import type { RecurringError, RecurringStatus, RecurringStep } from '../lib/recurring-journals';
import {
  FREQUENCIES, createRecurringInvoice, describeSchedule, getRecurringInvoice, invoiceScheduleForm, invoiceTemplateRequest,
  listRecurringInvoices, newInvoiceScheduleForm, newTemplateForm, recurringActions, recurringInvoiceProblem, recurringInvoiceStep,
  templateInvoiceForm, updateRecurringInvoice,
  type InvoiceScheduleForm, type RecurringInvoice, type RecurringInvoiceDetail,
} from '../lib/recurring-invoices';
import { listEntities } from '../lib/session';
import { activeChoices, itemLabel, listProjectTags, type StructureItem } from '../lib/structure';
import { listOrderItems, type OrderItem } from '../lib/orders';
import { lineTaxCodes, withLineTax } from '../lib/invoice-tax';
import { useTaxCodes } from '../lib/use-tax-codes';
import { invoiceFiller } from '../lib/default-accounts';
import { useDefaultAccounts } from '../lib/use-default-accounts';
import { FormProblem } from './FormProblem';

const STATUS_TONE: Record<RecurringStatus, string> = { ACTIVE: 'tone-success', PAUSED: 'tone-warning', ENDED: 'tone-neutral' };
const TAX_TYPES = ['LIABILITY', 'ASSET'];
const LINE_TYPES: Record<Kind, string[]> = { ar: ['REVENUE'], ap: ['EXPENSE', 'ASSET'] };
const SCREEN = { ar: { key: 'ar-recurring', path: '/ar/recurring', title: 'Recurring invoices' }, ap: { key: 'ap-recurring', path: '/ap/recurring', title: 'Recurring supplier invoices' } } as const;

type Editor =
  | { kind: 'new'; schedule: InvoiceScheduleForm; form: InvoiceForm }
  | { kind: 'edit'; schedule: InvoiceScheduleForm; form: InvoiceForm; t: RecurringInvoice };

/** Customer (ar) or supplier (ap) invoices that repeat: each date due makes a draft invoice, posted by someone else. */
export function RecurringInvoicesScreen({ kind }: { kind: Kind }) {
  const screen = SCREEN[kind];
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const mayManage = can(access, kind === 'ap' ? 'manageRecurringSupplierInvoices' : 'manageRecurringInvoices');
  const [list, setList] = useState<RecurringInvoice[] | null>(null);
  const [selected, setSelected] = useState<RecurringInvoiceDetail | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [parties, setParties] = useState<Party[] | null>(null);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [currencies, setCurrencies] = useState<Currency[] | null>(null);
  const [baseCurrency, setBaseCurrency] = useState<string | null>(null);
  const [resumeFrom, setResumeFrom] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  // Projects a line can be income or cost of (none offered to someone who may not read projects).
  const [projects, setProjects] = useState<StructureItem[]>([]);
  const mayReadProjects = can(access, 'readProjects');
  useEffect(() => {
    if (!token || !entityId || !mayReadProjects) return;
    let current = true;
    listProjectTags(token, entityId).then((p) => { if (current) setProjects(p); }, () => { /* Then lines are not tagged. */ });
    return () => { current = false; };
  }, [token, entityId, mayReadProjects]);

  // Items a line can name (none offered to someone who may not read items).
  const [items, setItems] = useState<OrderItem[]>([]);
  const mayReadItems = can(access, 'readItems');
  useEffect(() => {
    if (!token || !entityId || !mayReadItems) return;
    let current = true;
    listOrderItems(token, entityId).then((list) => { if (current) setItems(list); }, () => { /* Then lines name no item. */ });
    return () => { current = false; };
  }, [token, entityId, mayReadItems]);

  const reload = useCallback(async () => {
    if (!entityId) return;
    setList(await listRecurringInvoices(token, entityId, kind));
  }, [token, entityId, kind]);

  useEffect(() => {
    if (!entityId || !canOpen(screen.path, access)) return;
    reload().catch((e: unknown) => setError(errorText(e, t, t('ri.loadFailed'))));
  }, [entityId, access, screen.path, reload, t]);

  // A template named in the address (from a notification or an invoice) opens on load.
  useRecordInAddress(Boolean(token && entityId), (id) => {
    getRecurringInvoice(token, entityId, kind, id).then((found) => { setSelected(found); setResumeFrom(found.nextDate ?? ''); }, () => { /* Then the list shows. */ });
  });

  const errorOf = (e: RecurringError) => errorText(new ApiError(e.error, e.code, e.details ?? {}), t, e.error);

  async function formData(): Promise<string | null> {
    try {
      if (!parties) setParties(await listParties(token, entityId, kind));
      if (!accounts) setAccounts(await listAccounts(token, entityId));
      if (!currencies) setCurrencies(await listCurrencies(token));
      if (baseCurrency) return baseCurrency;
      const entity = (await listEntities(token)).find((e) => e.id === entityId);
      if (!entity) throw new Error('Unable to find the entity’s currency');
      setBaseCurrency(entity.baseCurrency);
      return entity.baseCurrency;
    } catch (e) {
      setError(errorText(e, t, t('ri.loadFailed')));
      return null;
    }
  }

  async function open(id: string) {
    setError('');
    setNotice('');
    setEditor(null);
    try {
      const found = await getRecurringInvoice(token, entityId, kind, id);
      setSelected(found);
      setResumeFrom(found.nextDate ?? '');
    } catch (e) {
      setError(errorText(e, t, t('ri.loadFailed')));
    }
  }

  async function startNew() {
    setError('');
    setNotice('');
    setSelected(null);
    const currency = await formData();
    if (!currency) return;
    const today = localToday(new Date());
    setSubmitted(false);
    setEditor({ kind: 'new', schedule: newInvoiceScheduleForm(today), form: newTemplateForm(today, currency) });
  }

  async function startEdit(r: RecurringInvoice) {
    setError('');
    setNotice('');
    if (!(await formData())) return;
    setSubmitted(false);
    setEditor({ kind: 'edit', schedule: invoiceScheduleForm(r), form: templateInvoiceForm(r), t: r });
  }

  const problem = editor && baseCurrency && parties
    ? recurringInvoiceProblem(kind, editor.schedule, editor.form, parties, baseCurrency, editor.kind === 'new', locale)
    : null;

  async function save() {
    setSubmitted(true);
    if (!editor || !baseCurrency || !parties || problem) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const s = editor.schedule;
      const template = invoiceTemplateRequest(kind, editor.form, parties, baseCurrency);
      const common = {
        name: s.name.trim(), partyId: editor.form.partyId, frequency: s.frequency, dayOfMonth: Number(s.dayOfMonth),
        dueDays: Number(s.dueDays), endDate: s.endDate || null, template,
      };
      const saved = editor.kind === 'new'
        ? await createRecurringInvoice(token, entityId, kind, { ...common, code: s.code.trim(), startDate: editor.form.invoiceDate })
        : await updateRecurringInvoice(token, entityId, editor.t, { ...common, nextDate: editor.form.invoiceDate });
      setEditor(null);
      setSelected(saved);
      setResumeFrom(saved.nextDate ?? '');
      setNotice(t('ri.saved', { code: saved.code, date: saved.nextDate ?? '—' }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('ri.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function step(r: RecurringInvoiceDetail, which: RecurringStep) {
    if (which === 'run' && !globalThis.confirm(t('ri.confirmRun', { number: r.nextNumber ?? r.code, date: r.nextDate ?? '' }))) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const after = await recurringInvoiceStep(token, entityId, r, which, which === 'resume' && resumeFrom ? { nextDate: resumeFrom } : {});
      setSelected(after);
      setResumeFrom(after.nextDate ?? '');
      const made = which === 'run' ? after.occurrences.find((o) => o.date === r.nextDate && o.invoice) : undefined;
      setNotice(which === 'run' && made?.invoice
        ? t('ri.made', { number: made.invoice.number, date: made.date })
        : t(`ri.done.${which}` as MessageKey, { code: r.code }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('ri.stepFailed')));
    } finally {
      setBusy(false);
    }
  }

  const statusLabel = (s: RecurringStatus) => t(`rj.status.${s}` as MessageKey);
  const newButton = mayManage
    ? <button className="button" type="button" disabled={!entityId} onClick={() => void startNew()}><Plus size={16} aria-hidden="true" /> {t(`ri.${kind}.new`)}</button>
    : undefined;

  if (!canOpen(screen.path, access)) {
    return (
      <div className="shell">
        <Sidebar active={screen.key} />
        <main className="main"><PageHeader screen={screen.key} title={screen.title} /></main>
      </div>
    );
  }

  return (
    <div className="shell">
      <Sidebar active={screen.key} />
      <main className="main">
        <PageHeader screen={screen.key} title={screen.title} actionsClassName="no-print" actions={<>
          <button type="button" className="button secondary" disabled={!list || list.length === 0} onClick={() => globalThis.print()}>
            <Printer size={16} aria-hidden="true" /> {t('report.print')}
          </button>
          <Link className="button secondary" href={`/${kind}/invoices`}>{t(`ri.${kind}.invoices`)}</Link>
          {newButton}
        </>} />
        <SessionNotice />
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {editor && baseCurrency && parties && accounts && currencies && (
          <FormDialog title={editor.kind === 'new' ? t(`ri.${kind}.newTitle`) : t('ri.editTitle', { code: editor.t.code })} onClose={() => setEditor(null)}>
            <p className="muted">{t(`ri.${kind}.formIntro`)}</p>
            <TemplateEditor kind={kind} editor={editor} parties={parties} accounts={accounts} currencies={currencies} baseCurrency={baseCurrency} projects={projects} items={items}
              busy={busy} onChange={setEditor} onSave={() => void save()} onCancel={() => setEditor(null)} />
            <FormProblem problem={submitted && problem} form="ri" className="error" />
          </FormDialog>
        )}

        {selected && (
          <RecordDialog recordId={selected.id} onClose={() => setSelected(null)}>
            <section className="panel run-view">
              <div className="panel-head">
                <h2>{selected.code} · {selected.name}</h2>
                <span className={`state ${STATUS_TONE[selected.status]}`}>{statusLabel(selected.status)}</span>
              </div>
              {selected.lastError && (
                <p className="warning-text" role="note">{t('rj.pausedBecause', { reason: errorOf(selected.lastError) })}</p>
              )}
              <dl className="facts">
                <div><dt>{t(`inv.${kind}.party`)}</dt><dd>{selected.party.code} {selected.party.name}</dd></div>
                <div><dt>{t('rj.col.schedule')}</dt><dd>{describeSchedule(selected, locale)}</dd></div>
                <div><dt>{t('ri.col.total')}</dt><dd className="number">{formatAmount(selected.total)} {selected.currency}</dd></div>
                <div><dt>{t('ri.dueDays')}</dt><dd>{t('ri.dueDaysValue', { days: selected.dueDays })}</dd></div>
                <div><dt>{t('ri.col.next')}</dt><dd>{selected.nextDate ? `${selected.nextDate} · ${selected.nextNumber ?? ''}` : '—'}</dd></div>
                <div><dt>{t('rj.endDate')}</dt><dd>{selected.endDate ?? t('rj.noEnd')}</dd></div>
                <div><dt>{t('rj.owner')}</dt><dd>{selected.owner.name}</dd></div>
              </dl>
              {selected.upcoming.length > 0 && (
                <p className="muted">{t('rj.upcoming', { dates: selected.upcoming.join(t('per.sep')) })}</p>
              )}
              <p className="muted">{t('ri.ownerNote')}</p>
              {selected.currency !== baseCurrency && baseCurrency && <p className="muted">{t('ri.rateNote', { currency: selected.currency })}</p>}
              <div className="actions no-print">
                {recurringActions(selected, mayManage).map((s) => (
                  s === 'resume' ? (
                    <span key={s} className="inline-form">
                      <label htmlFor="ri-resume-from">{t('rj.resumeFrom')}</label>
                      <input id="ri-resume-from" type="date" value={resumeFrom} onChange={(e) => setResumeFrom(e.target.value)} />
                      <button className="button" type="button" disabled={busy} onClick={() => void step(selected, s)}>{t('rj.step.resume')}</button>
                    </span>
                  ) : (
                    <button key={s} className={s === 'run' ? 'button' : 'button secondary'} type="button" disabled={busy}
                      onClick={() => void step(selected, s)}>{s === 'run' ? t('ri.step.run') : t('rj.step.pause')}</button>
                  )
                ))}
                {mayManage && selected.status !== 'ENDED' && (
                  <button className="button secondary" type="button" disabled={busy} onClick={() => void startEdit(selected)}>{t('rj.edit')}</button>
                )}
              </div>
              <h3>{t('ri.history')}</h3>
              {selected.occurrences.length === 0 ? <p className="empty">{t('ri.noHistory')}</p> : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr><th>{t('rj.col.date')}</th><th>{t('ri.col.invoice')}</th><th>{t('rj.col.outcome')}</th><th>{t('rj.col.madeBy')}</th></tr>
                    </thead>
                    <tbody>
                      {selected.occurrences.map((o) => (
                        <tr key={o.id}>
                          <td className="nowrap">{o.date}</td>
                          <td>{o.invoice
                            ? (o.invoice.status ? <Link href={`/${kind}/invoices?id=${encodeURIComponent(o.invoice.id)}`}>{o.invoice.number}</Link> : o.invoice.number)
                            : '—'}</td>
                          <td>{o.invoice
                            ? (o.invoice.status ? invoiceStatusLabel(o.invoice.status, locale) : t('ri.deleted'))
                            : <span className="tone-text-danger">{o.error ? errorOf(o.error) : t('rj.failed')}</span>}</td>
                          <td>{o.madeBy.name}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </RecordDialog>
        )}

        <section className="panel">
          <h2>{t(`ri.${kind}.listTitle`)} {list && <span className="tab-count">{list.length}</span>}</h2>
          {list && list.length > 0 && (
            <p className="print-only muted">{t('ri.printSummary', { date: localToday(new Date()), count: String(list.length) })}</p>
          )}
          {!list && entityId && !error && <p className="empty">{t(`ri.${kind}.loading`)}</p>}
          {list && list.length === 0 && (
            <EmptyState icon={Repeat} title={t(`ri.${kind}.emptyTitle`)} action={newButton}>{t(`ri.${kind}.emptyBody`)}</EmptyState>
          )}
          {list && list.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('rj.col.code')}</th><th>{t('rj.col.name')}</th><th>{t(`inv.${kind}.party`)}</th><th>{t('rj.col.schedule')}</th>
                    <th className="number">{t('ri.col.total')}</th><th>{t('ri.col.next')}</th><th>{t('rj.col.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((r) => (
                    <tr key={r.id} className={selected?.id === r.id ? 'selected' : undefined}>
                      <td><button className="link-button" type="button" onClick={() => void open(r.id)}>{r.code}</button></td>
                      <td>{r.name}</td>
                      <td>{r.party.name}</td>
                      <td>{describeSchedule(r, locale)}</td>
                      <td className="number nowrap">{formatAmount(r.total)} {r.currency}</td>
                      <td className="nowrap">{r.nextDate ?? '—'}</td>
                      <td><span className={`state ${STATUS_TONE[r.status]}`}>{statusLabel(r.status)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

/** The template: customer or supplier, schedule and the invoice's currency, lines and tax account. */
function TemplateEditor({ kind, editor, parties, accounts, currencies, baseCurrency, projects, items, busy, onChange, onSave, onCancel }: {
  kind: Kind; editor: Editor; parties: Party[]; accounts: Account[]; currencies: Currency[]; baseCurrency: string; projects: StructureItem[]; items: OrderItem[]; busy: boolean;
  onChange: (editor: Editor) => void; onSave: () => void; onCancel: () => void;
}) {
  const { locale, t } = useLocale();
  const { token, entityId } = useSession();
  const taxCodes = useTaxCodes(token, entityId, true);
  const { form, schedule } = editor;
  const isNew = editor.kind === 'new';
  // The accounts and tax codes a line takes by itself: its item's own, else the company's.
  const defaults = useDefaultAccounts(token, entityId, true);
  const filler = useMemo(() => invoiceFiller(kind, defaults, accounts, taxCodes, items), [kind, defaults, accounts, taxCodes, items]);
  const edit = (change: Partial<InvoiceForm>) => {
    const next = { ...form, ...change };
    onChange({ ...editor, form: filler.withTaxAccount(form, withLineTax(form, next, taxCodes, currencies.find((c) => c.code === next.currency)?.minorUnits ?? 2)) });
  };
  // A new template's empty lines are filled once the lists they are filled from are here.
  useEffect(() => {
    if (isNew) edit(filler.start(form));
  }, [filler, isNew]); // eslint-disable-line react-hooks/exhaustive-deps
  const coding = lineTaxCodes(taxCodes, form.invoiceDate, undefined).length > 0 || form.lines.some((l) => l.taxCodeId);
  const editSchedule = <K extends keyof InvoiceScheduleForm>(field: K, value: InvoiceScheduleForm[K]) =>
    onChange({ ...editor, schedule: { ...schedule, [field]: value } });
  const editLine = (index: number, change: Partial<InvoiceLineForm>) =>
    edit({ lines: form.lines.map((l, i) => (i === index ? { ...l, ...change } : l)) });
  const totals = invoiceTotals(form);
  const tagging = projects.some((p) => p.isActive) || form.lines.some((l) => l.projectId);
  const naming = items.some((i) => i.is_active) || form.lines.some((l) => l.itemId);
  const chooseItem = (index: number, itemId: string) => edit({ lines: form.lines.map((l, i) => (i === index ? filler.afterItem(l, lineWithItem(l, itemId, items, kind), form.invoiceDate) : l)) });
  const accountLabel = (a: Account) => `${a.code} ${locale === 'ar' && a.nameAr ? a.nameAr : a.nameEn}`;
  const lineAccounts = accounts.filter((a) => LINE_TYPES[kind].includes(a.accountType));
  const taxAccounts = accounts.filter((a) => TAX_TYPES.includes(a.accountType));
  const due = Number(schedule.dueDays);
  const series = useSeries(token, entityId, 'RECURRING_INVOICE', isNew, null, form.invoiceDate);

  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); onSave(); }}>
      <div className="field">
        <label htmlFor="ri-code">{t('rj.col.code')}</label>
        <input id="ri-code" required={isNew && !series} maxLength={50} placeholder={isNew ? series?.next : undefined} aria-describedby={isNew && series ? 'ri-code-hint' : undefined} disabled={!isNew} value={schedule.code} onChange={(e) => editSchedule('code', e.target.value)} />
        {isNew && <SeriesHint id="ri-code-hint" series={series} />}
        <span className="muted">{t('ri.codeHint', { example: `${schedule.code.trim() || series?.next || 'CODE'}-${form.invoiceDate}` })}</span>
      </div>
      <div className="field">
        <label htmlFor="ri-name">{t('rj.col.name')}</label>
        <input id="ri-name" required maxLength={200} value={schedule.name} onChange={(e) => editSchedule('name', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="ri-party">{t(`inv.${kind}.party`)}</label>
        <select id="ri-party" required value={form.partyId} onChange={(e) => {
          const party = parties.find((p) => p.id === e.target.value);
          const terms = paymentTerms(party);
          onChange({
            ...editor,
            form: { ...form, partyId: e.target.value, ...(isNew && party?.currency ? { currency: party.currency } : {}) },
            // The party's payment terms, when set, give the days until due.
            schedule: terms !== null ? { ...schedule, dueDays: String(terms) } : schedule,
          });
        }}>
          <option value="">{t(`inv.${kind}.chooseParty`)}</option>
          {parties.filter((p) => p.is_active || p.id === form.partyId).map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="ri-frequency">{t('rj.frequency')}</label>
        <select id="ri-frequency" value={schedule.frequency} onChange={(e) => editSchedule('frequency', e.target.value as InvoiceScheduleForm['frequency'])}>
          {FREQUENCIES.map((f) => <option key={f} value={f}>{t(`rj.freq.${f}` as MessageKey)}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="ri-day">{t('rj.dayOfMonth')}</label>
        <input id="ri-day" type="number" min={1} max={31} required value={schedule.dayOfMonth} onChange={(e) => editSchedule('dayOfMonth', e.target.value)} />
        <span className="muted">{t('rj.dayHint')}</span>
      </div>
      <div className="field">
        <label htmlFor="ri-date">{isNew ? t('rj.firstDate') : t('ri.nextDate')}</label>
        <input id="ri-date" type="date" required value={form.invoiceDate} onChange={(e) => edit({ invoiceDate: e.target.value })} />
      </div>
      <div className="field">
        <label htmlFor="ri-due">{t('ri.dueDays')}</label>
        <input id="ri-due" type="number" min={0} max={3650} required value={schedule.dueDays} onChange={(e) => editSchedule('dueDays', e.target.value)} />
        {Number.isInteger(due) && due >= 0 && form.invoiceDate && (
          <span className="muted">{t('ri.dueHint', { date: form.invoiceDate, due: addDays(form.invoiceDate, due) })}</span>
        )}
      </div>
      <div className="field">
        <label htmlFor="ri-end">{t('rj.endDate')}</label>
        <input id="ri-end" type="date" value={schedule.endDate} onChange={(e) => editSchedule('endDate', e.target.value)} />
        <span className="muted">{t('ri.endHint')}</span>
      </div>
      <div className="field">
        <label htmlFor="ri-currency">{t('inv.currency')}</label>
        <select id="ri-currency" value={form.currency} onChange={(e) => edit({ currency: e.target.value })}>
          {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} {c.nameEn}</option>)}
        </select>
        {form.currency !== baseCurrency && <span className="muted">{t('ri.rateNote', { currency: form.currency })}</span>}
      </div>

      <div className="table-wrap full-line">
        <table>
          <thead>
            <tr>
              {naming && <th>{t('inv.item')}</th>}
              <th>{t('inv.description')}</th><th className="number">{t('inv.quantity')}</th><th className="number">{t('inv.price')}</th>{coding && <th>{t('inv.taxCode')}</th>}<th className="number">{t('inv.tax')}</th>
              <th>{t(`inv.${kind}.lineAccount`)}</th>{tagging && <th>{t('jr.dim.projects')}</th>}<th className="number">{t('inv.lineTotal')}</th><th aria-label={t('inv.actions')} />
            </tr>
          </thead>
          <tbody>
            {form.lines.map((line, index) => {
              const amounts = totals.lines[index];
              const label = (field: MessageKey) => t('inv.lineField', { n: index + 1, field: t(field) });
              return (
                <tr key={index}>
                  {naming && (
                    <td>
                      <select style={{ width: '11rem' }} aria-label={label('inv.item')} value={line.itemId ?? ''} onChange={(e) => chooseItem(index, e.target.value)}>
                        <option value="">—</option>
                        {items.filter((i) => i.is_active || i.id === line.itemId).map((i) => <option key={i.id} value={i.id}>{i.code} {i.name}</option>)}
                      </select>
                    </td>
                  )}
                  <td><input aria-label={label('inv.description')} value={line.description} onChange={(e) => editLine(index, { description: e.target.value })} /></td>
                  <td><input id={`ri-line-${index + 1}-quantity`} aria-label={label('inv.quantity')} className="number" inputMode="decimal" value={line.quantity} onChange={(e) => editLine(index, { quantity: e.target.value })} /></td>
                  <td><input id={`ri-line-${index + 1}-price`} aria-label={label('inv.price')} className="number" inputMode="decimal" value={line.unitPrice} onChange={(e) => editLine(index, { unitPrice: e.target.value })} /></td>
                  {coding && (
                    <td>
                      <select aria-label={label('inv.taxCode')} value={line.taxCodeId ?? ''} onChange={(e) => editLine(index, { taxCodeId: e.target.value })}>
                        <option value="">—</option>
                        {lineTaxCodes(taxCodes, form.invoiceDate, line.taxCodeId).map((c) => <option key={c.id} value={c.id}>{c.code} ({c.rate}%)</option>)}
                      </select>
                    </td>
                  )}
                  <td><input id={`ri-line-${index + 1}-tax`} aria-label={label('inv.tax')} className="number" inputMode="decimal" value={line.taxAmount} onChange={(e) => editLine(index, { taxAmount: e.target.value })} /></td>
                  <td>
                    <select id={`ri-line-${index + 1}-account`} aria-label={label('inv.account')} value={line.accountId} onChange={(e) => editLine(index, { accountId: e.target.value })}>
                      <option value="">{t('inv.choose')}</option>
                      {postableAccounts(lineAccounts, form.invoiceDate, line.accountId).map((a) => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                    </select>
                  </td>
                  {tagging && (
                    <td>
                      <select aria-label={label('jr.dim.projects')} value={line.projectId ?? ''} onChange={(e) => editLine(index, { projectId: e.target.value })}>
                        <option value="">—</option>
                        {activeChoices(projects, line.projectId ?? '').map((p) => <option key={p.id} value={p.id}>{itemLabel(p, locale)}{p.isActive ? '' : ` (${t('jr.dim.retired')})`}</option>)}
                      </select>
                    </td>
                  )}
                  <td className="number">{amounts ? formatAmount(amountString(amounts.net + amounts.tax)) : '-'}</td>
                  <td className="row-actions">
                    {form.lines.length > 1 && (
                      <button className="button secondary" type="button" onClick={() => edit({ lines: form.lines.filter((_, i) => i !== index) })}>{t('inv.remove')}</button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="actions full-line">
        <button className="button secondary" type="button" onClick={() => edit({ lines: [...form.lines, filler.newLine(form.invoiceDate)] })}>{t('inv.addLine')}</button>
      </div>
      {totals.tax > BigInt(0) && (
        <div className="field">
          <label htmlFor="ri-tax">{t('inv.taxAccount')}</label>
          <select id="ri-tax" required value={form.taxAccountId} onChange={(e) => edit({ taxAccountId: e.target.value })}>
            <option value="">{t('inv.chooseTax')}</option>
            {postableAccounts(taxAccounts, form.invoiceDate, form.taxAccountId).map((a) => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
          </select>
          {filler.taxAccounts(form).length > 1 && <span className="warning-text">{t('inv.taxAccountsDiffer')}</span>}
        </div>
      )}
      <dl className="facts full-line">
        <dt>{t('inv.subtotal')}</dt><dd>{formatAmount(amountString(totals.subtotal))} {form.currency}</dd>
        <dt>{t('inv.tax')}</dt><dd>{formatAmount(amountString(totals.tax))} {form.currency}</dd>
        <dt>{t('ri.col.total')}</dt><dd><strong>{formatAmount(amountString(totals.total))} {form.currency}</strong></dd>
      </dl>
      <div className="actions">
        <button className="button" type="submit" disabled={busy}>{t('ri.save')}</button>
        <button className="button secondary" type="button" onClick={onCancel}>{t('inv.cancel')}</button>
      </div>
    </form>
  );
}
