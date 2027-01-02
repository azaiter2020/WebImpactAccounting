'use client';

import { Download, FileSpreadsheet, LoaderCircle, TriangleAlert, Upload } from 'lucide-react';
import { useEffect, useState, type ChangeEvent, type ComponentRef, type ReactNode } from 'react';
import { errorText } from '../lib/api-error';
import { CsvImportError, MAX_CSV_BYTES, csvProblemText, type CsvImportFile, type CsvImportOutcome, type CsvImportProblem } from '../lib/csv-import';
import { saveText } from '../lib/audit';
import type { Translate } from '../lib/i18n';
import { RecordDialog } from './RecordDialog';

const PROBLEM_ROWS = 50;
const PREVIEW_ROWS = 20;

/**
 * Records from a CSV file: choose it, see what it holds (or what stops it), then add it all at once.
 * The screen says how to check and import (`run`), how to show the rows, and what the texts are.
 * Choosing again with `options` changed (e.g. a default account) checks the same file again.
 */
export function CsvImportPanel<Row>({ id, t, title, sub, columns, options, optionsKey = '', run, sample, sampleName, head, row, rowKey, summary, saveLabel, onDone, onCancel }: {
  id: string; t: Translate; title: string; sub: string; columns: string;
  /** Fields above the file (e.g. the account for rows that name none). */
  options?: ReactNode;
  /** Changes when the options do: a chosen file is checked again. */
  optionsKey?: string;
  run: (file: CsvImportFile, dryRun: boolean) => Promise<CsvImportOutcome<Row>>;
  sample: () => Promise<string>; sampleName: string;
  head: ReactNode; row: (r: Row) => ReactNode; rowKey: (r: Row) => string;
  summary: (count: number) => string; saveLabel: (count: number) => string;
  onDone: (outcome: CsvImportOutcome<Row>) => void; onCancel: () => void;
}) {
  const [file, setFile] = useState<CsvImportFile | null>(null);
  const [checkedWith, setCheckedWith] = useState('');
  const [preview, setPreview] = useState<CsvImportOutcome<Row> | null>(null);
  const [problems, setProblems] = useState<CsvImportProblem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function check(next: CsvImportFile) {
    setFile(next);
    setCheckedWith(optionsKey);
    setPreview(null);
    setProblems([]);
    setError('');
    setBusy(true);
    try {
      const outcome = await run(next, true);
      setPreview(outcome);
      setProblems(outcome.problems);
    } catch (e) {
      setError(errorText(e, t, t('pimp.checkFailed')));
    } finally {
      setBusy(false);
    }
  }

  // Options changed since the file was checked: check it again with them.
  useEffect(() => {
    if (file && checkedWith !== optionsKey) void check(file);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [optionsKey]);

  async function chooseFile(event: ChangeEvent<ComponentRef<'input'>>) {
    const chosen = event.target.files?.[0];
    event.target.value = '';
    if (!chosen) return;
    if (chosen.size > MAX_CSV_BYTES) { setError(t('jimp.tooBig', { file: chosen.name })); return; }
    await check({ fileName: chosen.name, csv: await chosen.text(), idempotencyKey: globalThis.crypto.randomUUID() });
  }

  async function save() {
    if (!file || !preview || problems.length > 0) return;
    setBusy(true);
    setError('');
    try {
      onDone(await run(file, false));
    } catch (e) {
      if (e instanceof CsvImportError) setProblems(e.problems);
      setError(errorText(e, t, t('pimp.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function downloadSample() {
    try {
      saveText(sampleName, await sample());
    } catch (e) {
      setError(errorText(e, t, t('jimp.sampleFailed')));
    }
  }

  const rows = preview?.rows ?? [];
  const ready = preview && problems.length === 0 && rows.length > 0;
  return (
    <RecordDialog onClose={onCancel}>
      <section className="panel import-panel" aria-labelledby={`${id}-title`}>
        <div className="panel-head">
          <h2 id={`${id}-title`}>{title}</h2>
        </div>
        <p className="panel-sub">{sub}</p>
        {options}

        <ul className="choice-list import-choices">
          <li>
            <label className="choice-card file-choice" aria-disabled={busy}>
              <span className="choice-icon"><Upload size={18} aria-hidden="true" /></span>
              <span className="choice-text">
                <strong>{file ? file.fileName : t('jimp.upload')}</strong>
                <span>{columns}</span>
              </span>
              <FileSpreadsheet size={18} aria-hidden="true" />
              <input type="file" accept=".csv,text/csv" className="visually-hidden" disabled={busy} onChange={(e) => void chooseFile(e)} />
            </label>
          </li>
        </ul>
        <p className="muted">
          <button type="button" className="link" onClick={() => void downloadSample()}><Download size={14} aria-hidden="true" /> {t('jimp.sample')}</button>
        </p>

        {busy && <p className="muted"><LoaderCircle size={16} className="spin" aria-hidden="true" /> {preview ? t('pimp.saving') : t('jimp.checking')}</p>}
        {error && <p className="error" role="alert">{error}</p>}

        {preview && (
          <div className="import-preview">
            <p className={problems.length > 0 ? 'warning-text' : 'success'}>
              {problems.length > 0 && <TriangleAlert size={16} aria-hidden="true" />}{' '}
              {problems.length > 0 ? t(problems.length === 1 ? 'jimp.problemsOne' : 'jimp.problemsMany', { n: problems.length }) : summary(rows.length)}
            </p>
            {problems.length > 0 ? (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>{t('jimp.line')}</th><th>{t('party.code')}</th><th>{t('jimp.problem')}</th></tr></thead>
                  <tbody>
                    {problems.slice(0, PROBLEM_ROWS).map((p, i) => (
                      <tr key={`${p.line}-${i}`}><td>{p.line}</td><td><span className="account-code">{p.subject || '—'}</span></td><td>{csvProblemText(p, t)}</td></tr>
                    ))}
                  </tbody>
                </table>
                {problems.length > PROBLEM_ROWS && <p className="muted">{t('overview.andMore', { count: problems.length - PROBLEM_ROWS })}</p>}
              </div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>{head}</thead>
                  <tbody>{rows.slice(0, PREVIEW_ROWS).map((r) => <tr key={rowKey(r)}>{row(r)}</tr>)}</tbody>
                </table>
                {rows.length > PREVIEW_ROWS && <p className="muted table-note">{t('overview.andMore', { count: rows.length - PREVIEW_ROWS })}</p>}
              </div>
            )}
            <div className="actions">
              <button type="button" className="button secondary" onClick={onCancel} disabled={busy}>{t('jimp.cancel')}</button>
              <button type="button" className="button" disabled={!ready || busy} onClick={() => void save()}>{saveLabel(rows.length)}</button>
            </div>
          </div>
        )}
      </section>
    </RecordDialog>
  );
}
