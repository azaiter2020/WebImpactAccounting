'use client';

import { FormEvent, useEffect, useState } from 'react';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import type { InvoiceDetail } from '../lib/ar-ap';
import { createWriteOff, listCreditLossRuns, writeOffAccounts, writeOffForm, writeOffRequest, type WriteOffForm as Form } from '../lib/credit-loss';
import { accountName, listAccounts, type Account } from '../lib/fx-revaluation';
import { localToday } from '../lib/periods';
import { FormDialog } from './FormDialog';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';

const newKey = () => globalThis.crypto.randomUUID();

/**
 * Drafts the write-off of a customer invoice that will not be collected: up to
 * what it has open, against the allowance for credit losses (the last run's
 * account to start with) or an expense account. Someone else posts it.
 */
export function WriteOffForm({ token, entityId, invoice, onSaved, onCancel }: {
  token: string;
  entityId: string;
  invoice: InvoiceDetail;
  onSaved: (creditNumber: string) => void;
  onCancel: () => void;
}) {
  const { locale, t } = useLocale();
  const [form, setForm] = useState<Form>(() => writeOffForm(localToday(new Date()), invoice.open, null));
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [key] = useState(newKey);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    listAccounts(token, entityId).then((list) => { if (current) setAccounts(list); }, () => undefined);
    // Against the allowance the last run used, unless one was chosen already.
    listCreditLossRuns(token, entityId).then(
      (runs) => { if (current && runs[0]) setForm((f) => (f.accountId ? f : { ...f, accountId: runs[0]!.allowanceAccount.id })); },
      () => undefined,
    );
    return () => { current = false; };
  }, [token, entityId]);

  async function save(event: FormEvent) {
    event.preventDefault();
    const request = writeOffRequest(form, invoice, key);
    if ('problem' in request) {
      setProblem(problemIn(request.problem === 'tooMuch' ? 'amount' : request.problem,
        t(`wo.problem.${request.problem}`, { open: formatAmount(invoice.open), currency: invoice.currency, date: invoice.invoiceDate })));
      return;
    }
    setProblem('');
    setBusy(true);
    try {
      const created = await createWriteOff(token, entityId, invoice.id, request.body);
      onSaved(created.creditNumber);
    } catch (e) {
      setProblem(errorText(e, t, t('fail.writeOff')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormDialog title={t('wo.new')} onClose={onCancel}>
      <form className="form write-off" onSubmit={(e) => void save(e)} noValidate>
        <p className="muted full-line">{t('wo.intro', { open: formatAmount(invoice.open), currency: invoice.currency })}</p>
        <div className="field">
          <label htmlFor="wo-date">{t('wo.date')}</label>
          <input id="wo-date" type="date" min={invoice.invoiceDate} value={form.writeOffDate} onChange={(e) => setForm({ ...form, writeOffDate: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="wo-amount">{t('wo.amount', { currency: invoice.currency })}</label>
          <input id="wo-amount" className="number" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="wo-account">{t('wo.account')}</label>
          <select id="wo-account" value={form.accountId} onChange={(e) => setForm({ ...form, accountId: e.target.value })}>
            <option value="">{t('ecl.choose')}</option>
            {writeOffAccounts(accounts, form.writeOffDate, form.accountId).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
          </select>
        </div>
        <div className="field full-line">
          <label htmlFor="wo-reason">{t('wo.reason')}</label>
          <textarea id="wo-reason" rows={2} maxLength={2000} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
        </div>
        <FormProblem problem={problem} form="wo" />
        <div className="actions full-line">
          <button className="button" type="submit" disabled={busy}>{t('wo.save')}</button>
          <button className="button secondary" type="button" onClick={onCancel}>{t('cn.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}
