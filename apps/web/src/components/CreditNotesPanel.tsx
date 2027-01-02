'use client';

import { Ban, Paperclip, Plus, Printer, Trash2 } from 'lucide-react';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { AttachmentsPanel } from './AttachmentsPanel';
import { useSession } from './SessionProvider';
import { can } from '../lib/access';
import { WriteOffForm } from './WriteOffForm';
import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { ConfirmButton } from './ConfirmButton';
import { FormProblem } from './FormProblem';
import { problemIn } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { RefundPanel } from './RefundPanel';
import { errorText } from '../lib/api-error';
import { amountString, formatAmount } from '../lib/amounts';
import type { InvoiceDetail, Kind } from '../lib/ar-ap';
import {
  canPostCreditNote, createCreditNote, creditNotePrintHref, creditNoteProblem, creditSplit, creditableAmount, creditNoteRequest, creditNoteTotal, deleteCreditNote, emptyCreditLine, invoiceItems,
  listCreditNotes, listReturnsToCredit, newCreditNoteForm, postCreditNote, returnCreditLine, type CreditNote, type CreditNoteForm, type CreditLineForm, type ReturnsToCredit,
} from '../lib/credit-notes';
import type { Account } from '../lib/fx-revaluation';
import { activeChoices, itemLabel, type StructureItem } from '../lib/structure';
import { localToday } from '../lib/periods';
import { seriesFor, type Series } from '../lib/document-series';
import { RecordDialog } from './RecordDialog';

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `cn-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * The credit notes on one invoice: listed with their state, written as a draft
 * against a posted invoice with something open, posted by someone other than
 * the writer, and (customer notes) printed.
 */
export function CreditNotesPanel({ kind, token, entityId, invoice, accounts, userId, canCreate, canPost, canRefund = false, canWriteOff = false, baseCurrency = '', projects = [], onChanged }: {
  kind: Kind;
  token: string;
  entityId: string;
  invoice: InvoiceDetail;
  /** The accounts a line may be credited to. */
  accounts: Account[];
  userId: string | null;
  canCreate: boolean;
  canPost: boolean;
  /** May pay back (take back) a posted note's credit left on the account: records receipts (payments). */
  canRefund?: boolean;
  /** Customer invoices: may draft the write-off of a bad debt (ar.allowance.manage). */
  canWriteOff?: boolean;
  baseCurrency?: string;
  /** Projects a line can take income or cost back from (none: no project column unless a line has one). */
  projects?: StructureItem[];
  /** After posting: the invoice's open amount has changed. */
  onChanged: () => Promise<void> | void;
}) {
  const { locale, t } = useLocale();
  const [notes, setNotes] = useState<CreditNote[] | null>(null);
  const { access } = useSession();
  /** The credit note whose attached files are shown. */
  const [filesOf, setFilesOf] = useState<string | null>(null);
  const filesNote = notes?.find((n) => n.id === filesOf) ?? null;
  const [form, setForm] = useState<CreditNoteForm | null>(null);
  const [formKey, setFormKey] = useState(newKey);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reloads, setReloads] = useState(0);
  const [toCredit, setToCredit] = useState<ReturnsToCredit>({ returns: [], grniAccountId: null });
  const [writingOff, setWritingOff] = useState(false);

  // Supplier invoices: goods sent back after the invoice, waiting for this supplier's credit.
  useEffect(() => {
    if (kind !== 'ap') return;
    let current = true;
    listReturnsToCredit(token, entityId, invoice.id).then((r) => { if (current) setToCredit(r); }, () => { if (current) setToCredit({ returns: [], grniAccountId: null }); });
    return () => { current = false; };
  }, [token, entityId, kind, invoice.id, reloads]);

  useEffect(() => {
    let current = true;
    listCreditNotes(token, entityId, kind, invoice.id).then(
      (list) => { if (current) setNotes(list); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheCreditNotes'))); },
    );
    return () => { current = false; };
  }, [token, entityId, kind, invoice.id, reloads, t]);

  useEffect(() => { setForm(null); setWritingOff(false); setError(''); setNotice(''); }, [invoice.id]);

  // The company's credit note series, read again after each save so the next number shown is current.
  const [series, setSeries] = useState<Series | null>(null);
  const seriesDate = form?.creditDate;
  useEffect(() => {
    let current = true;
    void seriesFor(token, entityId, kind === 'ar' ? 'AR_CREDIT_NOTE' : 'AP_CREDIT_NOTE', seriesDate).then((s) => { if (current) setSeries(s); });
    return () => { current = false; };
  }, [token, entityId, kind, reloads, seriesDate]);

  const accountLabel = (a: Account) => `${a.code} ${locale === 'ar' && a.nameAr ? a.nameAr : a.nameEn}`;
  const accountName = (id: string) => {
    const a = accounts.find((x) => x.id === id);
    if (a) return accountLabel(a);
    const g = toCredit.grniAccount;
    return g && g.id === id ? `${g.code} ${locale === 'ar' && g.nameAr ? g.nameAr : g.nameEn}` : id;
  };
  const tagging = projects.some((p) => p.isActive) || !!form?.lines.some((l) => l.projectId);
  const itemChoices = invoiceItems(invoice);
  const naming = itemChoices.length > 0;
  const creditableLeft = creditableAmount(invoice, notes ?? []);
  const creditable = notes !== null && (invoice.status === 'POSTED' || invoice.status === 'PAID') && Number(creditableLeft) > 0;
  const problem = form ? creditNoteProblem(form, { invoiceDate: invoice.invoiceDate, creditable: creditableLeft }, series !== null) : null;
  const total = form ? creditNoteTotal(form) : null;
  const split = total !== null && total > BigInt(0) ? creditSplit(total, invoice.open) : null;
  const writeOffAllowed = kind === 'ar' && canWriteOff && notes !== null && invoice.status === 'POSTED' && Number(invoice.open) > 0
    && !notes.some((n) => n.writeOff && n.status === 'DRAFT');

  const setLine = (index: number, change: Partial<CreditLineForm>) =>
    setForm((f) => f && { ...f, lines: f.lines.map((l, i) => (i === index ? { ...l, ...change } : l)) });

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitted(true);
    if (!form || problem) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const created = await createCreditNote(token, entityId, kind, creditNoteRequest(form, invoice.id, kind, formKey));
      setNotice(t('cn.saved', { number: created.creditNumber }));
      setForm(null);
      setFormKey(newKey());
      setReloads((n) => n + 1);
    } catch (e) {
      setError(errorText(e, t, t('fail.saveTheCreditNote')));
    } finally {
      setBusy(false);
    }
  }

  async function act(note: CreditNote, what: 'post' | 'delete') {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (what === 'post') {
        await postCreditNote(token, entityId, kind, note.id);
        setNotice(t('cn.postedNotice', { number: note.creditNumber }));
        await onChanged();
      } else {
        await deleteCreditNote(token, entityId, kind, note.id);
        setNotice(t('cn.deleted', { number: note.creditNumber }));
      }
      setReloads((n) => n + 1);
    } catch (e) {
      setError(errorText(e, t, what === 'post' ? t('fail.postTheCreditNote') : t('fail.deleteTheCreditNote')));
    } finally {
      setBusy(false);
    }
  }

  if (notes === null && !error) return null;
  if (notes !== null && notes.length === 0 && !(canCreate && creditable) && !writeOffAllowed) return null;

  return (
    <section className="credit-notes" aria-labelledby={`cn-${invoice.id}`}>
      <h3 id={`cn-${invoice.id}`}>{t('cn.title')}</h3>
      <ScreenMessage text={error} />
      <ScreenMessage ok text={notice} />
      {notes && notes.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>{t('cn.number')}</th><th>{t('cn.date')}</th><th>{t('cn.reason')}</th><th className="number">{t('cn.total')}</th><th>{t('cn.status')}</th><th><span className="visually-hidden">{t('cn.actions')}</span></th></tr>
            </thead>
            <tbody>
              {notes.map((n) => (
                <tr key={n.id}>
                  <td className="nowrap"><bdi>{n.creditNumber}</bdi></td>
                  <td className="nowrap">{n.creditDate}</td>
                  <td>{n.writeOff && <span className="state tone-warning">{t('wo.badge')}</span>} {n.reason}</td>
                  <td className="number nowrap">
                    {formatAmount(n.total)} {n.currency}
                    {n.leftOnAccount && Number(n.leftOnAccount) > 0 && <div className="muted">{t('cn.leftOnAccount', { amount: formatAmount(n.leftOnAccount) })}</div>}
                  </td>
                  <td>
                    <span className={`state ${n.status === 'POSTED' ? 'tone-info' : 'tone-neutral'}`}>{t(n.status === 'POSTED' ? 'cn.posted' : 'cn.draft')}</span>
                    {n.journalId && <> · <Link href={`/journals?id=${encodeURIComponent(n.journalId)}`}>{t('inv.journal')}</Link></>}
                  </td>
                  <td className="nowrap">
                    <Link className="button secondary small" href={creditNotePrintHref(n.id, kind)}><Printer size={14} aria-hidden="true" /> {t('print.open')}</Link>
                    {can(access, 'readAttachments') && (
                      <button className="button secondary small" type="button" onClick={() => setFilesOf(filesOf === n.id ? null : n.id)}
                        aria-label={t('cn.files', { number: n.creditNumber })} title={t('cn.files', { number: n.creditNumber })}><Paperclip size={14} aria-hidden="true" /></button>
                    )}
                    {canPost && n.status === 'DRAFT' && (canPostCreditNote(n, userId)
                      ? <button className="button small" type="button" disabled={busy} onClick={() => void act(n, 'post')}>{t('cn.post')}</button>
                      : <span className="muted"> {t('cn.ownWork')}</span>)}
                    {canCreate && n.status === 'DRAFT' && (
                      <ConfirmButton className="button secondary small" disabled={busy} question={t('cn.deleteAsk', { number: n.creditNumber })} yes={t('cn.deleteYes')}
                        onConfirm={() => void act(n, 'delete')} label={t('cn.deleteIt', { number: n.creditNumber })}><Trash2 size={14} aria-hidden="true" /></ConfirmButton>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {filesNote && (
        <RecordDialog title={t('cn.files', { number: filesNote.creditNumber })} recordId={filesNote.id} onClose={() => setFilesOf(null)}>
          <AttachmentsPanel token={token} entityId={entityId} ownerType={kind === 'ar' ? 'ar_credit_note' : 'ap_credit_note'} ownerId={filesNote.id} status={filesNote.status}
            canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} />
        </RecordDialog>
      )}

      {notes?.filter((n) => n.status === 'POSTED' && (Number(n.leftOnAccount ?? 0) > 0 || Number(n.refunded ?? 0) > 0)).map((n) => (
        <RefundPanel key={`refund-${n.id}`} kind={kind} token={token} entityId={entityId} baseCurrency={baseCurrency} canRefund={canRefund}
          source={{ type: 'CREDIT_NOTE', id: n.id, number: n.creditNumber, date: n.creditDate, currency: n.currency, available: n.leftOnAccount ?? '0' }}
          label={t('apl.creditNote', { number: n.creditNumber })}
          onRefunded={async () => { setReloads((k) => k + 1); await onChanged(); }} />
      ))}

      {((canCreate && creditable) || writeOffAllowed) && (
        <div className="actions">
          {canCreate && creditable && (
            <button className="button secondary" type="button" onClick={() => { setForm(newCreditNoteForm(invoice, localToday(new Date()))); setSubmitted(false); }}>
              <Plus size={16} aria-hidden="true" /> {t('cn.new')}
            </button>
          )}
          {writeOffAllowed && (
            <button className="button secondary" type="button" onClick={() => { setWritingOff(true); setNotice(''); }}>
              <Ban size={16} aria-hidden="true" /> {t('wo.new')}
            </button>
          )}
        </div>
      )}

      {writingOff && (
        <WriteOffForm token={token} entityId={entityId} invoice={invoice} onCancel={() => setWritingOff(false)}
          onSaved={(number) => { setWritingOff(false); setNotice(t('wo.saved', { number })); setReloads((n) => n + 1); }} />
      )}

      {form && (
        <FormDialog title={t('cn.new')} onClose={() => setForm(null)}>
          <form className="form" onSubmit={(e) => void save(e)} noValidate>
            <p className="muted full-line">{t('cn.intro', { creditable: formatAmount(creditableLeft), open: formatAmount(invoice.open), currency: invoice.currency })}</p>
            <div className="field">
              <label htmlFor="cn-number">{t('cn.number')}</label>
              <input id="cn-number" value={form.creditNumber} onChange={(e) => setForm({ ...form, creditNumber: e.target.value })} required={series === null}
                placeholder={series?.next} aria-describedby={series ? 'cn-number-hint' : undefined} />
              {series && <span className="muted" id="cn-number-hint">{t('dseries.leaveEmpty', { next: series.next })}</span>}
            </div>
            <div className="field">
              <label htmlFor="cn-date">{t('cn.date')}</label>
              <input id="cn-date" type="date" value={form.creditDate} min={invoice.invoiceDate} onChange={(e) => setForm({ ...form, creditDate: e.target.value })} required />
            </div>
            {kind === 'ap' && (
              <div className="field">
                <label htmlFor="cn-ref">{t('cn.supplierRef')}</label>
                <input id="cn-ref" value={form.supplierReference} onChange={(e) => setForm({ ...form, supplierReference: e.target.value })} />
              </div>
            )}
            <div className="field">
              <label htmlFor="cn-reason">{t('cn.reason')}</label>
              <textarea id="cn-reason" maxLength={2000} rows={2} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} required />
            </div>
            {kind === 'ap' && toCredit.grniAccountId && toCredit.returns.length > 0 && (
              <div className="full-line">
                <p className="muted">{t('cn.returnsIntro')}</p>
                <ul>
                  {toCredit.returns.map((r) => (
                    <li key={r.id}>
                      {t('cn.returnRow', { movement: r.movement_number, date: r.movement_date, item: r.item_code, quantity: formatAmount(r.quantity, 0), receipt: r.receipt_number })}{' '}
                      <button className="button secondary small" type="button" disabled={form.lines.some((l) => l.goodsReturnId === r.id)}
                        onClick={() => setForm({
                          ...form,
                          // Replaces the untouched blank line the form starts with.
                          lines: [...form.lines.filter((l) => l.goodsReturnId || l.unitPrice.trim() !== '' || l.description.trim() !== ''), returnCreditLine(r, toCredit.grniAccountId!)],
                        })}>
                        <Plus size={14} aria-hidden="true" /> {t('cn.creditReturn', { movement: r.movement_number })}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="table-wrap full-line">
              <table>
                <thead>
                  <tr>{naming && <th>{t('inv.item')}</th>}<th>{t('inv.description')}</th><th>{t('inv.account')}</th>{tagging && <th>{t('jr.dim.projects')}</th>}<th className="number">{t('inv.quantity')}</th><th className="number">{t('inv.price')}</th><th className="number">{t('inv.tax')}</th><th><span className="visually-hidden">{t('cn.actions')}</span></th></tr>
                </thead>
                <tbody>
                  {form.lines.map((l, i) => (
                    <tr key={i}>
                      {naming && (
                        <td>
                          {l.goodsReturnId ? <span className="muted">{t('inv.itemLinked')}</span> : (
                            <select aria-label={t('inv.lineField', { n: i + 1, field: t('inv.item') })} value={l.itemId ?? ''} onChange={(e) => setLine(i, { itemId: e.target.value })}>
                              <option value="">—</option>
                              {itemChoices.map((c) => <option key={c.id} value={c.id}>{c.code}</option>)}
                            </select>
                          )}
                        </td>
                      )}
                      <td><input aria-label={t('cn.lineDescription', { n: String(i + 1) })} value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} /></td>
                      <td>
                        {l.goodsReturnNumber && <div className="muted">{t('cn.creditsReturn', { movement: l.goodsReturnNumber })}</div>}
                        <select id={`cn-line-${i + 1}-account`} aria-label={t('cn.lineAccount', { n: String(i + 1) })} value={l.accountId} disabled={!!l.goodsReturnId} onChange={(e) => setLine(i, { accountId: e.target.value })}>
                          <option value="">{t('cn.chooseAccount')}</option>
                          {l.accountId && !accounts.some((a) => a.id === l.accountId) && <option value={l.accountId}>{accountName(l.accountId)}</option>}
                          {accounts.map((a) => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                        </select>
                      </td>
                      {tagging && (
                        <td>
                          <select aria-label={t('inv.lineField', { n: i + 1, field: t('jr.dim.projects') })} value={l.projectId ?? ''} onChange={(e) => setLine(i, { projectId: e.target.value })}>
                            <option value="">—</option>
                            {activeChoices(projects, l.projectId ?? '').map((p) => <option key={p.id} value={p.id}>{itemLabel(p, locale)}{p.isActive ? '' : ` (${t('jr.dim.retired')})`}</option>)}
                          </select>
                        </td>
                      )}
                      <td><input id={`cn-line-${i + 1}-quantity`} className="number" inputMode="decimal" aria-label={t('cn.lineQuantity', { n: String(i + 1) })} value={l.quantity} readOnly={!!l.goodsReturnId} onChange={(e) => setLine(i, { quantity: e.target.value })} /></td>
                      <td><input id={`cn-line-${i + 1}-price`} className="number" inputMode="decimal" aria-label={t('cn.linePrice', { n: String(i + 1) })} value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} /></td>
                      <td><input id={`cn-line-${i + 1}-tax`} className="number" inputMode="decimal" aria-label={t('cn.lineTax', { n: String(i + 1) })} value={l.taxAmount} onChange={(e) => setLine(i, { taxAmount: e.target.value })} /></td>
                      <td>
                        {form.lines.length > 1 && (
                          <button className="button secondary small" type="button" aria-label={t('cn.removeLine', { n: String(i + 1) })}
                            onClick={() => setForm({ ...form, lines: form.lines.filter((_, j) => j !== i) })}><Trash2 size={14} aria-hidden="true" /></button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="actions full-line">
              <button className="button secondary" type="button" onClick={() => setForm({ ...form, lines: [...form.lines, emptyCreditLine(form.lines[0]?.accountId ?? '', form.lines[0]?.projectId ?? '', form.lines[0]?.goodsReturnId ? '' : form.lines[0]?.itemId ?? '')] })}>
                <Plus size={16} aria-hidden="true" /> {t('cn.addLine')}
              </button>
              <span className="muted">{t('cn.formTotal', { amount: total === null ? '—' : formatAmount(amountString(total)), currency: invoice.currency })}</span>
              {split && split.leftOnAccount > BigInt(0) && !problem && (
                <span className="muted">{t('cn.splitHint', { applied: formatAmount(amountString(split.applied)), left: formatAmount(amountString(split.leftOnAccount)), currency: invoice.currency })}</span>
              )}
            </div>
            {submitted && problem && <FormProblem form="cn" problem={problemIn(problem.field, t(problem.key, problem.params))} />}
            <div className="actions full-line">
              <button className="button" type="submit" disabled={busy}>{t('cn.save')}</button>
              <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('cn.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
    </section>
  );
}
