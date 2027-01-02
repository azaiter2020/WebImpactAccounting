'use client';

import { LoadProblem } from '../../components/LoadProblem';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { Sidebar } from '../../components/Sidebar';
import { can } from '../../lib/access';
import { TaxSummaryPanel } from '../../components/TaxSummaryPanel';
import { useLoads } from '../../lib/use-loads';

/** Tax charged and paid in a period, by tax code. */
export default function TaxPage() {
  const { token, entityId, access } = useSession();
  const loads = useLoads();
  return (
    <div className="shell">
      <Sidebar active="tax" />
      <main className="main">
        <PageHeader screen="tax" title="Tax summary" />
        <SessionNotice />
        <LoadProblem loads={loads} />
        {can(access, 'readTaxSummary') && <TaxSummaryPanel token={token} entityId={entityId} settle={loads.settle} />}
      </main>
    </div>
  );
}
