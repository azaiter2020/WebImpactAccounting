'use client';

import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { type FormEvent } from 'react';
import {
  KIND_LABELS, LAYOUT_STATEMENTS, STATEMENT_LABELS, emptyLine, isSided, kindsFor, layoutFormProblem,
  type LayoutForm, type LineForm,
} from '../lib/statement-layouts';

/**
 * Edits a statement layout: its code, name and statement, and its lines in
 * order. Each line shows the fields its kind takes: account ranges (and a
 * balance side on a balance sheet or P&L) for accounts, a formula for totals,
 * opening or closing cash for a cash balance.
 */
export function LayoutEditor({ form, onChange, onSave, onCancel, busy, isNew }: {
  form: LayoutForm; onChange: (form: LayoutForm) => void; onSave: () => void; onCancel: () => void; busy: boolean; isNew: boolean;
}) {
  const set = <K extends keyof LayoutForm>(key: K, value: LayoutForm[K]) => onChange({ ...form, [key]: value });
  const setLine = (index: number, change: Partial<LineForm>) =>
    set('lines', form.lines.map((l, i) => (i === index ? { ...l, ...change } : l)));
  const move = (index: number, by: -1 | 1) => {
    const lines = [...form.lines];
    const [line] = lines.splice(index, 1);
    lines.splice(index + by, 0, line!);
    set('lines', lines);
  };
  const kinds = kindsFor(form.statement);
  const sided = isSided(form.statement);
  const problem = layoutFormProblem(form);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!problem) onSave();
  }

  return (
    <form className="layout-editor" onSubmit={submit}>
      <div className="form">
        <div className="field">
          <label htmlFor="ly-code">Layout code</label>
          <input id="ly-code" value={form.code} disabled={!isNew} required maxLength={50} onChange={(e) => set('code', e.target.value)} />
          <span className="muted">{isNew ? 'Saving a code that exists adds a new version of it.' : 'Saving adds the next version; earlier runs keep theirs.'}</span>
        </div>
        <div className="field">
          <label htmlFor="ly-statement">Statement</label>
          <select id="ly-statement" value={form.statement} disabled={!isNew}
            onChange={(e) => set('statement', e.target.value as LayoutForm['statement'])}>
            {LAYOUT_STATEMENTS.map((s) => <option key={s} value={s}>{STATEMENT_LABELS[s]}</option>)}
          </select>
        </div>
        <div className="field"><label htmlFor="ly-name">Name</label><input id="ly-name" value={form.name} required maxLength={255} onChange={(e) => set('name', e.target.value)} /></div>
        <div className="field"><label htmlFor="ly-name-ar">Arabic name</label><input id="ly-name-ar" dir="rtl" value={form.nameAr} maxLength={255} onChange={(e) => set('nameAr', e.target.value)} /></div>
        <div className="field">
          <label htmlFor="ly-framework">Framework</label>
          <select id="ly-framework" value={form.framework} onChange={(e) => set('framework', e.target.value as LayoutForm['framework'])}>
            <option value="">None</option><option value="IFRS">IFRS</option><option value="IFRS_SMES">IFRS for SMEs</option><option value="LOCAL_GAAP">Local GAAP</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="ly-from">In force from</label>
          <input id="ly-from" type="date" value={form.effectiveFrom} onChange={(e) => set('effectiveFrom', e.target.value)} />
          <span className="muted">Leave empty for every date. A report uses the latest version in force on its date.</span>
        </div>
      </div>

      <h3 className="editor-subhead">{form.statement === 'CHANGES_IN_EQUITY' ? 'Columns' : 'Lines'}</h3>
      <div className="table-wrap">
        <table className="layout-lines">
          <thead>
            <tr>
              <th>Kind</th><th>Code</th><th>Label</th><th>Indent</th>
              <th>{form.statement === 'CASH_FLOW' ? 'Accounts (cash effect) or cash' : 'Accounts or formula'}</th>
              {sided && <th>Side</th>}
              <th aria-label="Order and remove" />
            </tr>
          </thead>
          <tbody>
            {form.lines.map((l, i) => (
              <tr key={l.key}>
                <td>
                  <select aria-label={`Line ${i + 1} kind`} value={l.kind} onChange={(e) => setLine(i, { kind: e.target.value as LineForm['kind'] })}>
                    {kinds.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
                  </select>
                </td>
                <td><input aria-label={`Line ${i + 1} code`} className="code-input" value={l.code} maxLength={100} onChange={(e) => setLine(i, { code: e.target.value })} /></td>
                <td><input aria-label={`Line ${i + 1} label`} value={l.label} maxLength={255} onChange={(e) => setLine(i, { label: e.target.value })} /></td>
                <td>
                  <select aria-label={`Line ${i + 1} indent`} value={l.level} onChange={(e) => setLine(i, { level: Number(e.target.value) })}>
                    {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </td>
                <td>
                  {l.kind === 'ACCOUNTS' && (
                    <div className="line-detail">
                      <input aria-label={`Line ${i + 1} account ranges`} placeholder="1100-1199, 1500" value={l.ranges} onChange={(e) => setLine(i, { ranges: e.target.value })} />
                      <label className="check-label"><input type="checkbox" checked={l.showAccounts} onChange={(e) => setLine(i, { showAccounts: e.target.checked })} /> List accounts</label>
                      {form.statement === 'CHANGES_IN_EQUITY' && (
                        <label className="check-label"><input type="checkbox" checked={l.unclosedEarnings} onChange={(e) => setLine(i, { unclosedEarnings: e.target.checked })} /> Takes unclosed earnings</label>
                      )}
                    </div>
                  )}
                  {l.kind === 'TOTAL' && <input aria-label={`Line ${i + 1} formula`} placeholder="GP - OPEX" value={l.formula} onChange={(e) => setLine(i, { formula: e.target.value })} />}
                  {l.kind === 'CASH_BALANCE' && (
                    <select aria-label={`Line ${i + 1} cash`} value={l.cash || 'OPENING'} onChange={(e) => setLine(i, { cash: e.target.value as LineForm['cash'] })}>
                      <option value="OPENING">Cash at the start</option><option value="CLOSING">Cash at the end</option>
                    </select>
                  )}
                  {l.kind === 'HEADING' && <span className="muted">No amount</span>}
                </td>
                {sided && (
                  <td>
                    {l.kind === 'ACCOUNTS' ? (
                      <select aria-label={`Line ${i + 1} side`} value={l.balance || 'DEBIT'} onChange={(e) => setLine(i, { balance: e.target.value as LineForm['balance'] })}>
                        <option value="DEBIT">Debit</option><option value="CREDIT">Credit</option>
                      </select>
                    ) : <span className="muted">—</span>}
                  </td>
                )}
                <td className="row-actions">
                  <button type="button" className="icon-button" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move line ${i + 1} up`}><ArrowUp size={16} aria-hidden="true" /></button>
                  <button type="button" className="icon-button" disabled={i === form.lines.length - 1} onClick={() => move(i, 1)} aria-label={`Move line ${i + 1} down`}><ArrowDown size={16} aria-hidden="true" /></button>
                  <button type="button" className="icon-button" onClick={() => set('lines', form.lines.filter((_, j) => j !== i))} aria-label={`Remove line ${i + 1}`}><Trash2 size={16} aria-hidden="true" /></button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted editor-help">
        Accounts: code ranges like <code>1100-1199, 1500</code>; {sided ? 'the side says which balance is positive (debit for assets and expenses, credit for liabilities, equity and income). ' : ''}
        Totals: other lines&apos; codes added or taken away, like <code>GP + OI - OPEX</code>.
      </p>
      <div className="actions">
        <button type="button" className="button secondary" onClick={() => set('lines', [...form.lines, emptyLine(kinds.includes('ACCOUNTS') ? 'ACCOUNTS' : kinds[0]!)])}>
          <Plus size={16} aria-hidden="true" /> Add a line
        </button>
        <span className="spacer" />
        {problem && <span className="warning-text">{problem}</span>}
        <button type="button" className="button secondary" onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="submit" className="button" disabled={busy || problem !== null}>{busy ? 'Saving…' : isNew ? 'Save layout' : 'Save new version'}</button>
      </div>
    </form>
  );
}
