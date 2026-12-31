'use client';

import { errorText } from '../../lib/api-error';
import Link from 'next/link';
import { Printer } from 'lucide-react';
import { fxRunPrintHref } from '../../lib/fx-run-print';
import { FormEvent, useEffect, useState } from 'react';
import { FormDialog } from '../../components/FormDialog';
import { ScreenMessage } from '../../components/ScreenMessage';
import { LoadProblem } from '../../components/LoadProblem';
import { AppLink } from '../../components/AppLink';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { SessionNotice } from '../../components/SessionNotice';
import { can } from '../../lib/access';
import {
  MissingRatesError, RATE_TYPES, accountLabel, postableAccounts, accountName, describeJournalStatus, rateTypeLabel, formatAmount, getPolicy, listAccounts, listRuns, periodLabel,
  policyForm, policyInput, policyProblem, revaluableAccounts, revaluablePeriods, runRevaluation, savePolicy, suggestPeriod,
  getRealizedAccounts, profitAndLossAccounts, realizedProblem, saveRealizedAccounts,
  type Account, type Policy, type PolicyForm, type RateType, type RealizedAccounts, type RealizedAccountsInput, type Run,
} from '../../lib/fx-revaluation';
import { listPeriods, localToday, periodLabel as periodTitle, type Period } from '../../lib/periods';
import { useLoads } from '../../lib/use-loads';
import { FormProblem } from '../../components/FormProblem';

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `fx-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export default function FxRevaluationPage() {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  // What the user's current permissions allow (all while unknown; the API decides anyway).
  const allowed = { policy: can(access, 'fxPolicy'), revalue: can(access, 'fxRevalue') };
  // undefined: loading; null: no policy recorded.
  const [policy, setPolicy] = useState<Policy | null | undefined>(undefined);
  const [runs, setRuns] = useState<Run[] | null>(null);
  // Accounts and periods only label things here: a user who cannot read them still sees the runs.
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [periods, setPeriods] = useState<Period[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [missingRates, setMissingRates] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [periodId, setPeriodId] = useState('');
  // One key per run attempt: retrying after a lost reply returns the same run, not a second journal.
  const [runKey, setRunKey] = useState(newKey);

  const loads = useLoads();
  const { watch } = loads;

  useEffect(() => {
    if (!entityId) return;
    let current = true;
    getPolicy(token, entityId).then(
      (loaded) => { if (current) setPolicy(loaded); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fx.loadPolicyFailed'))); },
    );
    listRuns(token, entityId).then(
      (loaded) => { if (current) setRuns(loaded); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fx.loadRunsFailed'))); },
    );
    watch('listAccounts', listAccounts(token, entityId).then((loaded) => { if (current) setAccounts(loaded); }, (e: unknown) => { if (current) setAccounts([]); throw e; }));
    watch('listPeriods', listPeriods(token, entityId).then((loaded) => { if (current) setPeriods(loaded); }, (e: unknown) => { if (current) setPeriods([]); throw e; }));
    return () => { current = false; };
  }, [entityId, token, t, watch]);

  useEffect(() => {
    if (periods && !periodId) setPeriodId(suggestPeriod(periods, localToday(new Date())));
  }, [periods, periodId]);

  const periodName = (id: string) => {
    const found = periods?.find((p) => p.id === id);
    return found ? periodTitle(found, locale) : id;
  };
  const openPeriods = periods ? revaluablePeriods(periods) : [];

  async function save(form: PolicyForm) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setPolicy(await savePolicy(token, entityId, policyInput(form)));
      setEditing(false);
      setNotice(t('fx.saved'));
    } catch (e) {
      setError(errorText(e, t, t('fx.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function revalue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!periodId) return;
    setBusy(true);
    setError('');
    setNotice('');
    setMissingRates([]);
    try {
      const outcome = await runRevaluation(token, entityId, periodId, runKey);
      setRunKey(newKey());
      if (outcome.kind === 'nothing') {
        setNotice(outcome.message);
      } else {
        const { run } = outcome;
        setNotice(t(outcome.created ? 'fx.drafted' : 'fx.alreadyDrafted', {
          date: run.revaluationDate, gain: formatAmount(run.totalGain), loss: formatAmount(run.totalLoss),
        }));
        setRuns(await listRuns(token, entityId));
      }
    } catch (e) {
      // The key stays: if the run was made but the reply was lost, trying again finds it.
      if (e instanceof MissingRatesError) setMissingRates(e.missingRates);
      setError(errorText(e, t, t('fx.runFailed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <Sidebar active="fx-revaluation" />
      <main className="main">
        <PageHeader screen="fx-revaluation" title="FX revaluation"
          actions={<AppLink className="button secondary" href="/periods">{t('fx.periods')}</AppLink>} />

        <LoadProblem loads={loads} />
        <SessionNotice />
        {error && (
          <div className="error" role="alert">
            <p>{error}</p>
            {missingRates.length > 0 && (
              <>
                <ul>{missingRates.map((r) => <li key={r}>{r}</li>)}</ul>
                <p>{t('fx.missingAfter')}</p>
              </>
            )}
          </div>
        )}
        <ScreenMessage ok text={notice} />

        <section className="panel">
          <h2>{t('fx.policy')}</h2>
          {entityId && policy === undefined && !error && <p className="empty">{t('fx.loadingPolicy')}</p>}
          {policy === null && (
            <p className="empty">{t('fx.noPolicy')}</p>
          )}
          {policy && <PolicySummary policy={policy} accounts={accounts ?? []} />}
          {allowed.policy && policy !== undefined && (
            <div className="actions">
              <button className="button secondary" type="button" disabled={!token || busy}
                onClick={() => { setError(''); setNotice(''); setEditing(true); }}>
                {policy ? t('fx.changePolicy') : t('fx.recordPolicy')}
              </button>
            </div>
          )}
          {allowed.policy && editing && (
            accounts === null
              ? <p className="empty">{t('fx.loadingAccounts')}</p>
              : <PolicyEditor policy={policy ?? null} accounts={accounts} busy={busy} onSave={(form) => void save(form)} onCancel={() => setEditing(false)} />
          )}
        </section>

        {allowed.revalue && policy && (
          <section className="panel">
            <h2>{t('fx.revalue')}</h2>
            <p className="muted">
              {t('fx.revalueIntro', { rate: locale === 'en' ? rateTypeLabel(policy.rateType).toLowerCase() : rateTypeLabel(policy.rateType, locale) })}
            </p>
            {periods && openPeriods.length === 0 && <p className="empty">{t('fx.noOpenPeriod')}</p>}
            {openPeriods.length > 0 && (
              <form className="inline-form" onSubmit={revalue}>
                <label htmlFor="fx-period">{t('fx.period')}</label>
                <select id="fx-period" required value={periodId} onChange={(e) => { setPeriodId(e.target.value); setRunKey(newKey()); }}>
                  {openPeriods.map((p) => <option key={p.id} value={p.id}>{periodLabel(p, locale)}</option>)}
                </select>
                <button className="button" type="submit" disabled={!token || busy || !periodId}>{t('fx.run')}</button>
              </form>
            )}
          </section>
        )}

        <RealizedFxPanel token={token} entityId={entityId} accounts={accounts} canEdit={allowed.policy} />

        <section className="panel">
          <h2>{t('fx.runs')}</h2>
          {entityId && runs && runs.length === 0 && <p className="empty">{t('fx.noRuns')}</p>}
          {runs && runs.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>{t('fx.col.date')}</th><th>{t('fx.period')}</th><th>{t('fx.col.rates')}</th><th>{t('fx.col.gain')}</th><th>{t('fx.col.loss')}</th><th>{t('fx.col.journal')}</th><th aria-label={t('fx.col.lines')} /></tr>
                </thead>
                <tbody>
                  {runs.map((run) => (
                      <tr key={run.id}>
                        <td className="date-range">{run.revaluationDate}</td>
                        <td>{periodName(run.periodId)}</td>
                        <td>
                          {[rateTypeLabel(run.rateType, locale), run.rateSource, run.officialRatesOnly && t('fx.officialOnly')].filter(Boolean).join(t('per.sep'))}
                        </td>
                        <td>{formatAmount(run.totalGain)}</td>
                        <td>{formatAmount(run.totalLoss)}</td>
                        <td>
                          {run.journalId
                            ? <AppLink href={`/journals?id=${encodeURIComponent(run.journalId)}`}>{describeJournalStatus(run.journalStatus, locale)}</AppLink>
                            : describeJournalStatus(run.journalStatus, locale)}
                        </td>
                        <td>
                          <details>
                            <summary>{t(run.lines.length === 1 ? 'fx.linesOne' : 'fx.linesMany', { n: run.lines.length })}</summary>
                            <RunLines run={run} accounts={accounts ?? []} />
                          </details>
                          <Link className="icon-button" href={fxRunPrintHref(run.id)} aria-label={t('fxprint.printOf', { date: run.revaluationDate })} title={t('fxprint.printOf', { date: run.revaluationDate })}>
                            <Printer size={16} aria-hidden="true" />
                          </Link>
                        </td>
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

function PolicySummary({ policy, accounts }: { policy: Policy; accounts: Account[] }) {
  const { locale, t } = useLocale();
  const rate = rateTypeLabel(policy.rateType, locale);
  return (
    <dl className="facts">
      <dt>{t('fx.col.rates')}</dt>
      <dd>
        {policy.rateSource ? t('fx.rateFrom', { rate, source: policy.rateSource }) : t('fx.rateAny', { rate })}
        {policy.officialRatesOnly && `${t('per.sep')}${t('fx.officialRates')}`}
      </dd>
      <dt>{t('fx.gainUnrealized')}</dt><dd>{accountLabel(accounts, policy.unrealizedGainAccountId, locale)}</dd>
      <dt>{t('fx.lossUnrealized')}</dt><dd>{accountLabel(accounts, policy.unrealizedLossAccountId, locale)}</dd>
      <dt>{t('fx.revalued')}</dt>
      <dd>
        {policy.accountIds.length === 0
          ? t('fx.noneRevalued')
          : policy.accountIds.map((id) => accountLabel(accounts, id, locale)).join(t('per.sep'))}
      </dd>
      <dt>{t('fx.approvedIn')}</dt><dd>{policy.approvalReference}</dd>
      <dt>{t('fx.recorded')}</dt><dd>{policy.updatedAt.slice(0, 10)}</dd>
    </dl>
  );
}

function PolicyEditor({ policy, accounts, busy, onSave, onCancel }: {
  policy: Policy | null;
  accounts: Account[];
  busy: boolean;
  onSave: (form: PolicyForm) => void;
  onCancel: () => void;
}) {
  const { locale, t } = useLocale();
  const [form, setForm] = useState<PolicyForm>(() => policyForm(policy));
  const [submitted, setSubmitted] = useState(false);
  const problem = policyProblem(form, locale);
  const candidates = revaluableAccounts(accounts);
  const set = <K extends keyof PolicyForm>(field: K, value: PolicyForm[K]) => setForm((f) => ({ ...f, [field]: value }));
  const toggle = (id: string, on: boolean) =>
    set('accountIds', on ? [...form.accountIds, id] : form.accountIds.filter((a) => a !== id));

  if (accounts.length === 0) {
    return (
      <div className="inline-form">
        <span>{t('fx.noAccounts')}</span>
        <button className="button secondary" type="button" onClick={onCancel}>{t('fx.close')}</button>
      </div>
    );
  }

  return (
    <FormDialog title={policy ? t('fx.changePolicy') : t('fx.recordPolicy')} onClose={onCancel}>
      <form className="form" onSubmit={(event) => { event.preventDefault(); setSubmitted(true); if (!problem) onSave(form); }}>
        <div className="field">
          <label htmlFor="fx-rate-type">{t('fx.rateType')}</label>
          <select id="fx-rate-type" value={form.rateType} onChange={(e) => set('rateType', e.target.value as RateType)}>
            {RATE_TYPES.map((type) => <option key={type} value={type}>{rateTypeLabel(type, locale)}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="fx-rate-source">{t('fx.rateSource')}</label>
          <input id="fx-rate-source" maxLength={50} placeholder={t('fx.anySource')} value={form.rateSource}
            onChange={(e) => set('rateSource', e.target.value)} />
        </div>
        <fieldset className="field full choice">
          <legend>{t('fx.col.rates')}</legend>
          <label>
            <input type="checkbox" checked={form.officialRatesOnly} onChange={(e) => set('officialRatesOnly', e.target.checked)} />
            {' '}{t('fx.officialOnlyCheck')}
          </label>
        </fieldset>
        <div className="field">
          <label htmlFor="fx-gain">{t('fx.gainAccount')}</label>
          <select id="fx-gain" required value={form.unrealizedGainAccountId} onChange={(e) => set('unrealizedGainAccountId', e.target.value)}>
            <option value="">{t('fx.chooseAccount')}</option>
            {postableAccounts(accounts, undefined, form.unrealizedGainAccountId).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="fx-loss">{t('fx.lossAccount')}</label>
          <select id="fx-loss" required value={form.unrealizedLossAccountId} onChange={(e) => set('unrealizedLossAccountId', e.target.value)}>
            <option value="">{t('fx.chooseAccount')}</option>
            {postableAccounts(accounts, undefined, form.unrealizedLossAccountId).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
          </select>
        </div>
        <fieldset className="field full">
          <legend>{t('fx.toRevalue')}</legend>
          {candidates.length === 0
            ? <p className="empty">{t('fx.noCandidates')}</p>
            : (
              <div className="account-checklist">
                {candidates.map((a) => (
                  <label key={a.id}>
                    <input type="checkbox" checked={form.accountIds.includes(a.id)}
                      disabled={a.id === form.unrealizedGainAccountId || a.id === form.unrealizedLossAccountId}
                      onChange={(e) => toggle(a.id, e.target.checked)} />
                    {' '}{accountName(a, locale)} <span className="muted">{a.accountType === 'ASSET' ? t('fx.asset') : t('fx.liability')}</span>
                  </label>
                ))}
              </div>
            )}
          <p className="muted">{t('fx.selected', { n: form.accountIds.length })}</p>
        </fieldset>
        <div className="field full">
          <label htmlFor="fx-approval">{t('fx.approvalRef')}</label>
          <input id="fx-approval" required maxLength={500} placeholder={t('fx.approvalPlaceholder')}
            value={form.approvalReference} onChange={(e) => set('approvalReference', e.target.value)} />
        </div>
        <FormProblem problem={submitted && problem} form="fx" />
        <div className="actions">
          <button className="button" type="submit" disabled={busy}>{t('fx.savePolicy')}</button>
          <button className="button secondary" type="button" onClick={onCancel}>{t('fx.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}

function RunLines({ run, accounts }: { run: Run; accounts: Account[] }) {
  const { locale, t } = useLocale();
  if (run.lines.length === 0) return <p className="empty">{t('fx.noLines')}</p>;
  return (
    <table>
      <thead>
        <tr><th>{t('fx.l.account')}</th><th>{t('fx.l.currency')}</th><th>{t('fx.l.balance')}</th><th>{t('fx.l.carrying')}</th><th>{t('fx.l.rate')}</th><th>{t('fx.l.revalued')}</th><th>{t('fx.l.difference')}</th></tr>
      </thead>
      <tbody>
        {run.lines.map((line) => (
          <tr key={`${line.accountId}-${line.currency}`}>
            <td>{accountLabel(accounts, line.accountId, locale)}</td>
            <td>{line.currency}</td>
            <td>{formatAmount(line.balanceTxn)}</td>
            <td>{formatAmount(line.carryingFunc)}</td>
            <td>{line.rate}</td>
            <td>{formatAmount(line.revaluedFunc)}</td>
            <td>{formatAmount(line.difference)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Where realized FX gains and losses go when a receipt or payment settles an invoice at another rate. */
function RealizedFxPanel({ token, entityId, accounts, canEdit }: { token: string; entityId: string; accounts: Account[] | null; canEdit: boolean }) {
  // undefined: loading; null: none set.
  const [saved, setSaved] = useState<RealizedAccounts | null | undefined>(undefined);
  const [form, setForm] = useState<RealizedAccountsInput>({ gainAccountId: '', lossAccountId: '' });
  const [editing, setEditing] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { locale, t } = useLocale();

  useEffect(() => {
    if (!entityId) return;
    let current = true;
    getRealizedAccounts(token, entityId).then(
      (loaded) => { if (current) { setSaved(loaded); setForm(loaded ?? { gainAccountId: '', lossAccountId: '' }); } },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fx.r.loadFailed'))); },
    );
    return () => { current = false; };
  }, [token, entityId, t]);

  const problem = realizedProblem(form, locale);
  const candidates = profitAndLossAccounts(accounts ?? []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitted(true);
    if (problem) return;
    setBusy(true);
    setError('');
    try {
      setSaved(await saveRealizedAccounts(token, entityId, { gainAccountId: form.gainAccountId, lossAccountId: form.lossAccountId }));
      setEditing(false);
      setSubmitted(false);
    } catch (e) {
      setError(errorText(e, t, t('fx.r.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <h2>{t('fx.r.title')}</h2>
      <p className="muted">{t('fx.r.intro')}</p>
      <ScreenMessage text={error} />
      {saved === undefined && !error && <p className="empty">{t('fx.r.loading')}</p>}
      {saved === null && <p className="empty">{t('fx.r.none')}</p>}
      {saved && (
        <dl className="facts">
          <dt>{t('fx.r.gain')}</dt><dd>{accountLabel(accounts ?? [], saved.gainAccountId, locale)}</dd>
          <dt>{t('fx.r.loss')}</dt><dd>{accountLabel(accounts ?? [], saved.lossAccountId, locale)}</dd>
        </dl>
      )}
      {canEdit && saved !== undefined && (
        <div className="actions">
          <button className="button secondary" type="button" onClick={() => { setForm(saved ?? { gainAccountId: '', lossAccountId: '' }); setEditing(true); }}>
            {saved ? t('fx.r.change') : t('fx.r.set')}
          </button>
        </div>
      )}
      {editing && (
        <FormDialog title={saved ? t('fx.r.change') : t('fx.r.set')} onClose={() => setEditing(false)}>
          <form className="form" onSubmit={(e) => void save(e)}>
            <div className="field">
              <label htmlFor="fx-realized-gain">{t('fx.r.gainAccount')}</label>
              <select id="fx-realized-gain" required value={form.gainAccountId} onChange={(e) => setForm({ ...form, gainAccountId: e.target.value })}>
                <option value="">{t('fx.chooseAccount')}</option>
                {candidates.map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="fx-realized-loss">{t('fx.r.lossAccount')}</label>
              <select id="fx-realized-loss" required value={form.lossAccountId} onChange={(e) => setForm({ ...form, lossAccountId: e.target.value })}>
                <option value="">{t('fx.chooseAccount')}</option>
                {candidates.map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
              </select>
            </div>
            {accounts !== null && candidates.length === 0 && <p className="error full-line">{t('fx.r.noCandidates')}</p>}
            <FormProblem problem={submitted && problem} form="fx-realized" />
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('fx.r.save')}</button>
              <button className="button secondary" type="button" onClick={() => setEditing(false)}>{t('fx.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
    </section>
  );
}
