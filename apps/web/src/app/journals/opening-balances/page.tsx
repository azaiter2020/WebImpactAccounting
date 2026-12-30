'use client';

import { FileSpreadsheet, Upload } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AppLink } from '../../../components/AppLink';
import { CsvImportPanel } from '../../../components/CsvImportPanel';
import { EmptyState } from '../../../components/EmptyState';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { useSession } from '../../../components/SessionProvider';
import { SessionNotice } from '../../../components/SessionNotice';
import { Sidebar } from '../../../components/Sidebar';
import { useRecordInAddress } from '../../../components/useRecordInAddress';
import { useShownRecord } from '../../../components/useShownRecord';
import { can, canOpen } from '../../../lib/access';
import { formatAmount, isZeroAmount } from '../../../lib/amounts';
import { errorText } from '../../../lib/api-error';
import { csvProblemText } from '../../../lib/csv-import';
import { listAccounts, type Account } from '../../../lib/fx-revaluation';
import { quantityText } from '../../../lib/inventory';
import {
  OPENING_KINDS, clearingAccounts, deleteOpening, getOpening, lastMonthEnd, listOpenings, loadOpening, openingActions, openingSample, postOpening,
  type OpeningBatch, type OpeningBatchDetail, type OpeningKind, type OpeningList, type OpeningOptions, type OpeningRow,
} from '../../../lib/opening-balances';
import { localToday } from '../../../lib/periods';

const ROWS_SHOWN = 200;

export default function OpeningBalancesPage() {
  const { token, entityId, access, session } = useSession();
  const { locale, t } = useLocale();
  const userId = session?.user?.id ?? null;
  const [list, setList] = useState<OpeningList | null>(null);
  const [selected, setSelected] = useState<OpeningBatchDetail | null>(null);
  const recordPanel = useShownRecord(selected?.id);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [options, setOptions] = useState<OpeningOptions | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const allowed = canOpen('/journals/opening-balances', access);

  const reload = useCallback(async () => {
    if (!entityId) return;
    setList(await listOpenings(token, entityId));
  }, [token, entityId]);

  useEffect(() => {
    if (!entityId || !allowed) return;
    reload().catch((e: unknown) => setError(errorText(e, t, t('opn.loadFailed'))));
  }, [entityId, allowed, reload, t]);

  useRecordInAddress(Boolean(token && entityId), (id) => {
    getOpening(token, entityId, id).then(setSelected, () => { /* Then the list shows. */ });
  });

  const name = (a: { nameEn: string; nameAr?: string | null }) => (locale === 'ar' && a.nameAr ? a.nameAr : a.nameEn);

  async function startLoad() {
    setError('');
    setNotice('');
    setSelected(null);
    try {
      if (accounts.length === 0) setAccounts(await listAccounts(token, entityId));
      // The next file usually has the date and account of the last one.
      const last = list?.batches[0];
      setOptions({ kind: 'CUSTOMER_INVOICES', openingDate: last?.openingDate ?? lastMonthEnd(localToday(new Date())), clearingAccountId: last?.clearingAccount.id ?? '' });
    } catch (e) {
      setError(errorText(e, t, t('opn.loadFailed')));
    }
  }

  async function open(id: string) {
    setError('');
    setNotice('');
    setOptions(null);
    try {
      setSelected(await getOpening(token, entityId, id));
    } catch (e) {
      setError(errorText(e, t, t('opn.loadFailed')));
    }
  }

  async function act(batch: OpeningBatch, action: 'post' | 'delete') {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (action === 'post') {
        await postOpening(token, entityId, batch.id);
        setSelected(await getOpening(token, entityId, batch.id));
      } else {
        await deleteOpening(token, entityId, batch.id);
        setSelected(null);
      }
      setNotice(t(action === 'post' ? 'opn.posted' : 'opn.deleted', { file: batch.fileName }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t(action === 'post' ? 'opn.postFailed' : 'opn.deleteFailed')));
    } finally {
      setBusy(false);
    }
  }

  const loadButton = can(access, 'loadOpeningBalances') && !options
    ? <button className="button" type="button" disabled={!entityId} onClick={() => void startLoad()}><Upload size={16} aria-hidden="true" /> {t('opn.load')}</button>
    : undefined;

  if (!allowed) {
    return (
      <div className="shell">
        <Sidebar active="opening-balances" />
        <main className="main"><PageHeader screen="opening-balances" title="Opening balances" /></main>
      </div>
    );
  }

  const actions = selected ? openingActions(selected, access, userId) : [];
  const status = (b: OpeningBatch) => <span className={`state ${b.status === 'POSTED' ? 'tone-success' : 'tone-warning'}`}>{t(`opn.status.${b.status}`)}</span>;

  return (
    <div className="shell">
      <Sidebar active="opening-balances" />
      <main className="main">
        <PageHeader screen="opening-balances" title="Opening balances" actions={loadButton} />
        <SessionNotice />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {options && (
          <CsvImportPanel<OpeningRow> id="opn" t={t}
            title={t('opn.load')} sub={t('opn.loadSub')} columns={t(`opn.columns.${options.kind}`)}
            options={<LoadOptions options={options} accounts={accounts} name={name} onChange={setOptions} />}
            optionsKey={`${options.kind}|${options.openingDate}|${options.clearingAccountId}`}
            run={(file, dryRun) => loadOpening(token, entityId, options, file, dryRun, t('opn.chooseFirst'))}
            sample={() => openingSample(token, entityId, options.kind)} sampleName={`opening-${options.kind.toLowerCase().replace('_', '-')}-sample.csv`}
            head={<RowHead kind={options.kind} />} rowKey={(r) => String(r.line)} row={(r) => <RowCells kind={options.kind} r={r} />}
            summary={(n) => t(n === 1 ? 'opn.readyOne' : 'opn.readyMany', { n })} saveLabel={() => t('opn.save')}
            onDone={() => {
              setOptions(null);
              setNotice(t('opn.saved'));
              reload().catch((e: unknown) => setError(errorText(e, t, t('opn.loadFailed'))));
            }}
            onCancel={() => setOptions(null)} />
        )}

        {selected && !options && (
          <section ref={recordPanel} className="panel run-view">
            <div className="panel-head"><h2>{t(`opn.kind.${selected.kind}`)} · <bdi>{selected.fileName}</bdi></h2>{status(selected)}</div>
            <dl className="facts">
              <div><dt>{t('opn.date')}</dt><dd>{selected.openingDate}</dd></div>
              <div><dt>{t('opn.clearing')}</dt><dd>{selected.clearingAccount.code} {name(selected.clearingAccount)}</dd></div>
              <div><dt>{t('opn.total')}</dt><dd className="number">{formatAmount(selected.total)} {list?.currency}</dd></div>
              <div><dt>{t('opn.loadedBy')}</dt><dd>{selected.createdBy.name ?? '—'} ({selected.createdAt.slice(0, 10)})</dd></div>
              {selected.postedBy && <div><dt>{t('opn.postedBy')}</dt><dd>{selected.postedBy.name ?? '—'} ({selected.postedAt?.slice(0, 10)})</dd></div>}
              {selected.journals.length > 0 && (
                <div><dt>{t('opn.journals')}</dt><dd>{selected.journals.map((j) => <span key={j.id}><AppLink href={`/journals?id=${encodeURIComponent(j.id)}`}>{j.number}</AppLink> </span>)}</dd></div>
              )}
            </dl>
            {selected.problems.length > 0 && (
              <div role="note">
                <p className="warning-text">{t('opn.changedSince')}</p>
                <ul>{selected.problems.slice(0, 20).map((p, i) => <li key={`${p.line}-${i}`}>{t('jimp.line')} {p.line}: {csvProblemText(p, t)}</li>)}</ul>
              </div>
            )}
            {selected.status === 'DRAFT' && can(access, 'postOpeningBalances') && !actions.includes('post') && <p className="muted">{t('opn.notYours')}</p>}
            <div className="actions">
              {actions.includes('post') && (
                <button className="button" type="button" disabled={busy || selected.problems.length > 0} onClick={() => void act(selected, 'post')}>{t('opn.post')}</button>
              )}
              {actions.includes('delete') && <button className="button secondary" type="button" disabled={busy} onClick={() => void act(selected, 'delete')}>{t('opn.delete')}</button>}
              <button className="button secondary" type="button" onClick={() => setSelected(null)}>{t('opn.close')}</button>
            </div>
            <h3>{t('opn.rows')}</h3>
            <div className="table-wrap">
              <table>
                <thead><RowHead kind={selected.kind} /></thead>
                <tbody>{selected.rows.slice(0, ROWS_SHOWN).map((r) => <tr key={r.line}><RowCells kind={selected.kind} r={r} /></tr>)}</tbody>
              </table>
              {selected.rows.length > ROWS_SHOWN && <p className="muted table-note">{t('overview.andMore', { count: selected.rows.length - ROWS_SHOWN })}</p>}
            </div>
          </section>
        )}

        {list && list.clearing.length > 0 && (
          <section className="panel">
            <h2>{t('opn.clearingTitle')}</h2>
            <p className="panel-sub">{t('opn.clearingSub')}</p>
            <dl className="facts">
              {list.clearing.map((c) => ({ ...c, waiting: list.batches.filter((b) => b.status === 'DRAFT' && b.clearingAccount.id === c.id).length })).map((c) => (
                <div key={c.id}>
                  <dt>{c.code} {name(c)}</dt>
                  <dd className="number">
                    {isZeroAmount(c.balance) ? (c.waiting > 0 ? t('opn.clearingZeroWaiting', { count: c.waiting }) : t('opn.clearingZero'))
                      : t(c.balance.startsWith('-') ? 'opn.clearingCredit' : 'opn.clearingDebit', { amount: formatAmount(c.balance.replace(/^-/, '')), currency: list.currency })}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        )}

        <section className="panel">
          <h2>{t('opn.listTitle')} {list && <span className="tab-count">{list.batches.length}</span>}</h2>
          {!list && entityId && !error && <p className="empty">{t('opn.loading')}</p>}
          {list && list.batches.length === 0 && <EmptyState icon={FileSpreadsheet} title={t('opn.emptyTitle')} action={loadButton}>{t('opn.emptyBody')}</EmptyState>}
          {list && list.batches.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('opn.file')}</th><th>{t('opn.kind')}</th><th>{t('opn.date')}</th><th className="number">{t('opn.rows')}</th>
                    <th className="number">{t('opn.total')}</th><th>{t('opn.loadedBy')}</th><th>{t('opn.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.batches.map((b) => (
                    <tr key={b.id} className={selected?.id === b.id ? 'selected' : undefined}>
                      <td><button className="link-button" type="button" onClick={() => void open(b.id)}><bdi>{b.fileName}</bdi></button></td>
                      <td>{t(`opn.kind.${b.kind}`)}</td>
                      <td className="nowrap">{b.openingDate}</td>
                      <td className="number">{b.rowCount}</td>
                      <td className="number">{formatAmount(b.total)}</td>
                      <td>{b.createdBy.name ?? '—'}</td>
                      <td>{status(b)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function LoadOptions({ options, accounts, name, onChange }: {
  options: OpeningOptions; accounts: Account[]; name: (a: Account) => string; onChange: (o: OpeningOptions) => void;
}) {
  const { t } = useLocale();
  return (
    <>
    <div className="form">
      <div className="field">
        <label htmlFor="opn-kind">{t('opn.kind')}</label>
        <select id="opn-kind" value={options.kind} onChange={(e) => onChange({ ...options, kind: e.target.value as OpeningKind })}>
          {OPENING_KINDS.map((k) => <option key={k} value={k}>{t(`opn.kind.${k}`)}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="opn-date">{t('opn.date')}</label>
        <input id="opn-date" type="date" required aria-describedby="opn-date-hint" value={options.openingDate} onChange={(e) => onChange({ ...options, openingDate: e.target.value })} />
        <small id="opn-date-hint" className="muted">{t('opn.dateHint')}</small>
      </div>
      <div className="field">
        <label htmlFor="opn-account">{t('opn.clearing')}</label>
        <select id="opn-account" required aria-describedby="opn-account-hint" value={options.clearingAccountId} onChange={(e) => onChange({ ...options, clearingAccountId: e.target.value })}>
          <option value="">{t('opn.chooseAccount')}</option>
          {clearingAccounts(accounts, options.openingDate).map((a) => <option key={a.id} value={a.id}>{a.code} {name(a)}</option>)}
        </select>
        <small id="opn-account-hint" className="muted">{t('opn.clearingHint')}</small>
      </div>
    </div>
    <p className="muted">{t(`opn.hint.${options.kind}`)}</p>
    </>
  );
}

function RowHead({ kind }: { kind: OpeningKind }) {
  const { t } = useLocale();
  if (kind === 'STOCK') return <tr><th>{t('opn.col.item')}</th><th>{t('opn.col.name')}</th><th className="number">{t('opn.col.quantity')}</th><th className="number">{t('opn.col.value')}</th></tr>;
  if (kind === 'ASSETS') {
    return (
      <tr>
        <th>{t('opn.col.asset')}</th><th>{t('opn.col.name')}</th><th>{t('opn.col.acquired')}</th><th className="number">{t('opn.col.cost')}</th>
        <th className="number">{t('opn.col.depreciation')}</th><th className="number">{t('opn.col.bookValue')}</th>
      </tr>
    );
  }
  return (
    <tr>
      <th>{t('opn.col.invoice')}</th><th>{t(kind === 'CUSTOMER_INVOICES' ? 'opn.col.customer' : 'opn.col.supplier')}</th><th>{t('opn.col.date')}</th><th>{t('opn.col.due')}</th>
      <th className="number">{t('opn.col.unpaid')}</th><th className="number">{t('opn.col.companyCurrency')}</th>
    </tr>
  );
}

function RowCells({ kind, r }: { kind: OpeningKind; r: OpeningRow }) {
  const { t } = useLocale();
  const reference = <td><span className="account-code">{r.reference}</span></td>;
  if (kind === 'STOCK') return <>{reference}<td>{r.name}</td><td className="number">{quantityText(r.quantity ?? '0')}</td><td className="number">{formatAmount(r.total)}</td></>;
  if (kind === 'ASSETS') {
    return (
      <>
        {reference}<td>{r.name}</td><td className="nowrap">{r.date}</td><td className="number">{formatAmount(r.amount)}</td>
        <td className="number">{formatAmount(r.depreciation ?? '0')}</td><td className="number">{formatAmount(r.total)}</td>
      </>
    );
  }
  return (
    <>
      {reference}<td>{r.name}</td><td className="nowrap">{r.date}</td><td className="nowrap">{r.dueDate ?? <span className="muted">{t('opn.credit')}</span>}</td>
      <td className="number">{formatAmount(r.amount)} {r.currency}</td><td className="number">{formatAmount(r.total)}</td>
    </>
  );
}
