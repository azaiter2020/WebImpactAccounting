'use client';

import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { type FormEvent } from 'react';
import {
  LAYOUT_STATEMENTS, emptyLine, isSided, kindLabel, kindsFor, layoutFormProblem, statementLabel,
  type LayoutForm, type LineForm,
} from '../lib/statement-layouts';
import { useLocale } from './LocaleProvider';
import { FormProblem } from './FormProblem';

/**
 * Edits a statement layout: its code, name and statement, and its lines in
 * order. Each line shows the fields its kind takes: account ranges (and a
 * balance side on a balance sheet or P&L) for accounts, a formula for totals,
 * opening or closing cash for a cash balance.
 */
export function LayoutEditor({ form, onChange, onSave, onCancel, busy, isNew }: {
  form: LayoutForm; onChange: (form: LayoutForm) => void; onSave: () => void; onCancel: () => void; busy: boolean; isNew: boolean;
}) {
  const { locale, t } = useLocale();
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
  const problem = layoutFormProblem(form, locale);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!problem) onSave();
  }

  return (
    <form className="layout-editor" onSubmit={submit}>
      <div className="form">
        <div className="field">
          <label htmlFor="ly-code">{t('sl.code')}</label>
          <input id="ly-code" value={form.code} disabled={!isNew} required maxLength={50} onChange={(e) => set('code', e.target.value)} />
          <span className="muted">{isNew ? t('sl.codeNew') : t('sl.codeEdit')}</span>
        </div>
        <div className="field">
          <label htmlFor="ly-statement">{t('sl.statement')}</label>
          <select id="ly-statement" value={form.statement} disabled={!isNew}
            onChange={(e) => set('statement', e.target.value as LayoutForm['statement'])}>
            {LAYOUT_STATEMENTS.map((s) => <option key={s} value={s}>{statementLabel(s, locale)}</option>)}
          </select>
        </div>
        <div className="field"><label htmlFor="ly-name">{t('sl.name')}</label><input id="ly-name" value={form.name} required maxLength={255} onChange={(e) => set('name', e.target.value)} /></div>
        <div className="field"><label htmlFor="ly-name-ar">{t('sl.nameAr')}</label><input id="ly-name-ar" dir="rtl" value={form.nameAr} maxLength={255} onChange={(e) => set('nameAr', e.target.value)} /></div>
        <div className="field">
          <label htmlFor="ly-framework">{t('sl.framework')}</label>
          <select id="ly-framework" value={form.framework} onChange={(e) => set('framework', e.target.value as LayoutForm['framework'])}>
            <option value="">{t('sl.none')}</option><option value="IFRS">IFRS</option><option value="IFRS_SMES">{t('sl.ifrsSmes')}</option><option value="LOCAL_GAAP">{t('sl.localGaap')}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="ly-from">{t('sl.inForceFrom')}</label>
          <input id="ly-from" type="date" value={form.effectiveFrom} onChange={(e) => set('effectiveFrom', e.target.value)} />
          <span className="muted">{t('sl.inForceHint')}</span>
        </div>
      </div>

      <h3 className="editor-subhead">{form.statement === 'CHANGES_IN_EQUITY' ? t('sl.columns') : t('sl.lines')}</h3>
      <div className="table-wrap">
        <table className="layout-lines">
          <thead>
            <tr>
              <th>{t('sl.col.kind')}</th><th>{t('sl.col.code')}</th><th>{t('sl.col.label')}</th><th>{t('sl.col.indent')}</th>
              <th>{form.statement === 'CASH_FLOW' ? t('sl.col.cashFlow') : t('sl.col.accounts')}</th>
              {sided && <th>{t('sl.col.side')}</th>}
              <th aria-label={t('sl.col.order')} />
            </tr>
          </thead>
          <tbody>
            {form.lines.map((l, i) => (
              <tr key={l.key}>
                <td>
                  <select aria-label={t('sl.lineKind', { n: i + 1 })} className="word-select" value={l.kind} onChange={(e) => setLine(i, { kind: e.target.value as LineForm['kind'] })}>
                    {kinds.map((k) => <option key={k} value={k}>{kindLabel(k, locale)}</option>)}
                  </select>
                </td>
                <td><input id={`ly-line-${i + 1}-code`} aria-label={t('sl.lineCode', { n: i + 1 })} className="code-input" value={l.code} maxLength={100} onChange={(e) => setLine(i, { code: e.target.value })} /></td>
                <td>
                  <input id={`ly-line-${i + 1}-label`} aria-label={t('sl.lineLabel', { n: i + 1 })} value={l.label} maxLength={255} onChange={(e) => setLine(i, { label: e.target.value })} />
                  <input aria-label={t('sl.lineLabelAr', { n: i + 1 })} className="label-ar" dir="rtl" lang="ar" placeholder={t('sl.labelArHint')} value={l.labelAr} maxLength={255}
                    onChange={(e) => setLine(i, { labelAr: e.target.value })} />
                </td>
                <td>
                  <select aria-label={t('sl.lineIndent', { n: i + 1 })} value={l.level} onChange={(e) => setLine(i, { level: Number(e.target.value) })}>
                    {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </td>
                <td>
                  {l.kind === 'ACCOUNTS' && (
                    <div className="line-detail">
                      <input id={`ly-line-${i + 1}-ranges`} aria-label={t('sl.lineRanges', { n: i + 1 })} placeholder="1100-1199, 1500" value={l.ranges} onChange={(e) => setLine(i, { ranges: e.target.value })} />
                      <label className="check-label"><input type="checkbox" checked={l.showAccounts} onChange={(e) => setLine(i, { showAccounts: e.target.checked })} /> {t('sl.listAccounts')}</label>
                      {form.statement === 'CHANGES_IN_EQUITY' && (
                        <label className="check-label"><input type="checkbox" checked={l.unclosedEarnings} onChange={(e) => setLine(i, { unclosedEarnings: e.target.checked })} /> {t('sl.unclosed')}</label>
                      )}
                    </div>
                  )}
                  {l.kind === 'TOTAL' && <input id={`ly-line-${i + 1}-formula`} aria-label={t('sl.lineFormula', { n: i + 1 })} placeholder="GP - OPEX" value={l.formula} onChange={(e) => setLine(i, { formula: e.target.value })} />}
                  {l.kind === 'CASH_BALANCE' && (
                    <select aria-label={t('sl.lineCash', { n: i + 1 })} value={l.cash || 'OPENING'} onChange={(e) => setLine(i, { cash: e.target.value as LineForm['cash'] })}>
                      <option value="OPENING">{t('sl.cashStart')}</option><option value="CLOSING">{t('sl.cashEnd')}</option>
                    </select>
                  )}
                  {l.kind === 'HEADING' && <span className="muted">{t('sl.noAmount')}</span>}
                </td>
                {sided && (
                  <td>
                    {l.kind === 'ACCOUNTS' ? (
                      <select aria-label={t('sl.lineSide', { n: i + 1 })} className="word-select" value={l.balance || 'DEBIT'} onChange={(e) => setLine(i, { balance: e.target.value as LineForm['balance'] })}>
                        <option value="DEBIT">{t('sl.debit')}</option><option value="CREDIT">{t('sl.credit')}</option>
                      </select>
                    ) : <span className="muted">—</span>}
                  </td>
                )}
                <td className="row-actions">
                  <button type="button" className="icon-button" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('sl.moveUp', { n: i + 1 })}><ArrowUp size={16} aria-hidden="true" /></button>
                  <button type="button" className="icon-button" disabled={i === form.lines.length - 1} onClick={() => move(i, 1)} aria-label={t('sl.moveDown', { n: i + 1 })}><ArrowDown size={16} aria-hidden="true" /></button>
                  <button type="button" className="icon-button" onClick={() => set('lines', form.lines.filter((_, j) => j !== i))} aria-label={t('sl.removeLine', { n: i + 1 })}><Trash2 size={16} aria-hidden="true" /></button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted editor-help">
        {t('sl.helpAccounts')} <code>1100-1199, 1500</code>; {sided ? `${t('sl.helpSide')} ` : ''}
        {t('sl.helpTotals')} <code>GP + OI - OPEX</code>.
      </p>
      <div className="actions">
        <button type="button" className="button secondary" onClick={() => set('lines', [...form.lines, emptyLine(kinds.includes('ACCOUNTS') ? 'ACCOUNTS' : kinds[0]!)])}>
          <Plus size={16} aria-hidden="true" /> {t('sl.addLine')}
        </button>
        <span className="spacer" />
        <FormProblem hint as="span" problem={problem} form="ly" className="warning-text" />
        <button type="button" className="button secondary" onClick={onCancel} disabled={busy}>{t('sl.cancel')}</button>
        <button type="submit" className="button" disabled={busy || problem !== null}>{busy ? t('sl.saving') : isNew ? t('sl.save') : t('sl.saveVersion')}</button>
      </div>
    </form>
  );
}
