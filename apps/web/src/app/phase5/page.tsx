'use client';

import { BarChart3, Webhook } from 'lucide-react';
import { FormEvent, useState } from 'react';
import { ConsolidationGroups } from '../../components/ConsolidationGroups';
import { EmptyState } from '../../components/EmptyState';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { Sidebar } from '../../components/Sidebar';
import { can } from '../../lib/access';

type Section = 'consolidation' | 'reporting' | 'webhooks' | 'data';
const SECTIONS: [Section, string][] = [['consolidation', 'Consolidation'], ['reporting', 'Reporting'], ['webhooks', 'Webhooks'], ['data', 'Import and export']];

/** Consolidation groups, management reporting, webhooks, and data import and export. */
export default function PhaseFivePage() {
  const [section, setSection] = useState<Section>('consolidation');
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const { token, access } = useSession();

  async function createJob(event: FormEvent<HTMLFormElement>, kind: 'imports' | 'exports') {
    event.preventDefault();
    setMessage(null);
    // Kept: React clears the event's currentTarget after the await.
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const response = await fetch(`/api/v1/integrations/${kind}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({
        type: form.get('type'),
        format: form.get('format'),
        legalEntityId: form.get('legalEntityId') || undefined,
        idempotencyKey: `ui-${Date.now()}`,
      }),
    });
    if (!response.ok) {
      setMessage({ text: (await response.json().catch(() => ({}))).error || `Unable to queue the ${kind.slice(0, -1)}`, ok: false });
      return;
    }
    formElement.reset();
    setMessage({ text: `${kind === 'imports' ? 'Import' : 'Export'} job queued.`, ok: true });
  }

  return (
    <div className="shell">
      <Sidebar active="phase5" />
      <main className="main">
        <PageHeader screen="phase5" title="Consolidation and integrations"
          subtitle="Group entities into consolidated reports, and move data in and out of the system." />
        <SessionNotice needsEntity={false} />
        {message && <p className={message.ok ? 'success' : 'error'} role="status">{message.text}</p>}
        <div className="tabs section-tabs" role="tablist" aria-label="Area">
          {SECTIONS.map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={section === key} className={section === key ? 'tab active' : 'tab'}
              onClick={() => setSection(key)}>{label}</button>
          ))}
        </div>

        {section === 'consolidation' && <ConsolidationGroups />}

        {section === 'reporting' && (
          <section className="panel">
            <EmptyState icon={BarChart3} title="Management reporting has no screen yet">
              Report definitions, schedules, dashboards and report runs are available through the API.
            </EmptyState>
          </section>
        )}

        {section === 'webhooks' && (
          <section className="panel">
            <EmptyState icon={Webhook} title="Webhooks have no screen yet">
              Subscribe company events to external HTTPS endpoints and follow delivery attempts through the API.
            </EmptyState>
          </section>
        )}

        {section === 'data' && (
          <>
            {can(access, 'queueImport') && (<section className="panel">
              <h2>Queue an import</h2>
              <form className="form" onSubmit={(event) => void createJob(event, 'imports')}>
                <div className="field"><label htmlFor="importType">Import type</label><input id="importType" name="type" placeholder="COA / JOURNAL / MASTER_DATA" required /></div>
                <div className="field"><label htmlFor="importFormat">Format</label><select id="importFormat" name="format"><option value="CSV">CSV</option><option value="JSON">JSON</option><option value="XLSX">XLSX</option><option value="XML">XML</option></select></div>
                <div className="actions"><button className="button" type="submit">Queue import</button></div>
              </form>
            </section>)}
            {can(access, 'queueExport') && (<section className="panel">
              <h2>Queue an export</h2>
              <form className="form" onSubmit={(event) => void createJob(event, 'exports')}>
                <div className="field"><label htmlFor="exportType">Export type</label><input id="exportType" name="type" placeholder="TRIAL_BALANCE / JOURNAL / MASTER_DATA" required /></div>
                <div className="field"><label htmlFor="exportFormat">Format</label><select id="exportFormat" name="format"><option value="CSV">CSV</option><option value="JSON">JSON</option><option value="XLSX">XLSX</option><option value="XML">XML</option></select></div>
                <div className="actions"><button className="button" type="submit">Queue export</button></div>
              </form>
            </section>)}
          </>
        )}
      </main>
    </div>
  );
}
