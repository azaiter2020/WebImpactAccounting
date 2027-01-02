'use client';

import { errorText } from '../lib/api-error';
import { Check, FileSpreadsheet, LayoutTemplate, LoaderCircle, TriangleAlert, Upload } from 'lucide-react';
import { useEffect, useState, type ChangeEvent, type ComponentRef } from 'react';
import { typeLabel, type AccountType } from '../lib/accounts';
import { useLocale } from './LocaleProvider';
import {
  ImportError, MAX_FILE_BYTES, importChart, importSummary, listTemplates,
  templateText, type ChartTemplate, type ImportProblem, type ImportResult, type ImportSource,
} from '../lib/coa-transfer';
import { RecordDialog } from './RecordDialog';

const PREVIEW_ROWS = 15;

/**
 * Adds accounts from a template or a CSV file: choose, see what would be added
 * (or what stops it), then add them all at once. `onDone` gets the number added.
 */
export function ChartImportPanel({ token, entityId, chartIsEmpty, onDone, onCancel }: {
  token: string; entityId: string; chartIsEmpty: boolean; onDone: (created: number) => void; onCancel?: (() => void) | undefined;
}) {
  const { locale, t } = useLocale();
  const [templates, setTemplates] = useState<ChartTemplate[] | null>(null);
  const [source, setSource] = useState<ImportSource | null>(null);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [problems, setProblems] = useState<ImportProblem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    listTemplates(token).then((list) => { if (current) setTemplates(list); }, (e: unknown) => { if (current) setError(errorText(e, t, t('cimp.loadFailed'))); });
    return () => { current = false; };
  }, [token, t]);

  async function check(next: ImportSource) {
    setSource(next);
    setPreview(null);
    setProblems([]);
    setError('');
    setBusy(true);
    try {
      const result = await importChart(token, entityId, next, true);
      setPreview(result);
      setProblems(result.problems);
    } catch (e) {
      setError(errorText(e, t, t('cimp.checkFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function chooseFile(event: ChangeEvent<ComponentRef<'input'>>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) { setError(t('cimp.tooBig', { file: file.name })); return; }
    await check({ kind: 'csv', fileName: file.name, text: await file.text() });
  }

  async function add() {
    if (!source || !preview || problems.length > 0) return;
    setBusy(true);
    setError('');
    try {
      const result = await importChart(token, entityId, source, false);
      onDone(result.created);
    } catch (e) {
      if (e instanceof ImportError) setProblems(e.problems);
      setError(errorText(e, t, t('cimp.addFailed')));
    } finally {
      setBusy(false);
    }
  }

  const ready = preview && problems.length === 0 && preview.accounts.length > 0;
  const first = (a: { nameEn: string; nameAr: string }) => (locale === 'ar' ? a.nameAr || a.nameEn : a.nameEn);
  const second = (a: { nameEn: string; nameAr: string }) => (locale === 'ar' ? a.nameEn : a.nameAr);
  const panel = (
    <section className="panel import-panel" aria-labelledby="import-title">
      <div className="panel-head">
        <h2 id="import-title">{chartIsEmpty ? t('cimp.titleStart') : t('cimp.titleImport')}</h2>
      </div>
      <p className="panel-sub">
        {chartIsEmpty ? t('cimp.subStart') : t('cimp.subImport')}
      </p>

      <ul className="choice-list import-choices">
        {chartIsEmpty && templates?.map((tpl) => {
          const text = templateText(tpl, locale);
          return (
            <li key={tpl.code}>
              <button type="button" className="choice-card" aria-pressed={source?.kind === 'template' && source.code === tpl.code} disabled={busy}
                onClick={() => void check({ kind: 'template', code: tpl.code, name: text.name })}>
                <span className="choice-icon"><LayoutTemplate size={18} aria-hidden="true" /></span>
                <span className="choice-text">
                  <strong>{text.name}{tpl.draft && <span className="tag warn draft-tag" title={t('cimp.draftNote')}>{t('cimp.draft')}</span>}</strong>
                  <span>{t('cimp.accounts', { n: tpl.accountCount })} · {text.description}</span>
                </span>
                {source?.kind === 'template' && source.code === tpl.code && <Check size={18} aria-hidden="true" />}
              </button>
            </li>
          );
        })}
        <li>
          <label className="choice-card file-choice" aria-disabled={busy}>
            <span className="choice-icon"><Upload size={18} aria-hidden="true" /></span>
            <span className="choice-text">
              <strong>{source?.kind === 'csv' ? source.fileName : t('cimp.upload')}</strong>
              <span>{t('cimp.columns')}</span>
            </span>
            <FileSpreadsheet size={18} aria-hidden="true" />
            <input type="file" accept=".csv,text/csv" className="visually-hidden" disabled={busy} onChange={(e) => void chooseFile(e)} />
          </label>
        </li>
      </ul>

      {busy && <p className="muted"><LoaderCircle size={16} className="spin" aria-hidden="true" /> {preview ? t('cimp.adding') : t('cimp.checking')}</p>}
      {error && <p className="error" role="alert">{error}</p>}

      {preview && (
        <div className="import-preview">
          <p className={problems.length > 0 ? 'warning-text' : 'success'}>
            {problems.length > 0 && <TriangleAlert size={16} aria-hidden="true" />} {importSummary({ ...preview, problems }, locale)}
          </p>
          {problems.length > 0 ? (
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('cimp.line')}</th><th>{t('cimp.code')}</th><th>{t('cimp.problem')}</th></tr></thead>
                <tbody>
                  {problems.slice(0, 50).map((p, i) => (
                    <tr key={`${p.line}-${i}`}><td>{p.line}</td><td><span className="account-code">{p.code || '—'}</span></td><td>{p.message}</td></tr>
                  ))}
                </tbody>
              </table>
              {problems.length > 50 && <p className="muted">{t('overview.andMore', { count: problems.length - 50 })}</p>}
            </div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('cimp.code')}</th><th>{t('cimp.name')}</th><th>{t('cimp.type')}</th><th>{t('cimp.under')}</th></tr></thead>
                <tbody>
                  {preview.accounts.slice(0, PREVIEW_ROWS).map((a) => (
                    <tr key={a.code}>
                      <td><span className="account-code">{a.code}</span></td>
                      <td>{a.heading ? <strong>{first(a)}</strong> : first(a)}<span className="secondary-name" dir={locale === 'ar' ? 'ltr' : 'rtl'}>{second(a)}</span></td>
                      <td><span className={`type-pill type-${a.accountType.toLowerCase()}`}>{typeLabel(a.accountType as AccountType, locale)}</span></td>
                      <td>{a.parentCode ? <span className="account-code">{a.parentCode}</span> : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.accounts.length > PREVIEW_ROWS && <p className="muted table-note">{t('overview.andMore', { count: preview.accounts.length - PREVIEW_ROWS })}</p>}
            </div>
          )}
          <div className="actions">
            {onCancel && <button type="button" className="button secondary" onClick={onCancel} disabled={busy}>{t('cimp.cancel')}</button>}
            <button type="button" className="button" disabled={!ready || busy} onClick={() => void add()}>
              {t(preview.accounts.length === 1 ? 'cimp.addButtonOne' : 'cimp.addButtonMany', { n: preview.accounts.length })}
            </button>
          </div>
        </div>
      )}
    </section>
  );
  // The first chart is loaded on the page, which has nothing else to show yet.
  return onCancel ? <RecordDialog onClose={onCancel}>{panel}</RecordDialog> : panel;
}
