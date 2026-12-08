'use client';

import { useState } from 'react';
import { CAPACITY_LABELS, decideReopen, describeCapacities, type Capacity, type ReopenRequest } from '../lib/reopen-requests';

/**
 * A pending reopen request: who asked and why, each approval it needs and who
 * gave it, and the buttons to approve (per capacity), reject or cancel. The
 * server decides who may do what; a refusal is shown as the error.
 */
export function ReopenRequestPanel({ token, request, onChange }: {
  token: string;
  request: ReopenRequest;
  onChange: (request: ReopenRequest) => void;
}) {
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function decide(decision: 'approve' | 'reject' | 'cancel', capacity?: Capacity) {
    if (decision === 'reject' && !note.trim()) {
      setError('Say why you reject the request.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const body = decision === 'cancel' ? {} : { ...(capacity ? { capacity } : {}), ...(note.trim() ? { note: note.trim() } : {}) };
      onChange(await decideReopen(token, request.id, decision, body));
      setNote('');
    } catch (e) {
      setError(e instanceof Error ? e.message : `Unable to ${decision} the request`);
    } finally {
      setBusy(false);
    }
  }

  const approvalFor = (capacity: Capacity) => request.approvals.find((a) => a.capacity === capacity);

  return (
    <div className="reopen-request">
      <div className="checklist-head">
        <strong>Reopen request</strong>
        <span className="status warning">{request.fromState} → {request.toState}</span>
        <span className="muted">
          by {request.requestedBy.email ?? 'a user'} on {new Date(request.requestedAt).toLocaleString()}
        </span>
      </div>
      <p className="reason"><strong>Reason:</strong> {request.reason}</p>
      {request.evidence && <p className="reason"><strong>Evidence:</strong> {request.evidence}</p>}
      <p className="muted">Needs {describeCapacities(request.requiredCapacities).toLowerCase()} approval, each from a different person, not the requester.</p>
      <ul className="approvals">
        {request.requiredCapacities.map((capacity) => {
          const approval = approvalFor(capacity);
          return (
            <li key={capacity} className={approval ? 'approval given' : 'approval'}>
              <span className={approval ? 'step-status step-status-done' : 'step-status step-status-pending'}>
                {approval ? 'Approved' : 'Waiting'}
              </span>
              <span>
                <strong>{CAPACITY_LABELS[capacity]}</strong>
                {approval && ` · ${approval.approver.email ?? 'a user'}, ${new Date(approval.approvedAt).toLocaleString()}`}
                {approval?.note && <span className="note"> “{approval.note}”</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="inline-form">
        <input aria-label="Note" placeholder="Note (required to reject)" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
        {request.outstandingCapacities.map((capacity) => (
          <button key={capacity} className="button" type="button" disabled={!token || busy} onClick={() => void decide('approve', capacity)}>
            Approve as {CAPACITY_LABELS[capacity].toLowerCase()}
          </button>
        ))}
        <button className="button danger" type="button" disabled={!token || busy} onClick={() => void decide('reject')}>Reject</button>
        <button className="button secondary" type="button" disabled={!token || busy} onClick={() => void decide('cancel')}>Cancel request</button>
      </div>
    </div>
  );
}
