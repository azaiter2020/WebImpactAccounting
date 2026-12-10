'use client';

import { FormEvent, useEffect, useState } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { SessionNotice } from '../../components/SessionNotice';
import { can } from '../../lib/access';
import {
  MissingRatesError, RATE_TYPES, accountLabel, describeJournalStatus, formatAmount, getPolicy, listAccounts, listRuns, periodLabel,
  policyForm, policyInput, policyProblem, revaluableAccounts, revaluablePeriods, runRevaluation, savePolicy, suggestPeriod,
  getRealizedAccounts, profitAndLossAccounts, realizedProblem, saveRealizedAccounts,
  type Account, type Policy, type PolicyForm, type RateType, type RealizedAccounts, type RealizedAccountsInput, type Run,
} from '../../lib/fx-revaluation';
import { listPeriods, localToday, type Period } from '../../lib/periods';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const newKey = () => globalThis.crypto?.randomUUID?.() ?? `fx-${Date.now()}-${Math.random().toString(36).slice(2)}`;

const RATE_TYPE_LABELS: Record<RateType, string> = {
  CLOSING: 'Closing rate',
  SPOT: 'Spot rate',
  AVERAGE: 'Average rate',
  AGREED: 'Agreed rate',
  HISTORICAL: 'Historical rate',
};

export default function FxRevaluationPage() {
  const { token, entityId, access } = useSession();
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

  useEffect(() => {
    if (!entityId) return;
    let current = true;
    getPolicy(token, entityId).then(
      (loaded) => { if (current) setPolicy(loaded); },
      (e: unknown) => { if (current) setError(message(e, 'Unable to load the FX revaluation policy')); },
    );
    listRuns(token, entityId).then(
      (loaded) => { if (current) setRuns(loaded); },
      (e: unknown) => { if (current) setError(message(e, 'Unable to load the revaluation runs')); },
    );
    listAccounts(token, entityId).then((loaded) => { if (current) setAccounts(loaded); }, () => { if (current) setAccounts([]); });
    listPeriods(token, entityId).then((loaded) => { if (current) setPeriods(loaded); }, () => { if (current) setPeriods([]); });
    return () => { current = false; };
  }, [entityId, token]);

  useEffect(() => {
    if (periods && !periodId) setPeriodId(suggestPeriod(periods, localToday(new Date())));
  }, [periods, periodId]);

  const periodName = (id: string) => {
    const found = periods?.find((p) => p.id === id);
    return found ? (found.name ?? `Period ${found.periodNumber}`) : id;
  };
  const openPeriods = periods ? revaluablePeriods(periods) : [];

  async function save(form: PolicyForm) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setPolicy(await savePolicy(token, entityId, policyInput(form)));
      setEditing(false);
      setNotice('Policy saved. The next revaluation uses it.');
    } catch (e) {
      setError(message(e, 'Unable to save the FX revaluation policy'));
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
        setNotice(
          `${outcome.created ? 'Revaluation drafted' : 'This revaluation was already drafted'} at ${run.revaluationDate}:`
          + ` gain ${formatAmount(run.totalGain)}, loss ${formatAmount(run.totalLoss)}. The journal is a draft: submit it for approval, then post it.`,
        );
        setRuns(await listRuns(token, entityId));
      }
    } catch (e) {
      // A refusal is final for this attempt: the next click is a new request.
      setRunKey(newKey());
      if (e instanceof MissingRatesError) setMissingRates(e.missingRates);
      setError(message(e, 'Unable to run the revaluation'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <Sidebar active="fx-revaluation" />
      <main className="main">
        <PageHeader screen="fx-revaluation" title="FX revaluation" subtitle="Revalue foreign-currency balances at period end, and set the accounts for realized and unrealized differences."
          actions={<a className="button secondary" href="/periods">Periods</a>} />

        <SessionNotice />
        {error && (
          <div className="error" role="alert">
            <p>{error}</p>
            {missingRates.length > 0 && (
              <>
                <ul>{missingRates.map((r) => <li key={r}>{r}</li>)}</ul>
                <p>Record the missing exchange rates, then run the revaluation again.</p>
              </>
            )}
          </div>
        )}
        {notice && <p className="success" role="status">{notice}</p>}

        <section className="panel">
          <h2>Policy</h2>
          {entityId && policy === undefined && !error && <p className="empty">Loading the policy…</p>}
          {policy === null && (
            <p className="empty">
              This entity has no FX revaluation policy, so nothing is revalued. The rate type, the rate source and the accounts
              {' '}to revalue are an accounting decision: record them here once they are signed off, with the reference of that approval.
            </p>
          )}
          {policy && !editing && <PolicySummary policy={policy} accounts={accounts ?? []} />}
          {allowed.policy && policy !== undefined && !editing && (
            <div className="actions">
              <button className="button secondary" type="button" disabled={!token || busy}
                onClick={() => { setError(''); setNotice(''); setEditing(true); }}>
                {policy ? 'Change the policy' : 'Record the approved policy'}
              </button>
            </div>
          )}
          {allowed.policy && editing && (
            accounts === null
              ? <p className="empty">Loading the accounts…</p>
              : <PolicyEditor policy={policy ?? null} accounts={accounts} busy={busy} onSave={(form) => void save(form)} onCancel={() => setEditing(false)} />
          )}
        </section>

        {allowed.revalue && policy && (
          <section className="panel">
            <h2>Revalue</h2>
            <p className="muted">
              Revalues the foreign-currency balances of the policy accounts at the {RATE_TYPE_LABELS[policy.rateType].toLowerCase()} on
              {' '}or before the period end, and drafts one journal against the unrealized gain and loss accounts. The journal still
              {' '}needs approval before it is posted. A run each night drafts the oldest ended open period on its own.
            </p>
            {periods && openPeriods.length === 0 && <p className="empty">No open or soft-closed period to revalue.</p>}
            {openPeriods.length > 0 && (
              <form className="inline-form" onSubmit={revalue}>
                <label htmlFor="fx-period">Period</label>
                <select id="fx-period" required value={periodId} onChange={(e) => { setPeriodId(e.target.value); setRunKey(newKey()); }}>
                  {openPeriods.map((p) => <option key={p.id} value={p.id}>{periodLabel(p)}</option>)}
                </select>
                <button className="button" type="submit" disabled={!token || busy || !periodId}>Run the revaluation</button>
              </form>
            )}
          </section>
        )}

        <RealizedFxPanel token={token} entityId={entityId} accounts={accounts} canEdit={allowed.policy} />

        <section className="panel">
          <h2>Runs</h2>
          {entityId && runs && runs.length === 0 && <p className="empty">No revaluation has been run yet.</p>}
          {runs && runs.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Date</th><th>Period</th><th>Rates</th><th>Gain</th><th>Loss</th><th>Journal</th><th aria-label="Lines" /></tr>
                </thead>
                <tbody>
                  {runs.map((run) => (
                      <tr key={run.id}>
                        <td>{run.revaluationDate}</td>
                        <td>{periodName(run.periodId)}</td>
                        <td>
                          {RATE_TYPE_LABELS[run.rateType as RateType] ?? run.rateType}
                          {run.rateSource && `, ${run.rateSource}`}
                          {run.officialRatesOnly && ', official only'}
                        </td>
                        <td>{formatAmount(run.totalGain)}</td>
                        <td>{formatAmount(run.totalLoss)}</td>
                        <td>
                          {run.journalId
                            ? <a href={`/journals?id=${encodeURIComponent(run.journalId)}`}>{describeJournalStatus(run.journalStatus)}</a>
                            : describeJournalStatus(run.journalStatus)}
                        </td>
                        <td>
                          <details>
                            <summary>{run.lines.length} line(s)</summary>
                            <RunLines run={run} accounts={accounts ?? []} />
                          </details>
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
  return (
    <dl className="facts">
      <dt>Rates</dt>
      <dd>
        {RATE_TYPE_LABELS[policy.rateType]}{policy.rateSource ? ` from ${policy.rateSource}` : ', any source'}
        {policy.officialRatesOnly && ', official rates only'}
      </dd>
      <dt>Unrealized gain</dt><dd>{accountLabel(accounts, policy.unrealizedGainAccountId)}</dd>
      <dt>Unrealized loss</dt><dd>{accountLabel(accounts, policy.unrealizedLossAccountId)}</dd>
      <dt>Revalued accounts</dt>
      <dd>
        {policy.accountIds.length === 0
          ? 'None: add the monetary asset and liability accounts to revalue'
          : policy.accountIds.map((id) => accountLabel(accounts, id)).join(', ')}
      </dd>
      <dt>Approved in</dt><dd>{policy.approvalReference}</dd>
      <dt>Recorded</dt><dd>{policy.updatedAt.slice(0, 10)}</dd>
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
  const [form, setForm] = useState<PolicyForm>(() => policyForm(policy));
  const [submitted, setSubmitted] = useState(false);
  const problem = policyProblem(form);
  const candidates = revaluableAccounts(accounts);
  const set = <K extends keyof PolicyForm>(field: K, value: PolicyForm[K]) => setForm((f) => ({ ...f, [field]: value }));
  const toggle = (id: string, on: boolean) =>
    set('accountIds', on ? [...form.accountIds, id] : form.accountIds.filter((a) => a !== id));

  if (accounts.length === 0) {
    return (
      <div className="inline-form">
        <span>No accounts to choose from: this entity has no active accounts, or you cannot read its chart of accounts.</span>
        <button className="button secondary" type="button" onClick={onCancel}>Close</button>
      </div>
    );
  }

  return (
    <form className="form" onSubmit={(event) => { event.preventDefault(); setSubmitted(true); if (!problem) onSave(form); }}>
      <div className="field">
        <label htmlFor="fx-rate-type">Rate type</label>
        <select id="fx-rate-type" value={form.rateType} onChange={(e) => set('rateType', e.target.value as RateType)}>
          {RATE_TYPES.map((t) => <option key={t} value={t}>{RATE_TYPE_LABELS[t]}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="fx-rate-source">Rate source</label>
        <input id="fx-rate-source" maxLength={50} placeholder="Any source" value={form.rateSource}
          onChange={(e) => set('rateSource', e.target.value)} />
      </div>
      <fieldset className="field full choice">
        <legend>Rates</legend>
        <label>
          <input type="checkbox" checked={form.officialRatesOnly} onChange={(e) => set('officialRatesOnly', e.target.checked)} />
          {' '}Use official rates only
        </label>
      </fieldset>
      <div className="field">
        <label htmlFor="fx-gain">Unrealized gain account</label>
        <select id="fx-gain" required value={form.unrealizedGainAccountId} onChange={(e) => set('unrealizedGainAccountId', e.target.value)}>
          <option value="">Choose an account</option>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameEn}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="fx-loss">Unrealized loss account</label>
        <select id="fx-loss" required value={form.unrealizedLossAccountId} onChange={(e) => set('unrealizedLossAccountId', e.target.value)}>
          <option value="">Choose an account</option>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameEn}</option>)}
        </select>
      </div>
      <fieldset className="field full">
        <legend>Accounts to revalue (monetary assets and liabilities)</legend>
        {candidates.length === 0
          ? <p className="empty">This entity has no active asset or liability account.</p>
          : (
            <div className="account-checklist">
              {candidates.map((a) => (
                <label key={a.id}>
                  <input type="checkbox" checked={form.accountIds.includes(a.id)}
                    disabled={a.id === form.unrealizedGainAccountId || a.id === form.unrealizedLossAccountId}
                    onChange={(e) => toggle(a.id, e.target.checked)} />
                  {' '}{a.code} {a.nameEn} <span className="muted">{a.accountType === 'ASSET' ? 'asset' : 'liability'}</span>
                </label>
              ))}
            </div>
          )}
        <p className="muted">{form.accountIds.length} selected. Leave out non-monetary items such as inventory, prepayments and fixed assets.</p>
      </fieldset>
      <div className="field full">
        <label htmlFor="fx-approval">Approval reference</label>
        <input id="fx-approval" required maxLength={500} placeholder="e.g. CFO memo 2026-14, board minutes of 3 December"
          value={form.approvalReference} onChange={(e) => set('approvalReference', e.target.value)} />
      </div>
      {submitted && problem && <p className="error full-line">{problem}</p>}
      <div className="actions">
        <button className="button" type="submit" disabled={busy}>Save the policy</button>
        <button className="button secondary" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function RunLines({ run, accounts }: { run: Run; accounts: Account[] }) {
  if (run.lines.length === 0) return <p className="empty">No lines.</p>;
  return (
    <table>
      <thead>
        <tr><th>Account</th><th>Currency</th><th>Balance</th><th>Carrying</th><th>Rate</th><th>Revalued</th><th>Difference</th></tr>
      </thead>
      <tbody>
        {run.lines.map((line) => (
          <tr key={`${line.accountId}-${line.currency}`}>
            <td>{accountLabel(accounts, line.accountId)}</td>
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

  useEffect(() => {
    if (!entityId) return;
    let current = true;
    getRealizedAccounts(token, entityId).then(
      (loaded) => { if (current) { setSaved(loaded); setForm(loaded ?? { gainAccountId: '', lossAccountId: '' }); } },
      (e: unknown) => { if (current) setError(message(e, 'Unable to load the realized FX accounts')); },
    );
    return () => { current = false; };
  }, [token, entityId]);

  const problem = realizedProblem(form);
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
      setError(message(e, 'Unable to save the realized FX accounts'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <h2>Realized gains and losses</h2>
      <p className="muted">
        When a customer receipt or supplier payment settles an invoice at a different exchange rate than the invoice&apos;s, the
        {' '}difference is a realized gain or loss, posted here. Until these accounts are set, such a settlement is refused.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {saved === undefined && !error && <p className="empty">Loading…</p>}
      {saved === null && !editing && <p className="empty">No realized FX accounts are set for this entity.</p>}
      {saved && !editing && (
        <dl className="facts">
          <dt>Realized gain</dt><dd>{accountLabel(accounts ?? [], saved.gainAccountId)}</dd>
          <dt>Realized loss</dt><dd>{accountLabel(accounts ?? [], saved.lossAccountId)}</dd>
        </dl>
      )}
      {canEdit && saved !== undefined && !editing && (
        <div className="actions">
          <button className="button secondary" type="button" onClick={() => { setForm(saved ?? { gainAccountId: '', lossAccountId: '' }); setEditing(true); }}>
            {saved ? 'Change the accounts' : 'Set the accounts'}
          </button>
        </div>
      )}
      {editing && (
        <form className="form" onSubmit={(e) => void save(e)}>
          <div className="field">
            <label htmlFor="fx-realized-gain">Realized gain account</label>
            <select id="fx-realized-gain" required value={form.gainAccountId} onChange={(e) => setForm({ ...form, gainAccountId: e.target.value })}>
              <option value="">Choose an account</option>
              {candidates.map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameEn}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="fx-realized-loss">Realized loss account</label>
            <select id="fx-realized-loss" required value={form.lossAccountId} onChange={(e) => setForm({ ...form, lossAccountId: e.target.value })}>
              <option value="">Choose an account</option>
              {candidates.map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameEn}</option>)}
            </select>
          </div>
          {accounts !== null && candidates.length === 0 && <p className="error full-line">This entity has no active revenue or expense accounts to choose.</p>}
          {submitted && problem && <p className="error full-line">{problem}</p>}
          <div className="actions">
            <button className="button" type="submit" disabled={busy}>Save</button>
            <button className="button secondary" type="button" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}
