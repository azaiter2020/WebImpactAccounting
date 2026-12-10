'use client';

import { FormEvent, Fragment, useEffect, useState } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { can } from '../../lib/access';
import { SessionNotice } from '../../components/SessionNotice';
import {
  ENDING_SOON_DAYS, defaultEndDate, describeEngagement, displayName, eligibleMembers, endEngagement, endingSoon, engage,
  engagementEndProblem, latestEngagementEnd, listEngagements, listMembers, sortEngagements, type Engagement, type Member,
} from '../../lib/external-auditors';
import { localToday } from '../../lib/periods';

type Row = { userId: string; kind: 'renew' | 'confirm-end' };

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

export default function ExternalAuditorsPage() {
  const { token, access } = useSession();
  // Engaging, renewing and ending need identity.role.assign; others only see the list.
  const mayEngage = can(access, 'engageAuditor');
  const today = localToday(new Date());
  const [engagements, setEngagements] = useState<Engagement[] | null>(null);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [row, setRow] = useState<Row | null>(null);
  const [form, setForm] = useState({ userId: '', endDate: defaultEndDate(today) });

  async function reload() {
    const [loaded, people] = await Promise.all([listEngagements(token), listMembers(token)]);
    setEngagements(loaded);
    setMembers(people);
  }

  useEffect(() => {
    if (!token) return;
    let current = true;
    Promise.all([listEngagements(token), listMembers(token)]).then(
      ([loaded, people]) => { if (current) { setEngagements(loaded); setMembers(people); } },
      (e: unknown) => { if (current) setError(message(e, 'Unable to load external auditors')); },
    );
    return () => { current = false; };
  }, [token]);

  const eligible = members && engagements ? eligibleMembers(members, engagements) : [];
  const withRoles = members ? members.filter((m) => m.status === 'ACTIVE' && m.roles.length > 0).length : 0;
  const formProblem = form.userId ? engagementEndProblem(form.endDate, today) : null;

  async function run(work: () => Promise<string>, fallback: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setNotice(await work());
      setRow(null);
      await reload();
    } catch (e) {
      setError(message(e, fallback));
    } finally {
      setBusy(false);
    }
  }

  function submitNew(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.userId || formProblem) return;
    void run(async () => {
      const created = await engage(token, form.userId, form.endDate);
      setForm({ userId: '', endDate: defaultEndDate(today) });
      return `${displayName(created.user)} is the external auditor through ${created.endDate}.`;
    }, 'Unable to engage the external auditor');
  }

  function submitRenew(engagement: Engagement, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const endDate = String(new FormData(event.currentTarget).get('endDate') ?? '');
    const problem = engagementEndProblem(endDate, today);
    if (problem) { setError(problem); return; }
    void run(async () => {
      const renewed = await engage(token, engagement.user.id, endDate);
      return `${displayName(renewed.user)} is the external auditor through ${renewed.endDate}.`;
    }, 'Unable to renew the engagement');
  }

  function end(engagement: Engagement) {
    void run(async () => {
      await endEngagement(token, engagement.user.id);
      return `${displayName(engagement.user)} is no longer an external auditor. Their access ended now.`;
    }, 'Unable to end the engagement');
  }

  const open = (userId: string, kind: Row['kind']) => { setError(''); setNotice(''); setRow({ userId, kind }); };

  return (
    <div className="shell">
      <Sidebar active="external-auditors" />
      <main className="main">
        <PageHeader screen="external-auditors" title="External auditors" subtitle="Time-limited, read-only access for the company's auditors, who also approve unlocking periods."
          actions={<a className="button secondary" href="/periods">Periods</a>} />

        <SessionNotice needsEntity={false} />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {mayEngage && <section className="panel">
          <h2>Engage an external auditor</h2>
          <p className="explain">
            An external auditor can read the books and export audit evidence. Together with the CFO, they approve unlocking a
            locked period. Each engagement ends on a date at most a year ahead; renew it to extend. To stay independent, an
            external auditor holds no other role in this company.
          </p>
          <form className="form" onSubmit={submitNew}>
            <div className="field">
              <label htmlFor="ea-user">Member</label>
              <select id="ea-user" required value={form.userId} disabled={!members || eligible.length === 0}
                onChange={(e) => setForm((f) => ({ ...f, userId: e.target.value }))}>
                <option value="">{members && eligible.length === 0 ? 'No member can be engaged' : 'Choose a member'}</option>
                {eligible.map((m) => <option key={m.id} value={m.id}>{displayName(m)} ({m.email})</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ea-end">Last day of access</label>
              <input id="ea-end" type="date" required min={today} max={latestEngagementEnd(today)} value={form.endDate}
                onChange={(e) => setForm((f) => ({ ...f, endDate: e.target.value }))} />
            </div>
            <div className="field full" aria-live="polite">
              {formProblem && <p className="error">{formProblem}</p>}
              {members && (
                <p className="muted">
                  Only active members with no role are listed.
                  {withRoles > 0 && ` ${withRoles} member(s) hold roles and must give them up first.`}
                  {' '}Invite the auditor as a user without roles if they are not a member yet.
                </p>
              )}
            </div>
            <div className="actions">
              <button className="button" type="submit" disabled={!token || busy || !form.userId || Boolean(formProblem)}>Engage</button>
            </div>
          </form>
        </section>}

        <section className="panel">
          <h2>Engagements</h2>
          {engagements && engagements.length === 0 && <p className="empty">No external auditor has been engaged.</p>}
          {engagements && engagements.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Auditor</th><th>Access</th><th>Engaged by</th><th aria-label="Actions" /></tr></thead>
                <tbody>
                  {sortEngagements(engagements).map((e) => (
                    <Fragment key={e.user.id}>
                      <tr className={e.active ? undefined : 'muted'}>
                        <td><strong>{displayName(e.user)}</strong><br /><span className="muted">{e.user.email}</span></td>
                        <td>
                          Through {e.endDate}: {describeEngagement(e, today)}
                          {endingSoon(e, today) && <span className="status warning" title={`Ends within ${ENDING_SOON_DAYS} days`}>Renew soon</span>}
                          {e.user.status !== 'ACTIVE' && <span className="status warning">User {e.user.status.toLowerCase()}</span>}
                        </td>
                        <td>{e.grantedBy.email ?? 'Unknown'}<br /><span className="muted">{e.grantedAt.slice(0, 10)}</span></td>
                        <td className="row-actions">
                          {mayEngage && (
                            <>
                              <button className="button secondary" type="button" disabled={!token || busy} onClick={() => open(e.user.id, 'renew')}>
                                {e.active ? 'Renew' : 'Engage again'}
                              </button>
                              <button className="button secondary" type="button" disabled={!token || busy} onClick={() => open(e.user.id, 'confirm-end')}>
                                {e.active ? 'End now' : 'Remove'}
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                      {row?.userId === e.user.id && row.kind === 'renew' && (
                        <tr className="inline-row"><td colSpan={4}>
                          <form className="inline-form" onSubmit={(event) => submitRenew(e, event)}>
                            <label htmlFor={`renew-${e.user.id}`}>Last day of access</label>
                            <input id={`renew-${e.user.id}`} name="endDate" type="date" required min={today} max={latestEngagementEnd(today)}
                              defaultValue={defaultEndDate(today)} />
                            <button className="button" type="submit" disabled={busy}>{e.active ? 'Renew' : 'Engage again'}</button>
                            <button className="button secondary" type="button" onClick={() => setRow(null)}>Cancel</button>
                          </form>
                        </td></tr>
                      )}
                      {row?.userId === e.user.id && row.kind === 'confirm-end' && (
                        <tr className="inline-row"><td colSpan={4}>
                          <div className="inline-form">
                            <span>
                              {e.active
                                ? <>End <strong>{displayName(e.user)}</strong>&apos;s engagement now? They lose access at once, and can no longer approve unlocking a period.</>
                                : <>Remove <strong>{displayName(e.user)}</strong>&apos;s ended engagement from the list?</>}
                            </span>
                            <button className="button danger" type="button" disabled={busy} onClick={() => end(e)}>{e.active ? 'End now' : 'Remove'}</button>
                            <button className="button secondary" type="button" onClick={() => setRow(null)}>Cancel</button>
                          </div>
                        </td></tr>
                      )}
                    </Fragment>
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
