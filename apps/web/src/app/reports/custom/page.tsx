'use client';

import { CircleCheck, FileStack, History, LayoutList, Pencil, Play, Plus, Save, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { EmptyState } from '../../../components/EmptyState';
import { LayoutEditor } from '../../../components/LayoutEditor';
import { PageHeader } from '../../../components/PageHeader';
import { SessionNotice } from '../../../components/SessionNotice';
import { useSession } from '../../../components/SessionProvider';
import { Sidebar } from '../../../components/Sidebar';
import { can } from '../../../lib/access';
import { listPeriods, localToday } from '../../../lib/periods';
import { COMPARE_LABELS, EQUITY_MOVEMENTS, defaultPeriodId, money, periodLabel, type CompareTo, type PeriodChoice } from '../../../lib/reports';
import {
  LAYOUT_STATEMENTS, STATEMENT_LABELS, exampleLayout, getLayout, layoutForm, layoutRequest, listLayouts, listRuns, reproduceRun, runLayout, saveLayout, saveRun,
  type LayoutForm, type LayoutReport, type LayoutStatement, type LayoutSummary, type Reproduction, type RunOptions, type RunSummary,
} from '../../../lib/statement-layouts';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const ROW_CLASS: Record<string, string> = { HEADING: 'row-section', ACCOUNTS: 'row-heading', TOTAL: 'row-total', CASH_BALANCE: 'row-subtotal' };

/** A layout's report: lines with their accounts, or equity columns by movement. */
function LayoutReportView({ report }: { report: LayoutReport }) {
  const compared = Boolean(report.comparative);
  if (report.columns) {
    return (
      <div className="table-wrap">
        <table className="report-table equity-table">
          <thead><tr><th /> {report.columns.map((c) => <th key={c.code} className="number">{c.label}</th>)}</tr></thead>
          <tbody>
            {EQUITY_MOVEMENTS.map(([key, label]) => (
              <tr key={key} className={key === 'closing' ? 'row-total' : key === 'comprehensiveIncome' ? 'row-subtotal' : undefined}>
                <td>{label}</td>
                {report.columns!.map((c) => <td key={c.code} className="number">{money(c[key])}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <div className="table-wrap">
      <table className="report-table statement-table">
        <thead>
          <tr><th>Line</th><th className="number">Amount</th>{compared && <><th className="number">Comparative</th><th className="number">Variance</th></>}</tr>
        </thead>
        <tbody>
          {(report.lines ?? []).map((line) => (
            <Fragment key={line.code}>
              <tr className={ROW_CLASS[line.kind]}>
                <td style={{ paddingInlineStart: 14 + line.level * 18 }}>{line.label}</td>
                <td className="number">{line.amount === null ? '' : money(line.amount)}</td>
                {compared && <><td className="number muted-number">{line.comparativeAmount === undefined ? '' : money(line.comparativeAmount)}</td><td className="number">{line.variance === undefined ? '' : money(line.variance)}</td></>}
              </tr>
              {line.accounts?.map((a) => (
                <tr key={`${line.code}-${a.accountId}`} className="row-line">
                  <td style={{ paddingInlineStart: 32 + line.level * 18 }}><span className="account-code">{a.accountCode}</span> {a.accountName}</td>
                  <td className="number">{money(a.amount)}</td>
                  {compared && <><td className="number muted-number">{a.comparativeAmount === undefined ? '' : money(a.comparativeAmount)}</td><td className="number">{a.variance === undefined ? '' : money(a.variance)}</td></>}
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Custom statements: the entity's own layouts of the four statements (and the
 * company's templates), edited line by line, run for a period, with saved
 * runs that can be reproduced to show the figures have not moved.
 */
export default function CustomStatementsPage() {
  const { token, entityId, access, session } = useSession();
  const manage = can(access, 'manageAccounts');
  const mayRun = can(access, 'saveStatementRun');
  const [layouts, setLayouts] = useState<LayoutSummary[] | null>(null);
  const [periods, setPeriods] = useState<PeriodChoice[]>([]);
  const [selected, setSelected] = useState<LayoutSummary | null>(null);
  const [editor, setEditor] = useState<{ form: LayoutForm; isNew: boolean } | null>(null);
  const [options, setOptions] = useState<RunOptions>({ periodId: '', date: '', yearToDate: false, compareTo: '' });
  const [report, setReport] = useState<LayoutReport | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [checks, setChecks] = useState<Record<string, Reproduction>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    if (!token || !entityId) return;
    try {
      const [list, saved] = await Promise.all([listLayouts(token, entityId), listRuns(token, entityId).catch(() => [])]);
      setLayouts(list);
      setRuns(saved);
    } catch (e) {
      setError(message(e, 'Unable to load the layouts'));
    }
  }, [token, entityId]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    listPeriods(token, entityId).then((list) => {
      if (!current) return;
      setPeriods(list);
      setOptions((o) => ({ ...o, periodId: o.periodId || defaultPeriodId(list, localToday(new Date())) }));
    }, () => { /* Then no period to choose. */ });
    return () => { current = false; };
  }, [token, entityId]);

  const grouped = useMemo(() => LAYOUT_STATEMENTS.map((s) => [s, (layouts ?? []).filter((l) => l.statement === s)] as const).filter(([, l]) => l.length > 0), [layouts]);
  const layoutRuns = runs.filter((r) => selected && r.layoutCode === selected.code);

  function startNew(statement: LayoutStatement) {
    setEditor({ form: exampleLayout(statement), isNew: true });
    setSelected(null);
    setReport(null);
    setNotice('');
  }

  async function startEdit(layout: LayoutSummary) {
    setBusy(true);
    try {
      setEditor({ form: layoutForm(await getLayout(token, entityId, layout.id)), isNew: layout.scope === 'TENANT' });
    } catch (e) {
      setError(message(e, 'Unable to load the layout'));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!editor) return;
    setBusy(true);
    setError('');
    try {
      const saved = await saveLayout(token, entityId, layoutRequest(editor.form));
      setNotice(`Layout ${saved.code} saved as version ${saved.version}.`);
      setEditor(null);
      await load();
      setSelected(saved);
      setReport(null);
    } catch (e) {
      setError(message(e, 'Unable to save the layout'));
    } finally {
      setBusy(false);
    }
  }

  async function run() {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      setReport(await runLayout(token, entityId, selected, options));
    } catch (e) {
      setReport(null);
      setError(message(e, 'Unable to run the layout'));
    } finally {
      setBusy(false);
    }
  }

  async function keepRun() {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      const { run: saved, report: output } = await saveRun(token, entityId, selected, options);
      setReport(output);
      setNotice(`Run saved (${saved.outputHash.slice(0, 12)}…). Reproduce it any time to check the figures have not moved.`);
      setRuns(await listRuns(token, entityId));
    } catch (e) {
      setError(message(e, 'Unable to save the run'));
    } finally {
      setBusy(false);
    }
  }

  async function reproduce(runId: string) {
    setBusy(true);
    try {
      const result = await reproduceRun(token, entityId, runId);
      setChecks((c) => ({ ...c, [runId]: result }));
    } catch (e) {
      setError(message(e, 'Unable to reproduce the run'));
    } finally {
      setBusy(false);
    }
  }

  const compareChoices: Exclude<CompareTo, ''>[] = selected?.statement === 'BALANCE_SHEET' ? ['PREVIOUS_YEAR_END', 'PREVIOUS_YEAR', 'PREVIOUS_PERIOD'] : ['PREVIOUS_PERIOD', 'PREVIOUS_YEAR'];
  const dates = report ? (report.reportDate ? `as of ${report.reportDate}` : `${report.fromDate} – ${report.toDate}`) : '';

  return (
    <div className="shell">
      <Sidebar active="custom-statements" />
      <main className="main">
        <PageHeader screen="custom-statements" title="Custom statements"
          subtitle="Your own presentation of the financial statements: lines, headings and totals over account ranges, run for any period."
          actions={manage && !editor ? (
            <span className="topbar-actions">
              <select aria-label="Statement for a new layout" className="compact-select" defaultValue="" onChange={(e) => { if (e.target.value) startNew(e.target.value as LayoutStatement); e.target.value = ''; }}>
                <option value="" disabled>New layout…</option>
                {LAYOUT_STATEMENTS.map((s) => <option key={s} value={s}>{STATEMENT_LABELS[s]}</option>)}
              </select>
            </span>
          ) : undefined} />
        <SessionNotice />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {editor && (
          <section className="panel">
            <div className="panel-head"><h2>{editor.isNew ? `New ${STATEMENT_LABELS[editor.form.statement].toLowerCase()} layout` : `Edit ${editor.form.code}`}</h2></div>
            {editor.isNew && <p className="panel-sub">Started from an example on the IFRS template&apos;s account codes (1xxx assets, 2xxx liabilities, 3xxx equity, 4xxx income, 5xxx–7xxx expenses). Change the lines to fit your chart.</p>}
            <LayoutEditor form={editor.form} isNew={editor.isNew} busy={busy} onChange={(form) => setEditor({ ...editor, form })} onSave={() => void save()} onCancel={() => setEditor(null)} />
          </section>
        )}

        {!editor && (
          <section className="panel">
            <h2>Layouts</h2>
            {!layouts && !error && <p className="empty">Loading…</p>}
            {layouts && layouts.length === 0 && (
              <EmptyState icon={LayoutList} title="No custom layouts yet"
                action={manage ? <button type="button" className="button" onClick={() => startNew('PROFIT_AND_LOSS')}><Plus size={16} aria-hidden="true" /> Start with a profit and loss layout</button> : undefined}>
                The standard statements are always under Reports. A custom layout presents them your way: your own lines, groupings and subtotals.
              </EmptyState>
            )}
            {grouped.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Layout</th><th>Statement</th><th>Version</th><th>Source</th><th>In force</th><th aria-label="Actions" /></tr></thead>
                  <tbody>
                    {grouped.flatMap(([, list]) => list).map((l) => (
                      <tr key={l.id} className={selected?.id === l.id ? 'selected' : undefined}>
                        <td><strong className="cell-title">{l.name}</strong> <span className="account-code muted">{l.code}</span></td>
                        <td>{STATEMENT_LABELS[l.statement]}</td>
                        <td>v{l.version}</td>
                        <td><span className={`state ${l.scope === 'ENTITY' ? 'tone-info' : 'tone-neutral'}`}>{l.scope === 'ENTITY' ? 'This entity' : 'Company template'}</span></td>
                        <td>{l.effectiveFrom || l.effectiveTo ? `${l.effectiveFrom ?? '…'} – ${l.effectiveTo ?? '…'}` : 'Always'}</td>
                        <td className="row-actions">
                          <button type="button" className="button secondary" onClick={() => { setSelected(l); setReport(null); setChecks({}); }}><Play size={14} aria-hidden="true" /> Run</button>
                          {manage && <button type="button" className="icon-button" disabled={busy} onClick={() => void startEdit(l)} aria-label={`Edit ${l.code}`} title={l.scope === 'TENANT' ? 'Copy into this entity and edit' : 'Edit'}><Pencil size={16} aria-hidden="true" /></button>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {selected && !editor && (
          <section className="panel">
            <div className="panel-head">
              <h2>{selected.name} <span className="muted">· {STATEMENT_LABELS[selected.statement]}{report ? ` · ${dates} · ${report.currency}` : ''}</span></h2>
            </div>
            <div className="report-options">
              {selected.statement === 'BALANCE_SHEET' ? (
                <div className="field">
                  <label htmlFor="cs-date">As of</label>
                  <input id="cs-date" type="date" value={options.date} onChange={(e) => setOptions({ ...options, date: e.target.value })} />
                </div>
              ) : null}
              <div className="field">
                <label htmlFor="cs-period">{selected.statement === 'BALANCE_SHEET' ? 'Or the end of period' : 'Fiscal period'}</label>
                <select id="cs-period" value={options.periodId} onChange={(e) => setOptions({ ...options, periodId: e.target.value })}>
                  {periods.length === 0 && <option value="">No fiscal period</option>}
                  {periods.map((p) => <option key={p.id} value={p.id}>{periodLabel(p)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="cs-compare">Compare with</label>
                <select id="cs-compare" value={options.compareTo} onChange={(e) => setOptions({ ...options, compareTo: e.target.value as CompareTo })}>
                  <option value="">Nothing</option>
                  {compareChoices.map((c) => <option key={c} value={c}>{COMPARE_LABELS[c]}</option>)}
                </select>
              </div>
              {selected.statement !== 'BALANCE_SHEET' && (
                <label className="check-label"><input type="checkbox" checked={options.yearToDate} onChange={(e) => setOptions({ ...options, yearToDate: e.target.checked })} /> Year to date</label>
              )}
              <button type="button" className="button" disabled={busy || (!options.periodId && !options.date)} onClick={() => void run()}><Play size={16} aria-hidden="true" /> Run</button>
              {mayRun && <button type="button" className="button secondary" disabled={busy || (!options.periodId && !options.date)} onClick={() => void keepRun()}><Save size={16} aria-hidden="true" /> Run and save</button>}
            </div>

            {report && (
              <div className="report-body">
                {!report.complete && (
                  <p className="warning-text"><TriangleAlert size={16} aria-hidden="true" /> Some {report.columns ? 'equity components' : 'accounts with a balance'} are on no line of this layout:{' '}
                    {(report.unmappedAccounts ?? []).slice(0, 8).map((a) => `${a.accountCode} ${a.accountName} (${money(a.balance)})`).join(', ')}
                    {(report.unmappedComponents ?? []).map((c) => c.name).join(', ')}.
                  </p>
                )}
                {report.cash && (
                  <p className={report.cash.balanced ? 'success' : 'warning-text'}>
                    {report.cash.balanced ? <CircleCheck size={16} aria-hidden="true" /> : <TriangleAlert size={16} aria-hidden="true" />}{' '}
                    Cash {money(report.cash.opening)} at the start, {money(report.cash.closing)} at the end: {report.cash.balanced ? 'the lines account for all of the change.' : `${money(report.cash.difference)} of the change is on no line.`}
                  </p>
                )}
                <LayoutReportView report={report} />
              </div>
            )}

            <h3 className="editor-subhead"><History size={16} aria-hidden="true" /> Saved runs of {selected.code}</h3>
            {layoutRuns.length === 0 ? (
              <p className="muted">No saved run yet. {mayRun ? '"Run and save" keeps a run with its parameters and a fingerprint of its figures, to reproduce later.' : ''}</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Saved</th><th>Window</th><th>Version</th><th>Fingerprint</th><th>Check</th><th aria-label="Reproduce" /></tr></thead>
                  <tbody>
                    {layoutRuns.map((r) => {
                      const check = checks[r.id];
                      return (
                        <tr key={r.id}>
                          <td>{r.createdAt.slice(0, 16).replace('T', ' ')}</td>
                          <td>{r.parameters.window.fromDate ? `${r.parameters.window.fromDate} – ${r.parameters.window.toDate}` : `as of ${r.parameters.window.toDate}`}</td>
                          <td>v{r.layoutVersion}</td>
                          <td><code title={r.outputHash}>{r.outputHash.slice(0, 12)}…</code></td>
                          <td>{check ? (check.matches
                            ? <span className="state tone-success">Reproduces exactly</span>
                            : <span className="state tone-warning" title={check.differences.join('\n')}>{check.differences.length} value{check.differences.length === 1 ? '' : 's'} differ</span>) : ''}</td>
                          <td className="row-actions"><button type="button" className="button secondary" disabled={busy} onClick={() => void reproduce(r.id)}><FileStack size={14} aria-hidden="true" /> Reproduce</button></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        <p className="muted page-foot">The standard statements: <Link href="/reports/balance-sheet">balance sheet</Link>, <Link href="/reports/profit-and-loss">profit and loss</Link>, <Link href="/reports/cash-flow">cash flow</Link>, <Link href="/reports/changes-in-equity">changes in equity</Link>{session?.entityName ? ` for ${session.entityName}` : ''}.</p>
      </main>
    </div>
  );
}
