'use client';

import { FormEvent, useEffect, useState } from 'react';
import { NotificationsLink } from '../../components/NotificationsLink';

type SummaryItem = { id: string; name?: string; status?: string; [key: string]: unknown };

export default function PhaseFourPage() {
  const [section, setSection] = useState('assets');
  const [assets, setAssets] = useState<SummaryItem[]>([]);
  const [tax, setTax] = useState<SummaryItem[]>([]);
  const [projects, setProjects] = useState<SummaryItem[]>([]);
  const [message, setMessage] = useState('');
  const entityId = process.env['NEXT_PUBLIC_ENTITY_ID'] || '';
  const token = process.env['NEXT_PUBLIC_API_TOKEN'] || '';

  async function loadData() {
    if (!entityId) return;
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const [assetsResponse, taxResponse, projectsResponse] = await Promise.all([
      fetch(`/api/v1/entities/${entityId}/assets`, { headers, cache: 'no-store' }),
      fetch(`/api/v1/entities/${entityId}/tax-summary`, { headers, cache: 'no-store' }),
      fetch(`/api/v1/entities/${entityId}/project-costs`, { headers, cache: 'no-store' }),
    ]);
    if (assetsResponse.ok) setAssets((await assetsResponse.json()).assets || []);
    if (taxResponse.ok) setTax((await taxResponse.json()).summary || []);
    if (projectsResponse.ok) setProjects((await projectsResponse.json()).projects || []);
  }

  useEffect(() => { void loadData(); }, [entityId, token]);

  async function submitAsset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage('');
    const form = new FormData(event.currentTarget);
    const categoryId = String(form.get('categoryId') || '');
    if (!categoryId) {
      setMessage('Select or provide an asset category ID.');
      return;
    }
    const body = {
      categoryId,
      assetNumber: form.get('assetNumber'),
      name: form.get('name'),
      acquisitionDate: form.get('acquisitionDate'),
      inServiceDate: form.get('inServiceDate'),
      acquisitionCost: Number(form.get('acquisitionCost') || 0),
      residualValue: Number(form.get('residualValue') || 0),
      idempotencyKey: `ui-${Date.now()}`,
    };
    const response = await fetch(`/api/v1/entities/${entityId}/assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      setMessage((await response.json()).error || 'Unable to create asset');
      return;
    }
    event.currentTarget.reset();
    setMessage('Asset created successfully.');
    await loadData();
  }

  async function submitProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage('');
    const form = new FormData(event.currentTarget);
    const response = await fetch(`/api/v1/entities/${entityId}/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({
        code: form.get('code'),
        name: form.get('name'),
        startDate: form.get('startDate') || undefined,
        endDate: form.get('endDate') || undefined,
        budgetAmount: Number(form.get('budgetAmount') || 0),
      }),
    });
    if (!response.ok) {
      setMessage((await response.json()).error || 'Unable to create project');
      return;
    }
    event.currentTarget.reset();
    setMessage('Project created successfully.');
    await loadData();
  }

  async function submitProjectCost(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage('');
    const form = new FormData(event.currentTarget);
    const response = await fetch(`/api/v1/entities/${entityId}/project-costs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({
        projectId: form.get('projectId'),
        costDate: form.get('costDate'),
        costType: form.get('costType'),
        amount: Number(form.get('amount') || 0),
        documentReference: form.get('documentReference') || undefined,
      }),
    });
    if (!response.ok) {
      setMessage((await response.json()).error || 'Unable to record project cost');
      return;
    }
    event.currentTarget.reset();
    setMessage('Project cost recorded successfully.');
    await loadData();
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
          <a className="active" href="/phase4">Operations</a>
          <NotificationsLink />
        </nav>
      </aside>
      <main className="main">
        <div className="topbar"><h1>Assets, Tax, Payroll, and Projects</h1><span className="status">Phase 4</span></div>
        {!entityId && <p className="error">Set NEXT_PUBLIC_ENTITY_ID to use this screen.</p>}
        {message && <p className={message.includes('successfully') ? 'success' : 'error'}>{message}</p>}

        <div className="nav" style={{ gridTemplateColumns: 'repeat(5, max-content)', marginBottom: 16 }}>
          {['assets', 'tax', 'payroll', 'projects', 'budgets'].map((name) => (
            <button key={name} className={`button ${section === name ? '' : 'secondary'}`} type="button" onClick={() => setSection(name)}>
              {name[0]?.toUpperCase()}{name.slice(1)}
            </button>
          ))}
        </div>

        {section === 'assets' && (
          <>
            <section className="cards">
              <div className="card"><h2>Fixed assets</h2><strong>{assets.length}</strong></div>
              <div className="card"><h2>Active assets</h2><strong>{assets.filter((asset) => asset.status === 'ACTIVE').length}</strong></div>
              <div className="card"><h2>Book value</h2><strong>{assets.reduce((sum, asset) => sum + Number(asset['current_book_value'] || 0), 0).toFixed(4)}</strong></div>
            </section>
            <section className="panel">
              <h2>Register asset</h2>
              <form className="form" onSubmit={submitAsset}>
                <div className="field"><label htmlFor="categoryId">Category ID</label><input id="categoryId" name="categoryId" required /></div>
                <div className="field"><label htmlFor="assetNumber">Asset number</label><input id="assetNumber" name="assetNumber" required /></div>
                <div className="field"><label htmlFor="name">Name</label><input id="name" name="name" required /></div>
                <div className="field"><label htmlFor="acquisitionCost">Acquisition cost</label><input id="acquisitionCost" name="acquisitionCost" type="number" min="0" step="0.0001" required /></div>
                <div className="field"><label htmlFor="acquisitionDate">Acquisition date</label><input id="acquisitionDate" name="acquisitionDate" type="date" required /></div>
                <div className="field"><label htmlFor="inServiceDate">In-service date</label><input id="inServiceDate" name="inServiceDate" type="date" required /></div>
                <div className="field"><label htmlFor="residualValue">Residual value</label><input id="residualValue" name="residualValue" type="number" min="0" step="0.0001" defaultValue="0" /></div>
                <div className="actions"><button className="button" type="submit" disabled={!entityId}>Create asset</button></div>
              </form>
            </section>
          </>
        )}

        {section === 'tax' && (
          <section className="panel">
            <h2>Tax summary</h2>
            <div className="table-wrap"><table><thead><tr><th>Direction</th><th>Taxable amount</th><th>Tax amount</th></tr></thead><tbody>{tax.map((row) => <tr key={String(row['direction'])}><td>{String(row['direction'])}</td><td>{String(row['taxable_amount'])}</td><td>{String(row['tax_amount'])}</td></tr>)}</tbody></table></div>
          </section>
        )}

        {section === 'payroll' && (
          <section className="panel">
            <h2>Payroll</h2>
            <p>Employee, payroll run, NSSF, withholding tax, and payroll journal endpoints are available through the API.</p>
          </section>
        )}

        {section === 'projects' && (
          <>
            <section className="panel">
              <h2>New project</h2>
              <form className="form" onSubmit={submitProject}>
                <div className="field"><label htmlFor="code">Project code</label><input id="code" name="code" required /></div>
                <div className="field"><label htmlFor="name">Name</label><input id="name" name="name" required /></div>
                <div className="field"><label htmlFor="startDate">Start date</label><input id="startDate" name="startDate" type="date" /></div>
                <div className="field"><label htmlFor="endDate">End date</label><input id="endDate" name="endDate" type="date" /></div>
                <div className="field"><label htmlFor="budgetAmount">Budget</label><input id="budgetAmount" name="budgetAmount" type="number" min="0" step="0.0001" defaultValue="0" /></div>
                <div className="actions"><button className="button" type="submit" disabled={!entityId}>Create project</button></div>
              </form>
            </section>
            <section className="panel">
              <h2>Record project cost</h2>
              <form className="form" onSubmit={submitProjectCost}>
                <div className="field"><label htmlFor="projectId">Project ID</label><input id="projectId" name="projectId" required /></div>
                <div className="field"><label htmlFor="costDate">Cost date</label><input id="costDate" name="costDate" type="date" required /></div>
                <div className="field"><label htmlFor="costType">Cost type</label><select id="costType" name="costType"><option value="LABOR">Labor</option><option value="MATERIAL">Material</option><option value="EXPENSE">Expense</option><option value="OTHER">Other</option></select></div>
                <div className="field"><label htmlFor="amount">Amount</label><input id="amount" name="amount" type="number" min="0" step="0.0001" required /></div>
                <div className="field full"><label htmlFor="documentReference">Document reference</label><input id="documentReference" name="documentReference" /></div>
                <div className="actions"><button className="button" type="submit" disabled={!entityId}>Record cost</button></div>
              </form>
            </section>
            <section className="panel"><h2>Project profitability</h2><div className="table-wrap"><table><thead><tr><th>Code</th><th>Name</th><th>Budget</th><th>Actual cost</th></tr></thead><tbody>{projects.map((project) => <tr key={String(project.id)}><td>{String(project['code'])}</td><td>{String(project['name'])}</td><td>{String(project['budget_amount'])}</td><td>{String(project['actual_cost'])}</td></tr>)}</tbody></table></div></section>
          </>
        )}

        {section === 'budgets' && (
          <section className="panel">
            <h2>Budgets</h2>
            <p>Annual and periodic budget versions and lines are managed through the API.</p>
          </section>
        )}
      </main>
    </div>
  );
}
