'use client';

import { FormEvent, useEffect, useState } from 'react';
import { NotificationsLink } from '../../components/NotificationsLink';

type Group = { id: string; name: string; functional_currency: string; status: string };

export default function PhaseFivePage() {
  const [groups, setGroups] = useState<Group[]>([]);
  const [section, setSection] = useState('consolidation');
  const [message, setMessage] = useState('');
  const entityId = process.env['NEXT_PUBLIC_ENTITY_ID'] || '';
  const token = process.env['NEXT_PUBLIC_API_TOKEN'] || '';

  async function loadGroups() {
    const response = await fetch('/api/v1/consolidation/groups', {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: 'no-store',
    });
    if (response.ok) setGroups((await response.json()).groups || []);
  }

  useEffect(() => { void loadGroups(); }, [token]);

  async function createGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage('');
    const form = new FormData(event.currentTarget);
    const response = await fetch('/api/v1/consolidation/groups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({
        parentEntityId: form.get('parentEntityId'),
        name: form.get('name'),
        functionalCurrency: form.get('functionalCurrency'),
        consolidationMethod: form.get('consolidationMethod'),
      }),
    });
    if (!response.ok) {
      setMessage((await response.json()).error || 'Unable to create consolidation group');
      return;
    }
    event.currentTarget.reset();
    setMessage('Consolidation group created successfully.');
    await loadGroups();
  }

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
      <aside className="sidebar">
        <div className="brand">Impact ERP</div>
        <nav className="nav">
          <a href="/ar">Receivables</a>
          <a href="/ap">Payables</a>
          <a href="/cash">Cash</a>
          <a href="/inventory">Inventory</a>
          <a href="/phase4">Operations</a>
          <a className="active" href="/phase5">Consolidation</a>
          <NotificationsLink />
        </nav>
      </aside>
      <main className="main">
        <div className="topbar"><h1>Consolidation, Reporting, and Integrations</h1><span className="status">Phase 5</span></div>
        {!entityId && <p className="error">NEXT_PUBLIC_ENTITY_ID is optional for tenant-level Phase 5 operations.</p>}
        {message && <p className={message.includes('successfully') ? 'success' : 'error'}>{message}</p>}
        <div className="nav" style={{ gridTemplateColumns: 'repeat(4, max-content)', marginBottom: 16 }}>
          {['consolidation', 'reporting', 'webhooks', 'data'].map((name) => (
            <button key={name} className={`button ${section === name ? '' : 'secondary'}`} type="button" onClick={() => setSection(name)}>
              {name[0]?.toUpperCase()}{name.slice(1)}
            </button>
          ))}
        </div>

        {section === 'consolidation' && (
          <>
            <section className="cards">
              <div className="card"><h2>Consolidation groups</h2><strong>{groups.length}</strong></div>
              <div className="card"><h2>Active groups</h2><strong>{groups.filter((group) => group.status === 'ACTIVE').length}</strong></div>
              <div className="card"><h2>Elimination runs</h2><strong>API managed</strong></div>
            </section>
            <section className="panel">
              <h2>New consolidation group</h2>
              <form className="form" onSubmit={createGroup}>
                <div className="field"><label htmlFor="parentEntityId">Parent entity ID</label><input id="parentEntityId" name="parentEntityId" defaultValue={entityId} required /></div>
                <div className="field"><label htmlFor="name">Group name</label><input id="name" name="name" required /></div>
                <div className="field"><label htmlFor="functionalCurrency">Functional currency</label><input id="functionalCurrency" name="functionalCurrency" defaultValue="LBP" /></div>
                <div className="field"><label htmlFor="consolidationMethod">Method</label><select id="consolidationMethod" name="consolidationMethod"><option value="FULL">Full</option><option value="PROPORTIONATE">Proportionate</option><option value="EQUITY">Equity</option></select></div>
                <div className="actions"><button className="button" type="submit">Create group</button></div>
              </form>
            </section>
            <section className="panel"><h2>Consolidation groups</h2><div className="table-wrap"><table><thead><tr><th>Name</th><th>Currency</th><th>Status</th></tr></thead><tbody>{groups.map((group) => <tr key={group.id}><td>{group.name}</td><td>{group.functional_currency}</td><td><span className="status">{group.status}</span></td></tr>)}</tbody></table></div></section>
          </>
        )}

        {section === 'reporting' && (
          <section className="panel"><h2>Advanced reporting</h2><p>Report definitions, schedules, dashboards, and asynchronous report runs are available through the API.</p></section>
        )}

        {section === 'webhooks' && (
          <section className="panel"><h2>Webhook integrations</h2><p>Subscribe tenant events to external HTTPS endpoints and track delivery attempts through the API.</p></section>
        )}

        {section === 'data' && (
          <>
            <section className="panel">
              <h2>Queue import</h2>
              <form className="form" onSubmit={(event) => createJob(event, 'imports')}>
                <div className="field"><label htmlFor="importType">Import type</label><input id="importType" name="type" placeholder="COA / JOURNAL / MASTER_DATA" required /></div>
                <div className="field"><label htmlFor="importFormat">Format</label><select id="importFormat" name="format"><option value="CSV">CSV</option><option value="JSON">JSON</option><option value="XLSX">XLSX</option><option value="XML">XML</option></select></div>
                <div className="actions"><button className="button" type="submit">Queue import</button></div>
              </form>
            </section>
            <section className="panel">
              <h2>Queue export</h2>
              <form className="form" onSubmit={(event) => createJob(event, 'exports')}>
                <div className="field"><label htmlFor="exportType">Export type</label><input id="exportType" name="type" placeholder="TRIAL_BALANCE / JOURNAL / MASTER_DATA" required /></div>
                <div className="field"><label htmlFor="exportFormat">Format</label><select id="exportFormat" name="format"><option value="CSV">CSV</option><option value="JSON">JSON</option><option value="XLSX">XLSX</option><option value="XML">XML</option></select></div>
                <div className="actions"><button className="button" type="submit">Queue export</button></div>
              </form>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
