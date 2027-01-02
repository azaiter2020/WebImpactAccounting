'use client';

import { CircleDollarSign } from 'lucide-react';
import { useState } from 'react';
import { BudgetsSection } from '../../components/BudgetWork';
import { EmptyState } from '../../components/EmptyState';
import { LoadProblem } from '../../components/LoadProblem';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { ScreenMessage } from '../../components/ScreenMessage';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { Sidebar } from '../../components/Sidebar';
import { can } from '../../lib/access';
import { useAccounts } from '../../lib/use-accounts';
import { addressId, useAddress } from '../../lib/use-address';
import { useLoads } from '../../lib/use-loads';

/** The entity's budgets, and what was spent against them. */
export default function BudgetsPage() {
  const { token, entityId, session, access } = useSession();
  // A budget named in the address (from the approvals inbox) opens on load.
  const address = useAddress();
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const { t } = useLocale();
  const loads = useLoads();
  const accounts = useAccounts(token, entityId, loads.watch);
  const notify = (text: string, ok: boolean) => setMessage({ text, ok });

  return (
    <div className="shell">
      <Sidebar active="budgets" />
      <main className="main">
        <PageHeader screen="budgets" title="Budgets" />
        <SessionNotice />
        <LoadProblem loads={loads} />
        <ScreenMessage ok={message?.ok} text={message?.text} />

        {!can(access, 'readBudgets') && (
          <section className="panel">
            <EmptyState icon={CircleDollarSign} title={t('bud.noAccess')}>{t('bud.noAccessBody')}</EmptyState>
          </section>
        )}
        {can(access, 'readBudgets') && entityId && address && (
          <BudgetsSection token={token} entityId={entityId} chart={accounts} userId={session?.user?.id ?? null}
            canManage={can(access, 'manageBudgets')} canApprove={can(access, 'approveBudgets')} notify={notify} openId={addressId(address, 'budget')} />
        )}
      </main>
    </div>
  );
}
