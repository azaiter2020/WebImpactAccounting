'use client';

import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { errorText } from '../lib/api-error';
import { amountString, formatAmount } from '../lib/amounts';
import { postableAccounts, type Account } from '../lib/fx-revaluation';
import type { Locale, Translate } from '../lib/i18n';
import {
  LINE_DIMENSIONS, controlKind, emptyLine, formTotals, journalFormProblem, lineAmounts, suggestRate,
  type ControlParties, type JournalForm, type LineForm, type SuggestedRate,
} from '../lib/journals';
import type { Currency } from '../lib/currencies';
import { activeChoices, itemLabel, type TagLists } from '../lib/structure';
import { FormProblem } from './FormProblem';

/**
 * The lines of a manual journal being typed: date, description, currency and rate, and the
 * account lines with their tags and totals. Used for journals and recurring journal templates.
 */
type Dimensions = TagLists;

/** An account's name in the language: the Arabic one in Arabic when the chart has it. */
export const accountName = (a: Pick<Account, 'nameEn' | 'nameAr'>, locale: Locale) => (locale === 'ar' && a.nameAr ? a.nameAr : a.nameEn);

export function JournalEditor({ form, accounts, currency, currencies, dimensions, parties, token, busy, locale, t, onChange, onSave, onCancel, dateLabel, saveLabel, extraFields }: {
  form: JournalForm;
  accounts: Account[];
  /** The entity's own (functional) currency. */
  currency: string;
  currencies: Currency[];
  /** The branches and dimensions lines can be tagged with. */
  dimensions: Dimensions;
  /**
   * The customers and suppliers, for lines on their control accounts (which must name one).
   * Null when they could not be read: the API still refuses such a line, and says why.
   */
  parties?: ControlParties | null;
  token: string;
  busy: boolean;
  locale: Locale;
  t: Translate;
  onChange: (form: JournalForm) => void;
  onSave: () => void;
  onCancel: () => void;
  /** The date field's label (default: the accounting date). */
  dateLabel?: string;
  /** The save button's words (default: save the draft). */
  saveLabel?: string;
  /** More fields after the description (a recurring journal's schedule). */
  extraFields?: ReactNode;
}) {
  const [submitted, setSubmitted] = useState(false);
  const [suggested, setSuggested] = useState<SuggestedRate | null | undefined>(undefined);
  const [rateError, setRateError] = useState('');
  const problem = journalFormProblem(form, currency, locale, parties);
  const totals = formTotals(form, currency);
  const foreign = form.currency !== currency;
  const setLine = (key: string, change: Partial<LineForm>) =>
    onChange({ ...form, lines: form.lines.map((l) => (l.key === key ? { ...l, ...change } : l)) });
  const showAmount = (scaled: bigint) => formatAmount(amountString(scaled));
  const abs = (n: bigint) => (n < BigInt(0) ? -n : n);
  // The journal's currency first, then the entity's, then the rest.
  // Only the kinds the company has; a line keeps a tag whose item was retired since.
  const tagKinds = LINE_DIMENSIONS.filter(({ kind, field }) =>
    (dimensions[kind] ?? []).some((i) => i.isActive || form.lines.some((l) => l.dimensions[field] === i.id)));
  const columns = foreign ? 7 : 5;
  const offered = currencies.some((c) => c.code === currency) ? currencies : [{ code: currency, nameEn: currency, isActive: true }, ...currencies];

  // Offer the recorded rate for the currency and date; the user can type another.
  useEffect(() => {
    setSuggested(undefined);
    setRateError('');
    if (!foreign || !/^\d{4}-\d{2}-\d{2}$/.test(form.accountingDate)) return;
    let current = true;
    suggestRate(token, form.currency, currency, form.accountingDate).then(
      (found) => { if (current) setSuggested(found); },
      (e: unknown) => { if (current) { setSuggested(null); setRateError(errorText(e, t, t('fail.loadTheExchangeRates'))); } },
    );
    return () => { current = false; };
  }, [token, foreign, form.currency, form.accountingDate, currency, t]);

  // A new journal currency with no rate typed yet takes the recorded one.
  useEffect(() => {
    if (suggested && foreign && !form.rate) onChange({ ...form, rate: String(suggested.rate) });
    // Only when a suggestion arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggested]);

  function chooseCurrency(code: string) {
    // Lines in the entity's currency stay so only while the journal is foreign.
    onChange({ ...form, currency: code, rate: '', lines: form.lines.map((l) => ({ ...l, base: code === currency ? false : l.base })) });
  }

  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); setSubmitted(true); if (!problem) onSave(); }}>
      <div className="field">
        <label htmlFor="je-date">{dateLabel ?? t('jr.accountingDate')}</label>
        <input id="je-date" type="date" required value={form.accountingDate} onChange={(e) => onChange({ ...form, accountingDate: e.target.value })} />
      </div>
      <div className="field">
        <label htmlFor="je-description">{t('jr.description')}</label>
        <input id="je-description" required maxLength={500} value={form.description} onChange={(e) => onChange({ ...form, description: e.target.value })} />
      </div>
      {extraFields}
      <div className="field">
        <label htmlFor="je-currency">{t('jr.currency')}</label>
        <select id="je-currency" value={form.currency} onChange={(e) => chooseCurrency(e.target.value)}>
          {offered.map((c) => <option key={c.code} value={c.code}>{c.code}{c.code === currency ? t('jr.entityCurrency') : ` ${c.nameEn}`}</option>)}
        </select>
      </div>
      {foreign && (
        <div className="field">
          <label htmlFor="je-rate">{t('jr.rateLabel', { base: currency, currency: form.currency })}</label>
          <input id="je-rate" inputMode="decimal" required value={form.rate} onChange={(e) => onChange({ ...form, rate: e.target.value })} />
          <span className="muted">
            {suggested === undefined && !rateError && t('jr.lookingRate')}
            {suggested === null && !rateError && t('jr.noRate', { currency: form.currency, date: form.accountingDate })}
            {suggested && (
              <>
                {t('jr.recorded', { rate: suggested.rate, type: suggested.rateType.toLowerCase(), source: suggested.source, date: suggested.effectiveAt.slice(0, 10) })}
                {form.rate !== String(suggested.rate) && (
                  <> <button className="link" type="button" onClick={() => onChange({ ...form, rate: String(suggested.rate) })}>{t('jr.useIt')}</button></>
                )}
              </>
            )}
            {rateError}
          </span>
        </div>
      )}
      <div className="field full">
        <div className="table-wrap">
          <table className="journal-lines">
            <thead>
              <tr>
                <th>{t('jr.account')}</th><th>{t('jr.lineDescription')}</th>
                {foreign && <th>{t('jr.lineCurrency')}</th>}
                <th className="number">{t('jr.debit')}</th><th className="number">{t('jr.credit')}</th>
                {foreign && <th className="number">{t('jr.inCurrency', { currency })}</th>}
                <th aria-label={t('jr.remove')} />
              </tr>
            </thead>
            <tbody>
              {form.lines.map((line, index) => {
                const a = lineAmounts(line, form, currency);
                const kind = controlKind(line.accountId, parties);
                // The party pickers the line's account asks for: a customer, a supplier, or either.
                const partyKinds = (kind === 'party' ? ['customer', 'supplier'] : kind ? [kind] : []) as Array<'customer' | 'supplier'>;
                const extraRow = tagKinds.length > 0 || partyKinds.length > 0;
                return (
                  <Fragment key={line.key}>
                  <tr className={extraRow ? 'has-tags' : undefined}>
                    <td>
                      <select id={`je-line-${index + 1}-account`} aria-label={`${t('jr.account')} ${index + 1}`} value={line.accountId} onChange={(e) => setLine(line.key, { accountId: e.target.value, customerId: '', supplierId: '' })}>
                        <option value="">{t('jr.chooseAccount')}</option>
                        {postableAccounts(accounts, form.accountingDate, line.accountId).map((acc) => <option key={acc.id} value={acc.id}>{acc.code} {accountName(acc, locale)}</option>)}
                      </select>
                    </td>
                    <td>
                      <input id={`je-line-${index + 1}-description`} aria-label={`${t('jr.lineDescription')} ${index + 1}`} maxLength={500} placeholder={t('jr.asJournal')}
                        value={line.description} onChange={(e) => setLine(line.key, { description: e.target.value })} />
                    </td>
                    {foreign && (
                      <td>
                        <select aria-label={`${t('jr.lineCurrency')} ${index + 1}`} value={line.base ? 'base' : 'journal'}
                          onChange={(e) => setLine(line.key, { base: e.target.value === 'base' })}>
                          <option value="journal">{form.currency}</option>
                          <option value="base">{currency}</option>
                        </select>
                      </td>
                    )}
                    <td>
                      <input id={`je-line-${index + 1}-debit`} aria-label={`${t('jr.debit')} ${index + 1}`} inputMode="decimal" className="number" value={line.debit}
                        onChange={(e) => setLine(line.key, { debit: e.target.value, ...(e.target.value ? { credit: '' } : {}) })} />
                    </td>
                    <td>
                      <input id={`je-line-${index + 1}-credit`} aria-label={`${t('jr.credit')} ${index + 1}`} inputMode="decimal" className="number" value={line.credit}
                        onChange={(e) => setLine(line.key, { credit: e.target.value, ...(e.target.value ? { debit: '' } : {}) })} />
                    </td>
                    {foreign && (
                      <td className="number">
                        {a.debitFunc ? `${showAmount(a.debitFunc)} ${t('jr.dr')}` : a.creditFunc ? `${showAmount(a.creditFunc)} ${t('jr.cr')}` : ''}
                      </td>
                    )}
                    <td>
                      <button className="button secondary" type="button" disabled={form.lines.length <= 2}
                        onClick={() => onChange({ ...form, lines: form.lines.filter((l) => l.key !== line.key) })}>{t('jr.remove')}</button>
                    </td>
                  </tr>
                  {extraRow && (
                    <tr className="line-dims">
                      <td colSpan={columns}>
                        {parties && partyKinds.map((pk) => {
                          const field = pk === 'customer' ? 'customerId' : 'supplierId';
                          const list = (pk === 'customer' ? parties.customers : parties.suppliers)
                            .filter((p) => p.account_id === line.accountId && (p.is_active || p.id === line[field]));
                          return (
                            <label key={pk}>
                              <span>{t(`jr.${pk}`)}</span>
                              <select id={`je-line-${index + 1}-${pk}`} aria-label={`${t(`jr.${pk}`)} ${index + 1}`} value={line[field]}
                                onChange={(e) => setLine(line.key, { [field]: e.target.value })}>
                                <option value="">—</option>
                                {list.map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}{p.is_active ? '' : ` (${t('jr.inactiveParty')})`}</option>)}
                              </select>
                            </label>
                          );
                        })}
                        {tagKinds.map(({ kind, field }) => (
                          <label key={field}>
                            <span>{t(`jr.dim.${kind}`)}</span>
                            <select aria-label={`${t(`jr.dim.${kind}`)} ${index + 1}`} value={line.dimensions[field]}
                              onChange={(e) => setLine(line.key, { dimensions: { ...line.dimensions, [field]: e.target.value } })}>
                              <option value="">—</option>
                              {activeChoices(dimensions[kind] ?? [], line.dimensions[field]).map((i) => (
                                <option key={i.id} value={i.id}>{itemLabel(i, locale)}{i.isActive ? '' : ` (${t('jr.dim.retired')})`}</option>
                              ))}
                            </select>
                          </label>
                        ))}
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
            <tfoot>
              {foreign && (
                <tr>
                  <th colSpan={3}>{t('jr.totalLines', { currency: form.currency })}</th>
                  <th className="number">{showAmount(totals.foreignDebit)}</th>
                  <th className="number">{showAmount(totals.foreignCredit)}</th>
                  <th /><th />
                </tr>
              )}
              <tr>
                <th colSpan={foreign ? 3 : 2}>
                  {t('jr.totalIn', { currency })}{totals.difference !== BigInt(0) && (
                    <span className="warning-text">{t('jr.difference', { amount: showAmount(abs(totals.difference)) })}</span>
                  )}
                </th>
                {foreign
                  ? <><th /><th /><th className="number">{showAmount(totals.debit)} {t('jr.dr')} / {showAmount(totals.credit)} {t('jr.cr')}</th></>
                  : <><th className="number">{showAmount(totals.debit)}</th><th className="number">{showAmount(totals.credit)}</th></>}
                <th />
              </tr>
            </tfoot>
          </table>
        </div>
        <button className="button secondary" type="button" onClick={() => onChange({ ...form, lines: [...form.lines, emptyLine()] })}>{t('jr.addLine')}</button>
        {foreign && <p className="muted">{t('jr.foreignNote', { currency: form.currency, base: currency })}</p>}
      </div>
      <FormProblem problem={submitted && problem} form="je" />
      <div className="actions">
        <button className="button" type="submit" disabled={busy}>{saveLabel ?? t('jr.saveDraft')}</button>
        <button className="button secondary" type="button" onClick={onCancel}>{t('jr.cancel')}</button>
      </div>
    </form>
  );
}
