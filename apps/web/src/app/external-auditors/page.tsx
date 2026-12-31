'use client';

import { Plus, Printer } from 'lucide-react';
import { errorText } from '../../lib/api-error';
import { FormEvent, Fragment, useEffect, useState } from 'react';
import { FormDialog } from '../../components/FormDialog';
import { ScreenMessage } from '../../components/ScreenMessage';
import { AppLink } from '../../components/AppLink';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { can } from '../../lib/access';
import { SessionNotice } from '../../components/SessionNotice';
import {
  ENDING_SOON_DAYS, defaultEndDate, describeEngagement, displayName, eligibleMembers, endEngagement, endingSoon, engage,
  endDateProblem, latestEngagementEnd, listEngagements, listMembers, sortEngagements, type Engagement, type Member,
} from '../../lib/external-auditors';
import { localToday } from '../../lib/periods';
import { statusLabel } from '../../lib/users';
import { FormProblem } from '../../components/FormProblem';
import { problemIn, type Problem } from '../../lib/form-problem';

type Row = { userId: string; kind: 'renew' | 'confirm-end' };


export default function ExternalAuditorsPage() {
  const { token, access } = useSession();
  const { locale, t } = useLocale();
  // Engaging, renewing and ending need identity.role.assign; others only see the list.
  const mayEngage = can(access, 'engageAuditor');
  const today = localToday(new Date());
  const [engagements, setEngagements] = useState<Engagement[] | null>(null);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState<Problem | string>('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [row, setRow] = useState<Row | null>(null);
  const [adding, setAdding] = useState(false);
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
      (e: unknown) => { if (current) setError(errorText(e, t, t('ea.err.load'))); },
    );
    return () => { current = false; };
  }, [token, t]);

  const eligible = members && engagements ? eligibleMembers(members, engagements) : [];
  const withRoles = members ? members.filter((m) => m.status === 'ACTIVE' && m.roles.length > 0).length : 0;
  const formProblem = form.userId ? endDateProblem(form.endDate, today, locale) : null;

  async function run(work: () => Promise<string>, fallback: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setNotice(await work());
      setRow(null);
      await reload();
    } catch (e) {
      setError(errorText(e, t, fallback));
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
      setAdding(false);
      return t('ea.engagedThrough', { name: displayName(created.user), date: created.endDate });
    }, t('ea.err.engage'));
  }

  function submitRenew(engagement: Engagement, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const endDate = String(new FormData(event.currentTarget).get('endDate') ?? '');
    const problem = endDateProblem(endDate, today, locale);
    if (problem) { setError(problemIn(engagement.user.id, problem)); return; }
    void run(async () => {
      const renewed = await engage(token, engagement.user.id, endDate);
      return t('ea.engagedThrough', { name: displayName(renewed.user), date: renewed.endDate });
    }, t('ea.err.renew'));
  }

  function end(engagement: Engagement) {
    void run(async () => {
      await endEngagement(token, engagement.user.id);
      return t('ea.endedNow', { name: displayName(engagement.user) });
    }, t('ea.err.end'));
  }

  const open = (userId: string, kind: Row['kind']) => { setError(''); setNotice(''); setRow({ userId, kind }); };

  return (
    <div className="shell">
      <Sidebar active="external-auditors" />
      <main className="main">
        <PageHeader screen="external-auditors" title="External auditors" actionsClassName="no-print"
          actions={<>
            <button type="button" className="button secondary" disabled={!engagements || engagements.length === 0} onClick={() => globalThis.print()}>
              <Printer size={16} aria-hidden="true" /> {t('report.print')}
            </button>
            <AppLink className="button secondary" href="/periods">{t('ea.periods')}</AppLink>
            {mayEngage && (
              <button type="button" className="button" onClick={() => { setError(''); setNotice(''); setAdding(true); }}>
                <Plus size={16} aria-hidden="true" /> {t('ea.engageTitle')}
              </button>
            )}
          </>} />

        <SessionNotice needsEntity={false} />
        <FormProblem problem={error} form="renew" className="error" />
        <ScreenMessage ok text={notice} />

        {mayEngage && adding && <FormDialog title={t('ea.engageTitle')} onClose={() => setAdding(false)}>
          <p className="explain">{t('ea.explain')}</p>
          <form className="form" onSubmit={submitNew}>
            <div className="field">
              <label htmlFor="ea-user">{t('ea.member')}</label>
              <select id="ea-user" required value={form.userId} disabled={!members || eligible.length === 0}
                onChange={(e) => setForm((f) => ({ ...f, userId: e.target.value }))}>
                <option value="">{members && eligible.length === 0 ? t('ea.noneEligible') : t('ea.chooseMember')}</option>
                {eligible.map((m) => <option key={m.id} value={m.id}>{displayName(m)} ({m.email})</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ea-end">{t('ea.lastDay')}</label>
              <input id="ea-end" type="date" required min={today} max={latestEngagementEnd(today)} value={form.endDate}
                onChange={(e) => setForm((f) => ({ ...f, endDate: e.target.value }))} />
            </div>
            <div className="field full" aria-live="polite">
              <FormProblem problem={formProblem && problemIn('end', formProblem)} form="ea" className="error" />
              {members && (
                <p className="muted">
                  {t('ea.onlyNoRole')}
                  {withRoles > 0 && t('ea.withRoles', { n: withRoles })}
                  {' '}{t('ea.invite')}
                </p>
              )}
            </div>
            <div className="actions">
              <button className="button" type="submit" disabled={!token || busy || !form.userId || Boolean(formProblem)}>{t('ea.engage')}</button>
              <button className="button secondary" type="button" onClick={() => setAdding(false)}>{t('ea.cancel')}</button>
            </div>
          </form>
        </FormDialog>}

        <section className="panel">
          <h2>{t('ea.engagements')}</h2>
          {engagements && engagements.length > 0 && (
            <p className="print-only muted">{t('ea.printSummary', { date: today, count: String(engagements.length), active: String(engagements.filter((e) => e.active).length) })}</p>
          )}
          {engagements && engagements.length === 0 && <p className="empty">{t('ea.none')}</p>}
          {engagements && engagements.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('ea.col.auditor')}</th><th>{t('ea.col.access')}</th><th>{t('ea.col.engagedBy')}</th><th className="no-print" aria-label={t('ea.col.actions')} /></tr></thead>
                <tbody>
                  {sortEngagements(engagements).map((e) => (
                    <Fragment key={e.user.id}>
                      <tr className={e.active ? undefined : 'muted'}>
                        <td><strong>{displayName(e.user)}</strong><br /><span className="muted">{e.user.email}</span></td>
                        <td>
                          {t('ea.through', { date: e.endDate, status: describeEngagement(e, today, locale) })}
                          {endingSoon(e, today) && <span className="status warning" title={t('ea.endsWithin', { n: ENDING_SOON_DAYS })}>{t('ea.renewSoon')}</span>}
                          {e.user.status !== 'ACTIVE' && <span className="status warning">{t('ea.userStatus', { status: statusLabel(e.user.status, locale).toLowerCase() })}</span>}
                        </td>
                        <td>{e.grantedBy.email ?? t('ea.unknown')}<br /><span className="muted">{e.grantedAt.slice(0, 10)}</span></td>
                        <td className="row-actions no-print">
                          {mayEngage && (
                            <>
                              <button className="button secondary" type="button" disabled={!token || busy} onClick={() => open(e.user.id, 'renew')}>
                                {e.active ? t('ea.renew') : t('ea.engageAgain')}
                              </button>
                              <button className="button secondary" type="button" disabled={!token || busy} onClick={() => open(e.user.id, 'confirm-end')}>
                                {e.active ? t('ea.endNow') : t('ea.remove')}
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                      {row?.userId === e.user.id && row.kind === 'renew' && (
                        <tr className="inline-row no-print"><td colSpan={4}>
                          <form className="inline-form" onSubmit={(event) => submitRenew(e, event)}>
                            <label htmlFor={`renew-${e.user.id}`}>{t('ea.lastDay')}</label>
                            <input id={`renew-${e.user.id}`} name="endDate" type="date" required min={today} max={latestEngagementEnd(today)}
                              defaultValue={defaultEndDate(today)} />
                            <button className="button" type="submit" disabled={busy}>{e.active ? t('ea.renew') : t('ea.engageAgain')}</button>
                            <button className="button secondary" type="button" onClick={() => setRow(null)}>{t('ea.cancel')}</button>
                          </form>
                        </td></tr>
                      )}
                      {row?.userId === e.user.id && row.kind === 'confirm-end' && (
                        <tr className="inline-row no-print"><td colSpan={4}>
                          <div className="inline-form">
                            <span>
                              {e.active
                                ? <><strong>{t('ea.endAsk', { name: displayName(e.user) })}</strong> {t('ea.endExplain')}</>
                                : t('ea.removeAsk', { name: displayName(e.user) })}
                            </span>
                            <button className="button danger" type="button" disabled={busy} onClick={() => end(e)}>{e.active ? t('ea.endNow') : t('ea.remove')}</button>
                            <button className="button secondary" type="button" onClick={() => setRow(null)}>{t('ea.cancel')}</button>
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
