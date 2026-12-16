'use client';

import { errorText } from '../lib/api-error';
import { useState } from 'react';
import { reopenDecisions } from '../lib/access';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';
import { stateLabel } from '../lib/periods';
import { capacityLabel, decideReopen, describeCapacities, type Capacity, type ReopenRequest } from '../lib/reopen-requests';

/**
 * A pending reopen request: who asked and why, each approval it needs and who
 * gave it, and the buttons to approve (per capacity), reject or cancel: only those
 * the user's current permissions allow (lib/access.ts reopenDecisions). The server
 * decides in the end; a refusal is shown as the error.
 */
export function ReopenRequestPanel({ token, request, onChange }: {
  token: string;
  request: ReopenRequest;
  onChange: (request: ReopenRequest) => void;
}) {
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { access, session } = useSession();
  const { locale, t } = useLocale();
  const allowed = reopenDecisions(access, session?.user?.id ?? null, request);

  async function decide(decision: 'approve' | 'reject' | 'cancel', capacity?: Capacity) {
    if (decision === 'reject' && !note.trim()) {
      setError(t('reo.err.rejectWhy'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const body = decision === 'cancel' ? {} : { ...(capacity ? { capacity } : {}), ...(note.trim() ? { note: note.trim() } : {}) };
      onChange(await decideReopen(token, request.id, decision, body));
      setNote('');
    } catch (e) {
      setError(errorText(e, t, t(`reo.err.${decision}`)));
    } finally {
      setBusy(false);
    }
  }

  const approvalFor = (capacity: Capacity) => request.approvals.find((a) => a.capacity === capacity);

  return (
    <div className="reopen-request">
      <div className="checklist-head">
        <strong>{t('per.reopenRequest')}</strong>
        <span className="status warning">{t('reo.transition', { from: stateLabel(request.fromState, locale), to: stateLabel(request.toState, locale) })}</span>
        <span className="muted">
          {t('reo.by', { who: request.requestedBy.email ?? t('chk.aUser'), when: new Date(request.requestedAt).toLocaleString() })}
        </span>
      </div>
      <p className="reason"><strong>{t('reo.reason')}</strong> {request.reason}</p>
      {request.evidence && <p className="reason"><strong>{t('reo.evidence')}</strong> {request.evidence}</p>}
      <p className="muted">{t('reo.needs', { who: describeCapacities(request.requiredCapacities, locale).toLowerCase() })}</p>
      <ul className="approvals">
        {request.requiredCapacities.map((capacity) => {
          const approval = approvalFor(capacity);
          return (
            <li key={capacity} className={approval ? 'approval given' : 'approval'}>
              <span className={approval ? 'step-status step-status-done' : 'step-status step-status-pending'}>
                {approval ? t('reo.approved') : t('reo.waiting')}
              </span>
              <span>
                <strong>{capacityLabel(capacity, locale)}</strong>
                {approval && ` · ${approval.approver.email ?? t('chk.aUser')}, ${new Date(approval.approvedAt).toLocaleString()}`}
                {approval?.note && <span className="note"> “{approval.note}”</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {error && <p className="error" role="alert">{error}</p>}
      {(allowed.approve.length > 0 || allowed.reject || allowed.cancel) && (
        <div className="inline-form">
          {(allowed.approve.length > 0 || allowed.reject) && (
            <input aria-label={t('reo.note')} placeholder={allowed.reject ? t('reo.noteReject') : t('reo.note')} value={note} maxLength={2000}
              onChange={(e) => setNote(e.target.value)} />
          )}
          {request.outstandingCapacities.filter((c) => allowed.approve.includes(c)).map((capacity) => (
            <button key={capacity} className="button" type="button" disabled={!token || busy} onClick={() => void decide('approve', capacity)}>
              {t('reo.approveAs', { capacity: capacityLabel(capacity, locale).toLowerCase() })}
            </button>
          ))}
          {allowed.reject && (
            <button className="button danger" type="button" disabled={!token || busy} onClick={() => void decide('reject')}>{t('reo.reject')}</button>
          )}
          {allowed.cancel && (
            <button className="button secondary" type="button" disabled={!token || busy} onClick={() => void decide('cancel')}>{t('reo.cancel')}</button>
          )}
        </div>
      )}
    </div>
  );
}
