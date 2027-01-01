'use client';

import { CalendarCheck2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { can } from '../lib/access';
import { errorText } from '../lib/api-error';
import { dueState, listFollowUps, type Activity } from '../lib/crm';
import { localToday } from '../lib/periods';
import { ActivityList, usePeople } from './CrmActivities';
import { EmptyState } from './EmptyState';
import { useLocale } from './LocaleProvider';
import { PageHeader } from './PageHeader';
import { ScreenMessage } from './ScreenMessage';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { Sidebar } from './Sidebar';

/** Everything still to do for leads, opportunities and customers, the longest overdue first. */
export function FollowUpsScreen() {
  const { token, entityId, access, session } = useSession();
  const { t } = useLocale();
  const canManage = can(access, 'manageCrm');
  const people = usePeople(token, entityId, canManage);
  const [followUps, setFollowUps] = useState<Activity[] | null>(null);
  const [mine, setMine] = useState(true);
  const [dueOnly, setDueOnly] = useState(false);
  const [error, setError] = useState('');
  const today = localToday(new Date());

  const load = useCallback(async () => {
    if (!token || !entityId) return;
    try {
      setFollowUps(await listFollowUps(token, entityId));
      setError('');
    } catch (e) {
      setError(errorText(e, t, t('crm.fu.loadFailed')));
    }
  }, [token, entityId, t]);
  useEffect(() => { void load(); }, [load]);

  const shown = followUps?.filter((a) => (!mine || a.assignedTo === session?.user?.id) && (!dueOnly || dueState(a, today) !== 'later')) ?? null;
  return (
    <div className="shell">
      <Sidebar active="crm-follow-ups" />
      <main className="main">
        <PageHeader screen="crm-follow-ups" title={t('crm.fu.title')} />
        <SessionNotice />
        <ScreenMessage text={error} />
        <section className="panel">
          <div className="toolbar">
            <h2>{t('crm.fu.list')} {shown && <span className="tab-count">{shown.length}</span>}</h2>
            <div className="toolbar-end">
              <label className="check-label"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> {t('crm.fu.mine')}</label>
              <label className="check-label"><input type="checkbox" checked={dueOnly} onChange={(e) => setDueOnly(e.target.checked)} /> {t('crm.fu.dueOnly')}</label>
            </div>
          </div>
          {entityId && !followUps && !error && <p className="empty">{t('crm.loading')}</p>}
          {followUps && followUps.length === 0 && <EmptyState icon={CalendarCheck2} title={t('crm.fu.none')}>{t('crm.fu.emptyText')}</EmptyState>}
          {/* Kept while empty too: it says what was just done. */}
          {entityId && followUps && (
            <ActivityList token={token} entityId={entityId} activities={followUps.length > 0 ? shown : null} canManage={canManage} people={people} empty={t('crm.fu.noMatch')} onChanged={load} />
          )}
        </section>
      </main>
    </div>
  );
}
