'use client';

import { ConsolidationGroups } from '../../components/ConsolidationGroups';
import { FormEvent, useState } from 'react';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { can } from '../../lib/access';
import { SessionNotice } from '../../components/SessionNotice';

export default function PhaseFivePage() {
  const [section, setSection] = useState('consolidation');
  const [message, setMessage] = useState('');
  const { token, access } = useSession();

  async function createJob(event: FormEvent<HTMLFormElement>, kind: 'imports' | 'exports') {
    event.preventDefault();
    setMessage('');
    const form = new FormData(event.currentTarget);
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
      setMessage((await response.json()).error || `Unable to queue ${kind.slice(0, -1)}`);
      return;
    }
    event.currentTarget.reset();
    setMessage(`${kind === 'imports' ? 'Import' : 'Export'} job queued successfully.`);
  }

  return (
    <div className="shell">
      <Sidebar active="phase5" />
      <main className="main">
        <div className="topbar"><h1>Consolidation, Reporting, and Integrations</h1><span className="status">Phase 5</span></div>
        <SessionNotice needsEntity={false} />
        {message && <p className={message.includes('successfully') ? 'success' : 'error'}>{message}</p>}
        <div className="nav" style={{ gridTemplateColumns: 'repeat(4, max-content)', marginBottom: 16 }}>
          {['consolidation', 'reporting', 'webhooks', 'data'].map((name) => (
            <button key={name} className={`button ${section === name ? '' : 'secondary'}`} type="button" onClick={() => setSection(name)}>
              {name[0]?.toUpperCase()}{name.slice(1)}
            </button>
          ))}
        </div>

        {section === 'consolidation' && <ConsolidationGroups />}

        {section === 'reporting' && (
          <section className="panel"><h2>Advanced reporting</h2><p>Report definitions, schedules, dashboards, and asynchronous report runs are available through the API.</p></section>
        )}

        {section === 'webhooks' && (
          <section className="panel"><h2>Webhook integrations</h2><p>Subscribe tenant events to external HTTPS endpoints and track delivery attempts through the API.</p></section>
        )}

        {section === 'data' && (
          <>
            {can(access, 'queueImport') && (<section className="panel">
              <h2>Queue import</h2>
              <form className="form" onSubmit={(event) => createJob(event, 'imports')}>
                <div className="field"><label htmlFor="importType">Import type</label><input id="importType" name="type" placeholder="COA / JOURNAL / MASTER_DATA" required /></div>
                <div className="field"><label htmlFor="importFormat">Format</label><select id="importFormat" name="format"><option value="CSV">CSV</option><option value="JSON">JSON</option><option value="XLSX">XLSX</option><option value="XML">XML</option></select></div>
                <div className="actions"><button className="button" type="submit">Queue import</button></div>
              </form>
            </section>)}
            {can(access, 'queueExport') && (<section className="panel">
              <h2>Queue export</h2>
              <form className="form" onSubmit={(event) => createJob(event, 'exports')}>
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
