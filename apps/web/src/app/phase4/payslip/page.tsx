'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { PayslipSheet, payslipHeading } from '../../../components/PayslipSheet';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { getPayslip, type Payslip } from '../../../lib/payroll';

/**
 * One employee's payslip for a payroll run: each earning, deduction and
 * employer contribution and how it was worked out, the net pay in words, and
 * room to sign. Print it, or save it as a PDF from the print dialog.
 */
export default function PayslipPage() {
  const { token, entityId } = useSession();
  const { t } = useLocale();
  const [ids, setIds] = useState<{ run: string | null; employee: string | null } | undefined>(undefined);
  const [slip, setSlip] = useState<Payslip | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const query = new globalThis.URLSearchParams(globalThis.location.search);
    setIds({ run: query.get('run'), employee: query.get('employee') });
  }, []);

  useEffect(() => {
    if (!token || !entityId || !ids?.run || !ids.employee) return;
    let current = true;
    getPayslip(token, entityId, ids.run, ids.employee)
      .then((s) => { if (current) setSlip(s); })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('slip.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, ids, t]);

  const heading = slip ? payslipHeading(slip, t) : null;
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/payroll"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('slip.back')}</Link>
        <button className="button" type="button" disabled={!slip} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {ids && (!ids.run || !ids.employee) && <p className="muted">{t('slip.missing')}</p>}
      {ids?.run && ids.employee && !slip && !error && <p className="muted" role="status">{t('pr.loading')}</p>}

      {slip && (
        <PayslipSheet slip={slip} />
      )}
    </main>
  );
}
