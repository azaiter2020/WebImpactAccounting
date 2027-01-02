'use client';

import { errorText } from '../../../lib/api-error';
import { CircleCheck, CopyPlus, FileStack, History, LayoutList, Pencil, Play, Plus, Printer, Save, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { FormDialog } from '../../../components/FormDialog';
import { ScreenMessage } from '../../../components/ScreenMessage';
import { EmptyState } from '../../../components/EmptyState';
import { LayoutEditor } from '../../../components/LayoutEditor';
import { LoadProblem } from '../../../components/LoadProblem';
import { useLocale } from '../../../components/LocaleProvider';
import { RecordDialog } from '../../../components/RecordDialog';
import { PageHeader } from '../../../components/PageHeader';
import { SessionNotice } from '../../../components/SessionNotice';
import { useSession } from '../../../components/SessionProvider';
import { Sidebar } from '../../../components/Sidebar';
import { can } from '../../../lib/access';
import { listAccounts } from '../../../lib/accounts';
import { translate, type Locale } from '../../../lib/i18n';
import { listPeriods, localToday } from '../../../lib/periods';
import { EQUITY_MOVEMENTS, compareLabel, defaultPeriodId, money, movementLabel, periodLabel, type CompareTo, type PeriodChoice } from '../../../lib/reports';
import {
  LAYOUT_STATEMENTS, adoptTemplate, exampleLayout, localized, statementLabel, getLayout, layoutForm, layoutRequest, listLayouts, listRuns, reproduceRun, runLayout, saveLayout, saveRun, saveTemplate, templateBlockers,
  type LayoutForm, type LayoutReport, type LayoutStatement, type LayoutSummary, type Reproduction, type RunOptions, type RunSummary,
} from '../../../lib/statement-layouts';
import { useLoads } from '../../../lib/use-loads';

const ROW_CLASS: Record<string, string> = { HEADING: 'row-section', ACCOUNTS: 'row-heading', TOTAL: 'row-total', CASH_BALANCE: 'row-subtotal' };

/** A layout's report: lines with their accounts, or equity columns by movement. */
function LayoutReportView({ report, locale, names }: { report: LayoutReport; locale: Locale; names: Map<string, string> | null }) {
  const compared = Boolean(report.comparative);
  const t = (key: Parameters<typeof translate>[1]) => translate(locale, key);
  const accountName = (code: string, english: string) => (locale === 'ar' ? names?.get(code) ?? english : english);
  if (report.columns) {
    return (
      <div className="table-wrap">
        <table className="report-table equity-table">
          <thead><tr><th /> {report.columns.map((c) => <th key={c.code} className="number">{localized(c.label, c.labelAr, locale)}</th>)}</tr></thead>
          <tbody>
            {EQUITY_MOVEMENTS.map(([key]) => (
              <tr key={key} className={key === 'closing' ? 'row-total' : key === 'comprehensiveIncome' ? 'row-subtotal' : undefined}>
                <td>{movementLabel(key, locale)}</td>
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
          <tr><th>{t('cs.col.line')}</th><th className="number">{t('cs.col.amount')}</th>{compared && <><th className="number">{t('cs.col.comparative')}</th><th className="number">{t('cs.col.variance')}</th></>}</tr>
        </thead>
        <tbody>
          {(report.lines ?? []).map((line) => (
            <Fragment key={line.code}>
              <tr className={ROW_CLASS[line.kind]}>
                <td style={{ paddingInlineStart: 14 + line.level * 18 }}>{localized(line.label, line.labelAr, locale)}</td>
                <td className="number">{line.amount === null ? '' : money(line.amount)}</td>
                {compared && <><td className="number muted-number">{line.comparativeAmount === undefined ? '' : money(line.comparativeAmount)}</td><td className="number">{line.variance === undefined ? '' : money(line.variance)}</td></>}
              </tr>
              {line.accounts?.map((a) => (
                <tr key={`${line.code}-${a.accountId}`} className="row-line">
                  <td style={{ paddingInlineStart: 32 + line.level * 18 }}><span className="account-code">{a.accountCode}</span> {accountName(a.accountCode, a.accountName)}</td>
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
  const { locale, t } = useLocale();
  const manage = can(access, 'manageAccounts');
  const mayRun = can(access, 'saveStatementRun');
  const [layouts, setLayouts] = useState<LayoutSummary[] | null>(null);
  const [periods, setPeriods] = useState<PeriodChoice[]>([]);
  const [selected, setSelected] = useState<LayoutSummary | null>(null);
  const [editor, setEditor] = useState<{ form: LayoutForm; isNew: boolean; asTemplate: boolean } | null>(null);
  const [options, setOptions] = useState<RunOptions>({ periodId: '', date: '', yearToDate: false, compareTo: '' });
  const [report, setReport] = useState<LayoutReport | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [checks, setChecks] = useState<Record<string, Reproduction>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // In Arabic, report lines show each account's Arabic name (by code, from the chart; the report stays as the API gives it).
  const [arabicNames, setArabicNames] = useState<Map<string, string> | null>(null);
  useEffect(() => {
    if (locale !== 'ar' || !token || !entityId || arabicNames) return;
    let current = true;
    listAccounts(token, entityId).then(
      (accounts) => { if (current) setArabicNames(new Map(accounts.filter((a) => a.nameAr).map((a) => [a.code, a.nameAr]))); },
      () => { /* Then the English names stay. */ },
    );
    return () => { current = false; };
  }, [locale, token, entityId, arabicNames]);

  const loads = useLoads();
  const { settle } = loads;

  const load = useCallback(async () => {
    if (!token || !entityId) return;
    try {
      const [list, saved] = await Promise.all([listLayouts(token, entityId), settle('listRuns', listRuns(token, entityId), [])]);
      setLayouts(list);
      setRuns(saved);
    } catch (e) {
      setError(errorText(e, t, t('cs.err.loadAll')));
    }
  }, [token, entityId, t, settle]);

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
    setEditor({ form: exampleLayout(statement), isNew: true, asTemplate: false });
    setSelected(null);
    setReport(null);
    setNotice('');
  }

  async function startEdit(layout: LayoutSummary) {
    setBusy(true);
    try {
      setEditor({ form: layoutForm(await getLayout(token, entityId, layout.id)), isNew: layout.scope === 'TENANT', asTemplate: false });
    } catch (e) {
      setError(errorText(e, t, t('cs.err.loadOne')));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!editor) return;
    const blockers = editor.asTemplate ? templateBlockers(editor.form) : [];
    if (blockers.length) {
      setError(t('cs.templateByRange', { lines: blockers.join(t('per.sep')) }));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const saved = editor.asTemplate ? await saveTemplate(token, layoutRequest(editor.form)) : await saveLayout(token, entityId, layoutRequest(editor.form));
      setNotice(t(editor.asTemplate ? 'cs.templateSaved' : 'cs.saved', { code: saved.code, version: saved.version }));
      setEditor(null);
      await load();
      setSelected(saved);
      setReport(null);
    } catch (e) {
      setError(errorText(e, t, t('cs.err.save')));
    } finally {
      setBusy(false);
    }
  }

  async function adopt(layout: LayoutSummary) {
    setBusy(true);
    setError('');
    try {
      const copy = await adoptTemplate(token, entityId, layout.id);
      setNotice(t('cs.adopted', { code: copy.code, version: copy.version }));
      await load();
      setSelected(copy);
      setReport(null);
    } catch (e) {
      setError(errorText(e, t, t('cs.err.adopt')));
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
      setError(errorText(e, t, t('cs.err.run')));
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
      setNotice(t('cs.runSaved', { hash: saved.outputHash.slice(0, 12) }));
      setRuns(await listRuns(token, entityId));
    } catch (e) {
      setError(errorText(e, t, t('cs.err.saveRun')));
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
      setError(errorText(e, t, t('cs.err.reproduce')));
    } finally {
      setBusy(false);
    }
  }

  const compareChoices: Exclude<CompareTo, ''>[] = selected?.statement === 'BALANCE_SHEET' ? ['PREVIOUS_YEAR_END', 'PREVIOUS_YEAR', 'PREVIOUS_PERIOD'] : ['PREVIOUS_PERIOD', 'PREVIOUS_YEAR'];
  const dates = report ? (report.reportDate ? t('cs.asOfDate', { date: report.reportDate }) : t('per.range', { start: report.fromDate ?? '', end: report.toDate ?? '' })) : '';

  return (
    <div className="shell">
      <Sidebar active="custom-statements" />
      <main className="main">
        <PageHeader screen="custom-statements" title="Custom statements" actionsClassName="no-print"
          actions={manage ? (
            <span className="topbar-actions">
              <select aria-label={t('cs.newFor')} className="compact-select" defaultValue="" onChange={(e) => { if (e.target.value) startNew(e.target.value as LayoutStatement); e.target.value = ''; }}>
                <option value="" disabled>{t('cs.newLayout')}</option>
                {LAYOUT_STATEMENTS.map((s) => <option key={s} value={s}>{statementLabel(s, locale)}</option>)}
              </select>
            </span>
          ) : undefined} />
        <LoadProblem loads={loads} />
        <SessionNotice />
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {editor && (
          <FormDialog title={editor.isNew ? t('cs.newTitle', { statement: statementLabel(editor.form.statement, locale).toLowerCase() }) : t('cs.editTitle', { code: editor.form.code })} onClose={() => setEditor(null)}>
            {editor.isNew && <p className="panel-sub">{t('cs.exampleNote')}</p>}
            <label className="check-label layout-template-choice">
              <input type="checkbox" checked={editor.asTemplate} onChange={(e) => setEditor({ ...editor, asTemplate: e.target.checked })} />
              {' '}{t('cs.asTemplate')}
            </label>
            {editor.asTemplate && <p className="muted layout-template-note">{t('cs.asTemplateNote')}</p>}
            <LayoutEditor form={editor.form} isNew={editor.isNew} busy={busy} onChange={(form) => setEditor({ ...editor, form })} onSave={() => void save()} onCancel={() => setEditor(null)} />
          </FormDialog>
        )}

        <section className="panel no-print">
          <h2>{t('cs.layouts')}</h2>
          {!layouts && !error && <p className="empty">{t('cs.loading')}</p>}
          {layouts && layouts.length === 0 && (
            <EmptyState icon={LayoutList} title={t('cs.noneTitle')}
              action={manage ? <button type="button" className="button" onClick={() => startNew('PROFIT_AND_LOSS')}><Plus size={16} aria-hidden="true" /> {t('cs.startPl')}</button> : undefined}>
              {t('cs.noneText')}
            </EmptyState>
          )}
          {grouped.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('cs.col.layout')}</th><th>{t('cs.col.statement')}</th><th>{t('cs.col.version')}</th><th>{t('cs.col.source')}</th><th>{t('cs.col.inForce')}</th><th aria-label={t('cs.col.actions')} /></tr></thead>
                <tbody>
                  {grouped.flatMap(([, list]) => list).map((l) => (
                    <tr key={l.id} className={selected?.id === l.id ? 'selected' : undefined}>
                      <td><strong className="cell-title">{localized(l.name, l.nameAr, locale)}</strong> <span className="account-code muted">{l.code}</span></td>
                      <td>{statementLabel(l.statement, locale)}</td>
                      <td>v{l.version}</td>
                      <td><span className={`state ${l.scope === 'ENTITY' ? 'tone-info' : 'tone-neutral'}`}>{l.scope === 'TENANT' ? t('cs.companyTemplate') : l.copiedFromTemplateId ? t('cs.fromTemplate') : t('cs.thisEntity')}</span></td>
                      <td className="date-range">{l.effectiveFrom || l.effectiveTo ? t('per.range', { start: l.effectiveFrom ?? '…', end: l.effectiveTo ?? '…' }) : t('cs.always')}</td>
                      <td className="row-actions">
                        <button type="button" className="button secondary" onClick={() => { setSelected(l); setReport(null); setChecks({}); }}><Play size={14} aria-hidden="true" /> {t('cs.run')}</button>
                        {manage && <button type="button" className="icon-button" disabled={busy} onClick={() => void startEdit(l)} aria-label={t('cs.editCode', { code: l.code })} title={l.scope === 'TENANT' ? t('cs.copyEdit') : t('cs.edit')}><Pencil size={16} aria-hidden="true" /></button>}
                        {manage && l.scope === 'TENANT' && <button type="button" className="icon-button" disabled={busy} onClick={() => void adopt(l)} aria-label={t('cs.adoptCode', { code: l.code })} title={t('cs.adopt')}><CopyPlus size={16} aria-hidden="true" /></button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {selected && (
          <RecordDialog recordId={selected.id} onClose={() => setSelected(null)}>
            <section className="panel">
              <div className="panel-head">
                <h2>{localized(selected.name, selected.nameAr, locale)} <span className="muted">· {statementLabel(selected.statement, locale)}{report ? ` · ${dates} · ${report.currency}` : ''}</span></h2>
              </div>
              {session?.entityName && <p className="print-only muted"><bdi>{session.entityName}</bdi></p>}
              <div className="report-options no-print">
                {selected.statement === 'BALANCE_SHEET' ? (
                  <div className="field">
                    <label htmlFor="cs-date">{t('cs.asOf')}</label>
                    <input id="cs-date" type="date" value={options.date} onChange={(e) => setOptions({ ...options, date: e.target.value })} />
                  </div>
                ) : null}
                <div className="field">
                  <label htmlFor="cs-period">{selected.statement === 'BALANCE_SHEET' ? t('cs.orEndOf') : t('cs.fiscalPeriod')}</label>
                  <select id="cs-period" value={options.periodId} onChange={(e) => setOptions({ ...options, periodId: e.target.value })}>
                    {periods.length === 0 && <option value="">{t('cs.noPeriod')}</option>}
                    {periods.map((p) => <option key={p.id} value={p.id}>{periodLabel(p, locale)}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="cs-compare">{t('cs.compareWith')}</label>
                  <select id="cs-compare" value={options.compareTo} onChange={(e) => setOptions({ ...options, compareTo: e.target.value as CompareTo })}>
                    <option value="">{t('cs.nothing')}</option>
                    {compareChoices.map((c) => <option key={c} value={c}>{compareLabel(c, locale)}</option>)}
                  </select>
                </div>
                {selected.statement !== 'BALANCE_SHEET' && (
                  <label className="check-label"><input type="checkbox" checked={options.yearToDate} onChange={(e) => setOptions({ ...options, yearToDate: e.target.checked })} /> {t('cs.ytd')}</label>
                )}
                <button type="button" className="button" disabled={busy || (!options.periodId && !options.date)} onClick={() => void run()}><Play size={16} aria-hidden="true" /> {t('cs.run')}</button>
                {mayRun && <button type="button" className="button secondary" disabled={busy || (!options.periodId && !options.date)} onClick={() => void keepRun()}><Save size={16} aria-hidden="true" /> {t('cs.runSave')}</button>}
                <button type="button" className="button secondary" disabled={!report} onClick={() => globalThis.print()}><Printer size={16} aria-hidden="true" /> {t('report.print')}</button>
              </div>

              {report && (
                <div className="report-body">
                  {!report.complete && (
                    <p className="warning-text"><TriangleAlert size={16} aria-hidden="true" /> {report.columns ? t('cs.unmappedEquity') : t('cs.unmappedAccounts')}{' '}
                      {(report.unmappedAccounts ?? []).slice(0, 8).map((a) => `${a.accountCode} ${locale === 'ar' ? arabicNames?.get(a.accountCode) ?? a.accountName : a.accountName} (${money(a.balance)})`).join(t('per.sep'))}
                      {(report.unmappedComponents ?? []).map((c) => c.name).join(t('per.sep'))}.
                    </p>
                  )}
                  {report.cash && (
                    <p className={report.cash.balanced ? 'success' : 'warning-text'}>
                      {report.cash.balanced ? <CircleCheck size={16} aria-hidden="true" /> : <TriangleAlert size={16} aria-hidden="true" />}{' '}
                      {report.cash.balanced
                        ? t('cs.cashBalanced', { opening: money(report.cash.opening), closing: money(report.cash.closing) })
                        : t('cs.cashOff', { opening: money(report.cash.opening), closing: money(report.cash.closing), difference: money(report.cash.difference) })}
                    </p>
                  )}
                  <LayoutReportView report={report} locale={locale} names={arabicNames} />
                </div>
              )}

              <div className="no-print">
              <h3 className="editor-subhead"><History size={16} aria-hidden="true" /> {t('cs.savedRuns', { code: selected.code })}</h3>
              {layoutRuns.length === 0 ? (
                <p className="muted">{t('cs.noRuns')} {mayRun ? t('cs.noRunsHint') : ''}</p>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>{t('cs.col.saved')}</th><th>{t('cs.col.window')}</th><th>{t('cs.col.version')}</th><th>{t('cs.col.fingerprint')}</th><th>{t('cs.col.check')}</th><th aria-label={t('cs.col.reproduce')} /></tr></thead>
                    <tbody>
                      {layoutRuns.map((r) => {
                        const check = checks[r.id];
                        return (
                          <tr key={r.id}>
                            <td className="date-range">{r.createdAt.slice(0, 16).replace('T', ' ')}</td>
                            <td className="date-range">{r.parameters.window.fromDate ? t('per.range', { start: r.parameters.window.fromDate, end: r.parameters.window.toDate }) : t('cs.asOfDate', { date: r.parameters.window.toDate })}</td>
                            <td>v{r.layoutVersion}</td>
                            <td><code title={r.outputHash}>{r.outputHash.slice(0, 12)}…</code></td>
                            <td>{check ? (check.matches
                              ? <span className="state tone-success">{t('cs.reproduces')}</span>
                              : <span className="state tone-warning" title={check.differences.join('\n')}>{t(check.differences.length === 1 ? 'cs.differOne' : 'cs.differMany', { n: check.differences.length })}</span>) : ''}</td>
                            <td className="row-actions"><button type="button" className="button secondary" disabled={busy} onClick={() => void reproduce(r.id)}><FileStack size={14} aria-hidden="true" /> {t('cs.reproduce')}</button></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              </div>
            </section>
          </RecordDialog>
        )}

        <p className="muted page-foot no-print">{t('cs.footBefore')}{' '}
          {([['balance-sheet', 'BALANCE_SHEET'], ['profit-and-loss', 'PROFIT_AND_LOSS'], ['cash-flow', 'CASH_FLOW'], ['changes-in-equity', 'CHANGES_IN_EQUITY']] as const).map(([href, statement], i) => (
            <Fragment key={href}>{i > 0 && t('per.sep')}<Link href={`/reports/${href}`}>{locale === 'en' ? statementLabel(statement).toLowerCase() : statementLabel(statement, locale)}</Link></Fragment>
          ))}
          {session?.entityName ? <> {t('cs.for')}{locale === 'en' ? ' ' : ''}<bdi>{session.entityName}</bdi></> : ''}.</p>
      </main>
    </div>
  );
}
