'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { PayslipSheet } from '../../../components/PayslipSheet';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { getPayslip, getRun, payslipsInOrder, type Payslip } from '../../../lib/payroll';

/**
 * Every payslip of a payroll run, one to a printed page, in employee number order: print them all at
 * once, or save them as one PDF. Each is the same sheet as a single payslip (app/phase4/payslip).
 */
export default function PayslipsPage() {
  const { token, entityId } = useSession();
  const { t } = useLocale();
  const [runId, setRunId] = useState<string | null | undefined>(undefined);
  const [slips, setSlips] = useState<Payslip[] | null>(null);
  const [progress, setProgress] = useState<{ done: number; of: number } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setRunId(new globalThis.URLSearchParams(globalThis.location.search).get('run')); }, []);

  useEffect(() => {
    if (!token || !entityId || !runId) return;
    let current = true;
    (async () => {
      const run = await getRun(token, entityId, runId);
      const ids = payslipsInOrder(run.lines);
      if (current) setProgress({ done: 0, of: ids.length });
      const loaded: Payslip[] = [];
      // A few at a time: a large run should not send every request at once.
      for (let i = 0; i < ids.length; i += 4) {
        loaded.push(...await Promise.all(ids.slice(i, i + 4).map((id) => getPayslip(token, entityId, runId, id))));
        if (!current) return;
        setProgress({ done: loaded.length, of: ids.length });
      }
      setSlips(loaded);
    })().catch((e: unknown) => { if (current) setError(errorText(e, t, t('slip.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, runId, t]);

  const heading = slips && slips[0] ? t('slips.heading', { run: slips[0].run.runNumber }) : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={runId ? `/phase4?section=payroll&run=${encodeURIComponent(runId)}` : '/phase4?section=payroll'}>
          <ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('slip.back')}
        </Link>
        <button className="button" type="button" disabled={!slips || slips.length === 0} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {runId === null && <p className="muted">{t('slip.missing')}</p>}
      {runId && !slips && !error && (
        <p className="muted" role="status">{progress ? t('slips.loading', { done: String(progress.done), of: String(progress.of) }) : t('pr.loading')}</p>
      )}
      {slips && slips.length === 0 && <p className="muted">{t('slips.none')}</p>}
      {slips && slips.map((s) => <PayslipSheet key={s.employee.employeeNumber} slip={s} />)}
    </main>
  );
}
