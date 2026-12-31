'use client';

import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { ShieldAlert } from 'lucide-react';
import { errorText } from '../lib/api-error';
import { formatAmount, isNegativeAmount, isZeroAmount } from '../lib/amounts';
import { can, type Access } from '../lib/access';
import {
  LOSS_AGES, allowanceAccounts, creditLossForm, creditLossRequest, percentage, expenseAccounts, listCreditLossRuns, runCreditLoss,
  type CreditLossForm, type CreditLossRun,
} from '../lib/credit-loss';
import { accountName, listAccounts, type Account } from '../lib/fx-revaluation';
import { localToday } from '../lib/periods';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';

const newKey = () => globalThis.crypto.randomUUID();

/**
 * The allowance for expected credit losses on receivables: the runs so far and,
 * for those who may set it, a form taking a loss rate per age of receivable,
 * previewing the allowance the ageing needs and posting the change.
 */
export function CreditLossPanel({ token, entityId, access }: { token: string | null; entityId: string; access: Access | null }) {
  const { locale, t } = useLocale();
  const [runs, setRuns] = useState<CreditLossRun[] | null>(null);
  const [error, setError] = useState('');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [form, setForm] = useState<CreditLossForm | null>(null);
  const [key, setKey] = useState(newKey);
  const [preview, setPreview] = useState<CreditLossRun | null>(null);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const [posted, setPosted] = useState<CreditLossRun | null>(null);
  const canSet = can(access, 'manageCreditLoss');

  async function load() {
    try {
      setRuns(await listCreditLossRuns(token, entityId));
      setError('');
    } catch (e) {
      setError(errorText(e, t, t('fail.loadCreditLoss')));
    }
  }

  useEffect(() => {
    let current = true;
    listCreditLossRuns(token, entityId).then(
      (loaded) => { if (current) { setRuns(loaded); setError(''); } },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadCreditLoss'))); },
    );
    return () => { current = false; };
  }, [token, entityId, t]);

  async function open() {
    setForm(creditLossForm(localToday(new Date()), runs?.[0] ?? null));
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

  const change = (next: Partial<CreditLossForm>) => {
    setForm((f) => (f ? { ...f, ...next } : f));
    setPreview(null);
  };

  async function submit(e: FormEvent, dryRun: boolean) {
    e.preventDefault();
    if (!form) return;
    const request = creditLossRequest(form, key, dryRun);
    if ('problem' in request) {
      const wrong = request.problem === 'rate' ? `rate-${LOSS_AGES.find((a) => !percentage(form.rates[a]))}` : request.problem === 'same' ? 'expense' : request.problem;
      setProblem(problemIn(wrong, t(`ecl.problem.${request.problem}`)));
      return;
    }
    setProblem('');
    setBusy(true);
    try {
      const result = await runCreditLoss(token, entityId, request.body);
      if (dryRun) {
        setPreview(result);
      } else {
        setPosted(result);
        setForm(null);
        setPreview(null);
        await load();
      }
    } catch (err) {
      setProblem(errorText(err, t, dryRun ? t('fail.previewCreditLoss') : t('fail.setCreditLoss')));
    } finally {
      setBusy(false);
    }
  }

  const name = (a: { name: string; nameAr: string | null }) => (locale === 'ar' && a.nameAr ? a.nameAr : a.name);
  const money = (value: string) => <bdi dir="ltr">{formatAmount(value)}</bdi>;
  const adjustmentText = (run: CreditLossRun) => isZeroAmount(run.adjustment) ? t('ecl.noChange')
    : isNegativeAmount(run.adjustment) ? t('ecl.released', { amount: formatAmount(run.adjustment.replace('-', '')) }) : t('ecl.added', { amount: formatAmount(run.adjustment) });
  const date = form?.asOfDate ?? '';

  return (
    <section className="panel credit-loss">
      <div className="panel-head">
        <h2>{t('ecl.title')}</h2>
        {canSet && (
          <button className="button" type="button" onClick={() => void open()}>
            <ShieldAlert size={16} aria-hidden="true" /> {t('ecl.set')}
          </button>
        )}
      </div>
      <p className="muted">{t('ecl.intro')}</p>
      <ScreenMessage text={error} />
      {posted && (
        <p className="success" role="status">
          {t('ecl.posted', { date: posted.asOfDate, amount: formatAmount(posted.requiredAllowance) })} {adjustmentText(posted)}
          {posted.journalId && <> <Link href={`/journals?id=${encodeURIComponent(posted.journalId)}`}>{posted.journalNumber}</Link></>}
        </p>
      )}

      {form && (
        <FormDialog title={t('ecl.set')} onClose={() => { setForm(null); setPreview(null); setProblem(''); }}>
          <form className="form" onSubmit={(e) => void submit(e, true)} noValidate>
            <div className="field">
              <label htmlFor="ecl-date">{t('ecl.asOf')}</label>
              <input id="ecl-date" type="date" value={form.asOfDate} onChange={(e) => change({ asOfDate: e.target.value })} />
            </div>
            <fieldset className="full-line ecl-rates">
              <legend>{t('ecl.rates')}</legend>
              {LOSS_AGES.map((age) => (
                <div className="field" key={age}>
                  <label htmlFor={`ecl-rate-${age}`}>{t(`ecl.age.${age}`)}</label>
                  <input id={`ecl-rate-${age}`} type="number" min="0" max="100" step="any" inputMode="decimal" value={form.rates[age]}
                    onChange={(e) => change({ rates: { ...form.rates, [age]: e.target.value } })} />
                </div>
              ))}
            </fieldset>
            <div className="field">
              <label htmlFor="ecl-allowance">{t('ecl.allowanceAccount')}</label>
              <select id="ecl-allowance" value={form.allowanceAccountId} onChange={(e) => change({ allowanceAccountId: e.target.value })}>
                <option value="">{t('ecl.choose')}</option>
                {allowanceAccounts(accounts, date, form.allowanceAccountId).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ecl-expense">{t('ecl.expenseAccount')}</label>
              <select id="ecl-expense" value={form.expenseAccountId} onChange={(e) => change({ expenseAccountId: e.target.value })}>
                <option value="">{t('ecl.choose')}</option>
                {expenseAccounts(accounts, date, form.expenseAccountId).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
              </select>
            </div>
            <div className="field full-line">
              <label htmlFor="ecl-note">{t('ecl.note')}</label>
              <input id="ecl-note" value={form.note} maxLength={1000} onChange={(e) => change({ note: e.target.value })} />
            </div>
            <FormProblem problem={problem} form="ecl" />
            {preview && (
              <div className="full-line">
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr><th>{t('ecl.age')}</th><th className="number">{t('ecl.open')}</th><th className="number">{t('ecl.rate')}</th><th className="number">{t('ecl.allowance')}</th></tr>
                    </thead>
                    <tbody>
                      {LOSS_AGES.map((age) => (
                        <tr key={age}>
                          <td>{t(`ecl.age.${age}`)}</td>
                          <td className="number">{money(preview.open[age])}</td>
                          <td className="number"><bdi dir="ltr">{formatAmount(preview.rates[age], 2)}%</bdi></td>
                          <td className="number">{money(preview.allowance[age])}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr><th colSpan={3}>{t('ecl.required')}</th><th className="number">{money(preview.requiredAllowance)}</th></tr>
                      <tr><td colSpan={3}>{t('ecl.previous', { account: preview.allowanceAccount.code })}</td><td className="number">{money(preview.previousAllowance)}</td></tr>
                      <tr><th colSpan={3}>{t('ecl.adjustment')}</th><th className="number">{money(preview.adjustment)}</th></tr>
                    </tfoot>
                  </table>
                </div>
                <p className="muted">{adjustmentText(preview)}</p>
              </div>
            )}
            <div className="actions">
              <button className="button secondary" type="submit" disabled={busy}>{t('ecl.preview')}</button>
              <button className="button" type="button" disabled={busy || !preview} onClick={(e) => void submit(e, false)}>{t('ecl.post')}</button>
              <button className="button secondary" type="button" onClick={() => { setForm(null); setPreview(null); setProblem(''); }}>{t('ecl.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}

      {runs && (runs.length === 0 ? <p className="empty">{t('ecl.empty')}</p> : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('ecl.asOf')}</th><th>{t('ecl.allowanceAccount')}</th><th className="number">{t('ecl.required')}</th>
                <th className="number">{t('ecl.adjustment')}</th><th>{t('ecl.journal')}</th><th>{t('ecl.by')}</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id ?? r.asOfDate}>
                  <td>{r.asOfDate}</td>
                  <td><span className="account-code">{r.allowanceAccount.code}</span> {name(r.allowanceAccount)}</td>
                  <td className="number">{money(r.requiredAllowance)}</td>
                  <td className="number">{money(r.adjustment)}</td>
                  <td>{r.journalId ? <Link href={`/journals?id=${encodeURIComponent(r.journalId)}`}>{r.journalNumber}</Link> : t('ecl.noJournal')}</td>
                  <td>{r.createdBy ?? ''}{r.note && <div className="muted">{r.note}</div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </section>
  );
}
