'use client';

import { Download, FileSpreadsheet, LoaderCircle, TriangleAlert, Upload, X } from 'lucide-react';
import { useState, type ChangeEvent, type ComponentRef } from 'react';
import { errorText } from '../lib/api-error';
import type { Kind } from '../lib/ar-ap';
import { saveText } from '../lib/audit';
import type { Account } from '../lib/fx-revaluation';
import type { Locale, Translate } from '../lib/i18n';
import {
  MAX_PARTY_FILE_BYTES, PartyImportError, importParties, partyProblemText, samplePartyCsv,
  type PartyImportFile, type PartyImportProblem, type PartyImportResult,
} from '../lib/party-import';

const PREVIEW_ROWS = 20;
const PROBLEM_ROWS = 50;

/**
 * Customers or suppliers from a CSV file: choose the account for rows that name none, choose the
 * file, see the rows (or what stops them), then add them all at once. `onDone` gets what was added.
 */
export function PartyImportPanel({ kind, token, entityId, accounts, locale, t, onDone, onCancel }: {
  kind: Kind; token: string; entityId: string; accounts: Account[]; locale: Locale; t: Translate;
  onDone: (result: PartyImportResult) => void; onCancel: () => void;
}) {
  const [accountId, setAccountId] = useState('');
  const [file, setFile] = useState<PartyImportFile | null>(null);
  const [preview, setPreview] = useState<PartyImportResult | null>(null);
  const [problems, setProblems] = useState<PartyImportProblem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const label = (a: Account) => `${a.code} ${locale === 'ar' && a.nameAr ? a.nameAr : a.nameEn}`;

  async function check(next: PartyImportFile) {
    setFile(next);
    setPreview(null);
    setProblems([]);
    setError('');
    setBusy(true);
    try {
      const result = await importParties(token, entityId, kind, next, true);
      setPreview(result);
      setProblems(result.problems);
    } catch (e) {
      setError(errorText(e, t, t('pimp.checkFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function chooseFile(event: ChangeEvent<ComponentRef<'input'>>) {
    const chosen = event.target.files?.[0];
    event.target.value = '';
    if (!chosen) return;
    if (chosen.size > MAX_PARTY_FILE_BYTES) { setError(t('jimp.tooBig', { file: chosen.name })); return; }
    await check({ fileName: chosen.name, csv: await chosen.text(), idempotencyKey: globalThis.crypto.randomUUID(), ...(accountId ? { accountId } : {}) });
  }

  /** A different account for the whole file: check the file again with it. */
  async function chooseAccount(id: string) {
    setAccountId(id);
    if (file) {
      await check({ fileName: file.fileName, csv: file.csv, idempotencyKey: file.idempotencyKey, ...(id ? { accountId: id } : {}) });
    }
  }

  async function save() {
    if (!file || !preview || problems.length > 0) return;
    setBusy(true);
    setError('');
    try {
      onDone(await importParties(token, entityId, kind, file, false));
    } catch (e) {
      if (e instanceof PartyImportError) setProblems(e.problems);
      setError(errorText(e, t, t('pimp.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function sample() {
    try {
      saveText(`${kind === 'ar' ? 'customers' : 'suppliers'}-sample.csv`, await samplePartyCsv(token, entityId, kind));
    } catch (e) {
      setError(errorText(e, t, t('jimp.sampleFailed')));
    }
  }

  const parties = preview?.parties ?? [];
  const ready = preview && problems.length === 0 && parties.length > 0;
  return (
    <section className="panel import-panel" aria-labelledby="pimp-title">
      <div className="panel-head">
        <h2 id="pimp-title">{t(`pimp.${kind}.title`)}</h2>
        <button type="button" className="icon-button" onClick={onCancel} aria-label={t('jimp.close')}><X size={18} aria-hidden="true" /></button>
      </div>
      <p className="panel-sub">{t(`pimp.${kind}.sub`)}</p>

      <div className="field">
        <label htmlFor="pimp-account">{t(`pimp.${kind}.account`)}</label>
        <select id="pimp-account" value={accountId} disabled={busy} onChange={(e) => void chooseAccount(e.target.value)}>
          <option value="">{t('pimp.accountFromFile')}</option>
          {accounts.map((a) => <option key={a.id} value={a.id}>{label(a)}</option>)}
        </select>
      </div>

      <ul className="choice-list import-choices">
        <li>
          <label className="choice-card file-choice" aria-disabled={busy}>
            <span className="choice-icon"><Upload size={18} aria-hidden="true" /></span>
            <span className="choice-text">
              <strong>{file ? file.fileName : t('jimp.upload')}</strong>
              <span>{t(`pimp.${kind}.columns`)}</span>
            </span>
            <FileSpreadsheet size={18} aria-hidden="true" />
            <input type="file" accept=".csv,text/csv" className="visually-hidden" disabled={busy} onChange={(e) => void chooseFile(e)} />
          </label>
        </li>
      </ul>
      <p className="muted">
        <button type="button" className="link" onClick={() => void sample()}><Download size={14} aria-hidden="true" /> {t('jimp.sample')}</button>
      </p>

      {busy && <p className="muted"><LoaderCircle size={16} className="spin" aria-hidden="true" /> {preview ? t('pimp.saving') : t('jimp.checking')}</p>}
      {error && <p className="error" role="alert">{error}</p>}

      {preview && (
        <div className="import-preview">
          <p className={problems.length > 0 ? 'warning-text' : 'success'}>
            {problems.length > 0 && <TriangleAlert size={16} aria-hidden="true" />}{' '}
            {problems.length > 0
              ? t(problems.length === 1 ? 'jimp.problemsOne' : 'jimp.problemsMany', { n: problems.length })
              : t(parties.length === 1 ? `pimp.${kind}.readyOne` : `pimp.${kind}.readyMany`, { n: parties.length })}
          </p>
          {problems.length > 0 ? (
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('jimp.line')}</th><th>{t('party.code')}</th><th>{t('jimp.problem')}</th></tr></thead>
                <tbody>
                  {problems.slice(0, PROBLEM_ROWS).map((p, i) => (
                    <tr key={`${p.line}-${i}`}><td>{p.line}</td><td><span className="account-code">{p.party || '—'}</span></td><td>{partyProblemText(p, t)}</td></tr>
                  ))}
                </tbody>
              </table>
              {problems.length > PROBLEM_ROWS && <p className="muted">{t('overview.andMore', { count: problems.length - PROBLEM_ROWS })}</p>}
            </div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('party.code')}</th><th>{t('party.name')}</th><th>{t('party.usualCurrency')}</th><th>{t('pimp.terms')}</th><th>{t(`party.${kind}.account`)}</th></tr></thead>
                <tbody>
                  {parties.slice(0, PREVIEW_ROWS).map((p) => (
                    <tr key={p.code}>
                      <td><span className="account-code">{p.code}</span></td>
                      <td>{locale === 'ar' && p.nameAr ? p.nameAr : p.name}</td>
                      <td>{p.currency ?? '—'}</td>
                      <td>{p.paymentTermDays}</td>
                      <td><span className="account-code">{p.account ?? '—'}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {parties.length > PREVIEW_ROWS && <p className="muted table-note">{t('overview.andMore', { count: parties.length - PREVIEW_ROWS })}</p>}
            </div>
          )}
          <div className="actions">
            <button type="button" className="button secondary" onClick={onCancel} disabled={busy}>{t('jimp.cancel')}</button>
            <button type="button" className="button" disabled={!ready || busy} onClick={() => void save()}>
              {t(parties.length === 1 ? `pimp.${kind}.saveOne` : `pimp.${kind}.saveMany`, { n: parties.length })}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
