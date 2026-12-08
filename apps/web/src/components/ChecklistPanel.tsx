'use client';

import { useEffect, useState } from 'react';
import {
  STEP_STATUS_LABELS, checklistProgress, fetchChecklist, signOffStep, type Checklist, type ChecklistStep, type StepStatus,
} from '../lib/periods';
import { can } from '../lib/access';
import { useSession } from './SessionProvider';

/** A period's close checklist: steps 1-9 of the spec, signed off here; closing the period is step 10. */
export function ChecklistPanel({ token, periodId, onChange }: {
  token: string;
  periodId: string;
  onChange?: (checklist: Checklist) => void;
}) {
  const [checklist, setChecklist] = useState<Checklist | null>(null);
  const [error, setError] = useState('');
  const [busyStep, setBusyStep] = useState<string | null>(null);
  const { access } = useSession();
  const mayEdit = can(access, 'signOffChecklist');

  useEffect(() => {
    let current = true;
    fetchChecklist(token, periodId).then(
      (loaded) => { if (current) { setChecklist(loaded); onChange?.(loaded); } },
      (e: unknown) => { if (current) setError(e instanceof Error ? e.message : 'Unable to load the close checklist'); },
    );
    return () => { current = false; };
    // onChange is a callback from the parent; reloading on its identity is not wanted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, periodId]);

  async function update(step: ChecklistStep, status: StepStatus, note?: string) {
    setBusyStep(step.code);
    setError('');
    try {
      const next = await signOffStep(token, periodId, step.code, status, note);
      setChecklist(next);
      onChange?.(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to update the checklist');
    } finally {
      setBusyStep(null);
    }
  }

  if (!checklist) return error ? <p className="error" role="alert">{error}</p> : <p className="empty">Loading the close checklist…</p>;

  return (
    <div className="checklist">
      <div className="checklist-head">
        <strong>Close checklist</strong>
        <span className={checklist.complete ? 'status' : 'status warning'}>{checklistProgress(checklist)}</span>
        {checklist.complete && checklist.editable && <span className="muted">Ready to close: closing the period is the final step.</span>}
        {!checklist.editable && <span className="muted">The period is {checklist.periodState.toLowerCase()}: the checklist cannot change.</span>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <ol className="checklist-steps">
        {checklist.steps.map((step) => (
          <li key={step.code} className={`step step-${step.status.toLowerCase()}`}>
            <div className="step-main">
              <span className={`step-status step-status-${step.status.toLowerCase()}`}>{STEP_STATUS_LABELS[step.status]}</span>
              <div>
                <div className="step-title">{step.number}. {step.title}{step.kind === 'AUTOMATIC' && <span className="muted"> · checked by the system</span>}</div>
                <div className="step-description">{step.description}</div>
                {step.note && <div className="note">{step.note}</div>}
                {step.completedBy && (
                  <div className="note">
                    {STEP_STATUS_LABELS[step.status]} by {step.completedBy.email ?? 'a user'}
                    {step.completedAt && ` on ${new Date(step.completedAt).toLocaleString()}`}
                  </div>
                )}
              </div>
            </div>
            {checklist.editable && mayEdit && step.kind === 'MANUAL' && (
              <StepActions step={step} busy={busyStep === step.code} onUpdate={(status, note) => void update(step, status, note)} />
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

function StepActions({ step, busy, onUpdate }: {
  step: ChecklistStep;
  busy: boolean;
  onUpdate: (status: StepStatus, note?: string) => void;
}) {
  const [note, setNote] = useState('');
  const [needNote, setNeedNote] = useState(false);

  if (step.status !== 'PENDING') {
    return <button className="link-button" type="button" disabled={busy} onClick={() => onUpdate('PENDING')}>Undo</button>;
  }
  return (
    <div className="step-actions">
      <input aria-label={`Note for ${step.title}`} placeholder={needNote ? 'Why does this step not apply?' : 'Note (optional)'}
        value={note} maxLength={2000} onChange={(e) => { setNote(e.target.value); setNeedNote(false); }}
        className={needNote ? 'invalid' : undefined} />
      <button className="button" type="button" disabled={busy} onClick={() => onUpdate('DONE', note.trim() || undefined)}>Done</button>
      <button className="button secondary" type="button" disabled={busy}
        onClick={() => (note.trim() ? onUpdate('NOT_APPLICABLE', note.trim()) : setNeedNote(true))}>Not applicable</button>
    </div>
  );
}
