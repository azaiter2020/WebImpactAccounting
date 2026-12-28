'use client';

import { Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { formatAmount, isZeroAmount } from '../lib/amounts';
import { errorText } from '../lib/api-error';
import { dayCount } from '../lib/employee-leave';
import { clearancePrintHref } from '../lib/clearance-print';
import { loadClearance, type EmployeeClearance } from '../lib/payroll';
import { AppLink } from './AppLink';
import { useLocale } from './LocaleProvider';

/**
 * What is still outstanding with an employee: assets they hold, advances and expense claims not
 * finished, and their ledger balance. Shown when a contract is ended (it does not stop it) and after.
 */
export function EmployeeClearancePanel({ token, entityId, employeeId, version }: { token: string | null; entityId: string; employeeId: string; version: string }) {
  const { t } = useLocale();
  const [data, setData] = useState<EmployeeClearance | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    loadClearance(token, entityId, employeeId).then(
      (c) => { if (current) { setData(c); setError(''); } },
      (e: unknown) => { if (current) setError(errorText(e, t, t('clr.loadFailed'))); },
    );
    return () => { current = false; };
  }, [token, entityId, employeeId, version, t]);

  if (error) return <p className="error full-line" role="alert">{error}</p>;
  if (!data) return <p className="muted full-line" role="status">{t('pr.loading')}</p>;
  // Not while the contract is being ended: leaving would lose what was typed there.
  const print = version === 'ending' ? null : (
    <div className="actions">
      <Link className="button secondary" href={clearancePrintHref(employeeId)}><Printer size={16} aria-hidden="true" /> {t('clr.print')}</Link>
    </div>
  );
  if (data.clear) return <div className="full-line"><p className="muted" role="status">{t('clr.clear')}</p>{print}</div>;
  const status = (s: string) => t(`clr.status.${s}` as 'clr.status.DRAFT');
  const leftOver = data.leave ? Number(data.leave.left) : 0;
  return (
    <div className="full-line" role="region" aria-label={t('clr.title')}>
      <h3>{t('clr.title')}</h3>
      <p className="muted">{t('clr.intro')}</p>
      <ul className="clearance-list">
        {data.assets.map((a) => (
          <li key={a.id}>{t('clr.asset', { number: a.number, name: a.name, date: a.since })}</li>
        ))}
        {data.advances.map((a) => (
          <li key={a.id}><AppLink href={`/ap/employee-advances?id=${encodeURIComponent(a.id)}`}>{a.number}</AppLink> {t('clr.advance', { status: status(a.status), open: formatAmount(a.open) })}</li>
        ))}
        {data.claims.map((c) => (
          <li key={c.id}><AppLink href={`/ap/expense-claims?id=${encodeURIComponent(c.id)}`}>{c.number}</AppLink> {t('clr.claim', { status: status(c.status), amount: formatAmount(c.amount) })}</li>
        ))}
        {!isZeroAmount(data.balance.owes) && <li>{t('clr.owes', { amount: formatAmount(data.balance.owes) })}</li>}
        {!isZeroAmount(data.balance.owed) && <li>{t('clr.owed', { amount: formatAmount(data.balance.owed) })}</li>}
        {data.waitingLeave.map((l) => (
          <li key={l.id}><AppLink href={`/phase4?section=payroll&leave=${encodeURIComponent(l.id)}`}>{t('clr.leaveWaiting', { type: t(`leave.type.${l.leaveType}` as 'leave.type.ANNUAL'), from: l.startDate, to: l.endDate, days: dayCount(l.days) })}</AppLink></li>
        ))}
        {data.leave && leftOver > 0 && <li>{t('clr.leaveLeft', { left: dayCount(leftOver), year: String(data.leave.year), taken: dayCount(data.leave.taken), entitlement: dayCount(data.leave.entitlement) })}</li>}
        {data.leave && leftOver < 0 && <li>{t('clr.leaveOver', { over: dayCount(-leftOver), year: String(data.leave.year), entitlement: dayCount(data.leave.entitlement) })}</li>}
      </ul>
      {print}
    </div>
  );
}
