'use client';

import { useState } from 'react';
import type { Kind } from '../lib/ar-ap';
import type { CsvImportOutcome } from '../lib/csv-import';
import type { Account } from '../lib/fx-revaluation';
import type { Locale, Translate } from '../lib/i18n';
import { importParties, samplePartyCsv, type ImportedParty } from '../lib/party-import';
import { CsvImportPanel } from './CsvImportPanel';

/** Customers or suppliers from a CSV file, with the control account for rows that name none. */
export function PartyImportPanel({ kind, token, entityId, accounts, locale, t, onDone, onCancel }: {
  kind: Kind; token: string; entityId: string; accounts: Account[]; locale: Locale; t: Translate;
  onDone: (outcome: CsvImportOutcome<ImportedParty>) => void; onCancel: () => void;
}) {
  const [accountId, setAccountId] = useState('');
  const label = (a: Account) => `${a.code} ${locale === 'ar' && a.nameAr ? a.nameAr : a.nameEn}`;
  return (
    <CsvImportPanel<ImportedParty> id="pimp" t={t}
      title={t(`pimp.${kind}.title`)} sub={t(`pimp.${kind}.sub`)} columns={t(`pimp.${kind}.columns`)}
      options={(
        <div className="field">
          <label htmlFor="pimp-account">{t(`pimp.${kind}.account`)}</label>
          <select id="pimp-account" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">{t('pimp.accountFromFile')}</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{label(a)}</option>)}
          </select>
        </div>
      )}
      optionsKey={accountId}
      run={(file, dryRun) => importParties(token, entityId, kind, file, accountId, dryRun)}
      sample={() => samplePartyCsv(token, entityId, kind)} sampleName={`${kind === 'ar' ? 'customers' : 'suppliers'}-sample.csv`}
      head={<tr><th>{t('party.code')}</th><th>{t('party.name')}</th><th>{t('party.usualCurrency')}</th><th>{t('pimp.terms')}</th><th>{t(`party.${kind}.account`)}</th></tr>}
      rowKey={(p) => p.code}
      row={(p) => (
        <>
          <td><span className="account-code">{p.code}</span></td>
          <td>{locale === 'ar' && p.nameAr ? p.nameAr : p.name}</td>
          <td>{p.currency ?? '—'}</td>
          <td>{p.paymentTermDays}</td>
          <td><span className="account-code">{p.account ?? '—'}</span></td>
        </>
      )}
      summary={(n) => t(n === 1 ? `pimp.${kind}.readyOne` : `pimp.${kind}.readyMany`, { n })}
      saveLabel={(n) => t(n === 1 ? `pimp.${kind}.saveOne` : `pimp.${kind}.saveMany`, { n })}
      onDone={onDone} onCancel={onCancel} />
  );
}
