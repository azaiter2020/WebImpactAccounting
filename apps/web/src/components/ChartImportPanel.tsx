'use client';

import { Check, FileSpreadsheet, LayoutTemplate, LoaderCircle, TriangleAlert, Upload, X } from 'lucide-react';
import { useEffect, useState, type ChangeEvent, type ComponentRef } from 'react';
import { typeLabel, type AccountType } from '../lib/accounts';
import { useLocale } from './LocaleProvider';
import {
  ImportError, MAX_FILE_BYTES, importChart, importSummary, listTemplates,
  type ChartTemplate, type ImportProblem, type ImportResult, type ImportSource,
} from '../lib/coa-transfer';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const PREVIEW_ROWS = 15;

/**
 * Adds accounts from a template or a CSV file: choose, see what would be added
 * (or what stops it), then add them all at once. `onDone` gets the number added.
 */
export function ChartImportPanel({ token, entityId, chartIsEmpty, onDone, onCancel }: {
  token: string; entityId: string; chartIsEmpty: boolean; onDone: (created: number) => void; onCancel?: (() => void) | undefined;
}) {
  const { locale } = useLocale();
  const [templates, setTemplates] = useState<ChartTemplate[] | null>(null);
  const [source, setSource] = useState<ImportSource | null>(null);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [problems, setProblems] = useState<ImportProblem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    listTemplates(token).then((list) => { if (current) setTemplates(list); }, (e: unknown) => { if (current) setError(message(e, 'Unable to load the templates')); });
    return () => { current = false; };
  }, [token]);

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
      setError(message(e, 'Unable to check the accounts'));
    } finally {
      setBusy(false);
    }
  }

  async function chooseFile(event: ChangeEvent<ComponentRef<'input'>>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) { setError(`${file.name} is larger than 1 MB.`); return; }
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
      setError(message(e, 'Unable to add the accounts'));
    } finally {
      setBusy(false);
    }
  }

  const ready = preview && problems.length === 0 && preview.accounts.length > 0;
  return (
    <section className="panel import-panel" aria-labelledby="import-title">
      <div className="panel-head">
        <h2 id="import-title">{chartIsEmpty ? 'Start the chart of accounts' : 'Import accounts'}</h2>
        {onCancel && <button type="button" className="icon-button" onClick={onCancel} aria-label="Close"><X size={18} aria-hidden="true" /></button>}
      </div>
      <p className="panel-sub">
        {chartIsEmpty
          ? 'Start from a template and adjust it afterwards, or import your own chart from a CSV file.'
          : 'Add accounts from a CSV file. Parents may be accounts already in the chart; existing accounts are not changed.'}
      </p>

      <ul className="choice-list import-choices">
        {chartIsEmpty && templates?.map((t) => (
          <li key={t.code}>
            <button type="button" className="choice-card" aria-pressed={source?.kind === 'template' && source.code === t.code} disabled={busy}
              onClick={() => void check({ kind: 'template', code: t.code, name: t.name })}>
              <span className="choice-icon"><LayoutTemplate size={18} aria-hidden="true" /></span>
              <span className="choice-text">
                <strong>{t.name}</strong>
                <span>{t.accountCount} accounts · {t.description}</span>
              </span>
              {source?.kind === 'template' && source.code === t.code && <Check size={18} aria-hidden="true" />}
            </button>
          </li>
        ))}
        <li>
          <label className="choice-card file-choice" aria-disabled={busy}>
            <span className="choice-icon"><Upload size={18} aria-hidden="true" /></span>
            <span className="choice-text">
              <strong>{source?.kind === 'csv' ? source.fileName : 'Upload a CSV file'}</strong>
              <span>Columns: code, parent_code, type, name_en, name_ar, and optionally normal_balance, control, blocked, reconcile, currency, balance_sheet, profit_and_loss, cash_flow, oci. An export is a ready-made example.</span>
            </span>
            <FileSpreadsheet size={18} aria-hidden="true" />
            <input type="file" accept=".csv,text/csv" className="visually-hidden" disabled={busy} onChange={(e) => void chooseFile(e)} />
          </label>
        </li>
      </ul>

      {busy && <p className="muted"><LoaderCircle size={16} className="spin" aria-hidden="true" /> {preview ? 'Adding the accounts…' : 'Checking…'}</p>}
      {error && <p className="error" role="alert">{error}</p>}

      {preview && (
        <div className="import-preview">
          <p className={problems.length > 0 ? 'warning-text' : 'success'}>
            {problems.length > 0 && <TriangleAlert size={16} aria-hidden="true" />} {importSummary({ ...preview, problems })}
          </p>
          {problems.length > 0 ? (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Line</th><th>Code</th><th>Problem</th></tr></thead>
                <tbody>
                  {problems.slice(0, 50).map((p, i) => (
                    <tr key={`${p.line}-${i}`}><td>{p.line}</td><td><span className="account-code">{p.code || '—'}</span></td><td>{p.message}</td></tr>
                  ))}
                </tbody>
              </table>
              {problems.length > 50 && <p className="muted">And {problems.length - 50} more.</p>}
            </div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Code</th><th>Name</th><th>Type</th><th>Under</th></tr></thead>
                <tbody>
                  {preview.accounts.slice(0, PREVIEW_ROWS).map((a) => (
                    <tr key={a.code}>
                      <td><span className="account-code">{a.code}</span></td>
                      <td>{a.heading ? <strong>{a.nameEn}</strong> : a.nameEn}<span className="secondary-name">{a.nameAr}</span></td>
                      <td><span className={`type-pill type-${a.accountType.toLowerCase()}`}>{typeLabel(a.accountType as AccountType, locale)}</span></td>
                      <td>{a.parentCode ? <span className="account-code">{a.parentCode}</span> : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.accounts.length > PREVIEW_ROWS && <p className="muted table-note">And {preview.accounts.length - PREVIEW_ROWS} more.</p>}
            </div>
          )}
          <div className="actions">
            {onCancel && <button type="button" className="button secondary" onClick={onCancel} disabled={busy}>Cancel</button>}
            <button type="button" className="button" disabled={!ready || busy} onClick={() => void add()}>
              Add {preview.accounts.length} account{preview.accounts.length === 1 ? '' : 's'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
