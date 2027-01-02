'use client';

import { Download, FileSpreadsheet, LoaderCircle, TriangleAlert, Upload } from 'lucide-react';
import { useEffect, useState, type ChangeEvent, type ComponentRef } from 'react';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import { saveText } from '../lib/audit';
import type { Locale, Translate } from '../lib/i18n';
import {
  JournalImportError, MAX_IMPORT_BYTES, importJournals, importTotal, listJournalImports, problemText, sampleJournalCsv,
  type JournalImportFile, type JournalImportProblem, type JournalImportResult, type PastImport,
} from '../lib/journal-import';
import { RecordDialog } from './RecordDialog';

const PREVIEW_ROWS = 20;
const PROBLEM_ROWS = 50;

/**
 * Journals from a CSV file: choose it, see the journals it holds (or what stops them),
 * then save them all as drafts. `onDone` gets what was saved.
 */
export function JournalImportPanel({ token, entityId, locale, t, onDone, onCancel }: {
  token: string; entityId: string; locale: Locale; t: Translate;
  onDone: (result: JournalImportResult) => void; onCancel: () => void;
}) {
  const [file, setFile] = useState<JournalImportFile | null>(null);
  const [preview, setPreview] = useState<JournalImportResult | null>(null);
  const [problems, setProblems] = useState<JournalImportProblem[]>([]);
  const [past, setPast] = useState<PastImport[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    listJournalImports(token, entityId).then((list) => { if (current) setPast(list); }, () => { /* The history is extra: leave it out. */ });
    return () => { current = false; };
  }, [token, entityId]);

  async function chooseFile(event: ChangeEvent<ComponentRef<'input'>>) {
    const chosen = event.target.files?.[0];
    event.target.value = '';
    if (!chosen) return;
    if (chosen.size > MAX_IMPORT_BYTES) { setError(t('jimp.tooBig', { file: chosen.name })); return; }
    const next = { fileName: chosen.name, csv: await chosen.text(), idempotencyKey: globalThis.crypto.randomUUID() };
    setFile(next);
    setPreview(null);
    setProblems([]);
    setError('');
    setBusy(true);
    try {
      const result = await importJournals(token, entityId, next, true);
      setPreview(result);
      setProblems(result.problems);
    } catch (e) {
      setError(errorText(e, t, t('jimp.checkFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!file || !preview || problems.length > 0) return;
    setBusy(true);
    setError('');
    try {
      onDone(await importJournals(token, entityId, file, false));
    } catch (e) {
      if (e instanceof JournalImportError) setProblems(e.problems);
      setError(errorText(e, t, t('jimp.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function sample() {
    try {
      saveText('journal-import-sample.csv', await sampleJournalCsv(token, entityId));
    } catch (e) {
      setError(errorText(e, t, t('jimp.sampleFailed')));
    }
  }

  const journals = preview?.journals ?? [];
  const ready = preview && problems.length === 0 && journals.length > 0;
  const when = (at: string) => new Date(at).toLocaleString(locale === 'ar' ? 'ar-LB' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <RecordDialog onClose={onCancel}>
      <section className="panel import-panel" aria-labelledby="jimp-title">
        <div className="panel-head">
          <h2 id="jimp-title">{t('jimp.title')}</h2>
        </div>
        <p className="panel-sub">{t('jimp.sub')}</p>

        <ul className="choice-list import-choices">
          <li>
            <label className="choice-card file-choice" aria-disabled={busy}>
              <span className="choice-icon"><Upload size={18} aria-hidden="true" /></span>
              <span className="choice-text">
                <strong>{file ? file.fileName : t('jimp.upload')}</strong>
                <span>{t('jimp.columns')}</span>
              </span>
              <FileSpreadsheet size={18} aria-hidden="true" />
              <input type="file" accept=".csv,text/csv" className="visually-hidden" disabled={busy} onChange={(e) => void chooseFile(e)} />
            </label>
          </li>
        </ul>
        <p className="muted">
          <button type="button" className="link" onClick={() => void sample()}><Download size={14} aria-hidden="true" /> {t('jimp.sample')}</button>
          {' · '}{t('jimp.rules')}
        </p>

        {busy && <p className="muted"><LoaderCircle size={16} className="spin" aria-hidden="true" /> {preview ? t('jimp.saving') : t('jimp.checking')}</p>}
        {error && <p className="error" role="alert">{error}</p>}

        {preview && (
          <div className="import-preview">
            <p className={problems.length > 0 ? 'warning-text' : 'success'}>
              {problems.length > 0 && <TriangleAlert size={16} aria-hidden="true" />}{' '}
              {problems.length > 0
                ? t(problems.length === 1 ? 'jimp.problemsOne' : 'jimp.problemsMany', { n: problems.length })
                : t(journals.length === 1 ? 'jimp.readyOne' : 'jimp.readyMany', { n: journals.length, total: formatAmount(importTotal(journals)) })}
            </p>
            {problems.length > 0 ? (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>{t('jimp.line')}</th><th>{t('jimp.journal')}</th><th>{t('jimp.problem')}</th></tr></thead>
                  <tbody>
                    {problems.slice(0, PROBLEM_ROWS).map((p, i) => (
                      <tr key={`${p.line}-${i}`}><td>{p.line}</td><td><span className="account-code">{p.journal || '—'}</span></td><td>{problemText(p, t)}</td></tr>
                    ))}
                  </tbody>
                </table>
                {problems.length > PROBLEM_ROWS && <p className="muted">{t('overview.andMore', { count: problems.length - PROBLEM_ROWS })}</p>}
              </div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>{t('jimp.journal')}</th><th>{t('jimp.date')}</th><th>{t('jimp.description')}</th><th>{t('jimp.currency')}</th><th>{t('jimp.lines')}</th><th className="amount">{t('jimp.amount')}</th></tr></thead>
                  <tbody>
                    {journals.slice(0, PREVIEW_ROWS).map((j) => (
                      <tr key={j.reference}>
                        <td><span className="account-code">{j.reference}</span></td>
                        <td>{j.date}</td>
                        <td>{j.description}</td>
                        <td>{j.currency}</td>
                        <td>{j.lines}</td>
                        <td className="amount">{formatAmount(j.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {journals.length > PREVIEW_ROWS && <p className="muted table-note">{t('overview.andMore', { count: journals.length - PREVIEW_ROWS })}</p>}
              </div>
            )}
            <div className="actions">
              <button type="button" className="button secondary" onClick={onCancel} disabled={busy}>{t('jimp.cancel')}</button>
              <button type="button" className="button" disabled={!ready || busy} onClick={() => void save()}>
                {t(journals.length === 1 ? 'jimp.saveOne' : 'jimp.saveMany', { n: journals.length })}
              </button>
            </div>
          </div>
        )}

        {past && past.length > 0 && (
          <details className="import-history">
            <summary>{t('jimp.history', { n: past.length })}</summary>
            <ul>
              {past.slice(0, 10).map((p) => (
                <li key={p.id}>
                  <strong>{p.fileName}</strong> · {t('jimp.historyLine', { journals: p.journals, lines: p.lines, who: p.createdBy.name, when: when(p.createdAt) })}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
    </RecordDialog>
  );
}
