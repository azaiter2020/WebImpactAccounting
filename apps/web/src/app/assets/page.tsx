'use client';

import { Building, CircleDollarSign, Download, Package, Plus, Printer } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { ScreenMessage } from '../../components/ScreenMessage';
import { FormDialog } from '../../components/FormDialog';
import { AssetLedgerPanel, AssetSchedulePanel, CategoriesPanel, DisposeForm, ImpairForm, ImpairmentsList } from '../../components/AssetWork';
import { AttachmentsPanel } from '../../components/AttachmentsPanel';
import { AssetPlacementPanel } from '../../components/AssetPlacement';
import { AssetUsagePanel } from '../../components/AssetUsage';
import { AssetCountsPanel } from '../../components/AssetCounts';
import { DepreciationRunsPanel } from '../../components/AssetDepreciation';
import { RecordHistory } from '../../components/RecordHistory';
import { EmptyState } from '../../components/EmptyState';
import { LoadProblem } from '../../components/LoadProblem';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { useSeries } from '../../components/useSeries';
import { Sidebar } from '../../components/Sidebar';
import { StatTile } from '../../components/StatTile';
import { can } from '../../lib/access';
import { assetCardPrintHref } from '../../lib/asset-card-print';
import { formatAmount, sumAmounts, typedAmount } from '../../lib/amounts';
import { errorText } from '../../lib/api-error';
import {
  assetRegisterCsv, filterRegister, listCategories, loadAssetReconciliation, placementParts, registerChoices, REGISTER_NONE,
  type AssetCategory, type AssetPlacement, type AssetReconciliation, type RegisterFilter,
} from '../../lib/assets';
import { addToEntity, newRecordKey, readEntityPart } from '../../lib/entity-calls';
import { accountName, postableAccounts } from '../../lib/fx-revaluation';
import { today } from '../../lib/reconciliation';
import { useAccounts } from '../../lib/use-accounts';
import { useLatest, useLoads } from '../../lib/use-loads';
import { RecordDialog } from '../../components/RecordDialog';

type SummaryItem = { id: string; name?: string; status?: string; [key: string]: unknown };
const ASSET_TONE = { ACTIVE: 'tone-success', DRAFT: 'tone-neutral', FULLY_DEPRECIATED: 'tone-info', DISPOSED: 'tone-neutral', IMPAIRED: 'tone-warning' } as const;
const amount = (value: unknown) => formatAmount(String(value ?? 0));
const text = (value: unknown) => (value === null || value === undefined ? '' : String(value));
const words = (value: unknown) => text(value).charAt(0) + text(value).slice(1).toLowerCase().replace(/_/g, ' ');

/** The entity's fixed assets: the register, categories, depreciation, counts and their agreement with the ledger. */
export default function AssetsPage() {
  const { token, entityId, access } = useSession();
  const mayRead = can(access, 'readAssets');
  const [assets, setAssets] = useState<SummaryItem[]>([]);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  // One key per asset being registered: trying again after a lost reply finds it instead of registering a second one.
  const assetKey = useRef<string | null>(null);
  // The category chosen in the asset form: one depreciated by units asks for the total units.
  const [assetCategory, setAssetCategory] = useState('');
  const byUnits = (categories: AssetCategory[] | null) => categories?.find((c) => c.id === assetCategory)?.depreciation_method === 'UNITS_OF_PRODUCTION';
  const [disposing, setDisposing] = useState<string | null>(null);
  // A write-off started from an asset count is dated that count's day.
  const [disposeDate, setDisposeDate] = useState<string | undefined>(undefined);
  // Bumped after a disposal or impairment so an open asset count shows the asset's new state.
  const [assetsChanged, setAssetsChanged] = useState(0);
  const [impairing, setImpairing] = useState<string | null>(null);
  const [reversing, setReversing] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const [registerFilter, setRegisterFilter] = useState<RegisterFilter>({ branchId: '', custodianId: '' });
  const [categories, setCategories] = useState<AssetCategory[] | null>(null);
  const [asOf, setAsOf] = useState(today);
  const [assetRec, setAssetRec] = useState<AssetReconciliation | null | undefined>(undefined);
  const { t, locale } = useLocale();
  const loads = useLoads();
  const { settle, watch } = loads;
  const accounts = useAccounts(token, entityId, watch);
  const notify = (text: string, ok: boolean) => setMessage({ text, ok });

  /** Kept as it was when it cannot be loaded, and the page says so. */
  const loadAssets = useCallback(async () => {
    if (!entityId || !mayRead) return;
    const body = await settle('assets', readEntityPart(token, entityId, 'assets'), null);
    if (body) setAssets(body['assets'] ?? []);
  }, [entityId, token, mayRead, settle]);
  useEffect(() => { void loadAssets(); }, [loadAssets]);

  const loadCategories = useCallback(async () => {
    if (!entityId || !mayRead) return;
    setCategories(await settle('listCategories', listCategories(token, entityId), []));
  }, [entityId, token, mayRead, settle]);
  useEffect(() => { void loadCategories(); }, [loadCategories]);

  const begin = useLatest();
  const loadAssetRec = useCallback(async () => {
    if (!entityId || !asOf || !mayRead) return;
    const latest = begin();
    const found = await settle('loadAssetReconciliation', loadAssetReconciliation(token, entityId, asOf), null);
    if (latest()) setAssetRec(found);
  }, [entityId, token, asOf, mayRead, settle, begin]);
  useEffect(() => { void loadAssetRec(); }, [loadAssetRec]);

  async function submitAsset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Kept: React clears the event after an await.
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setMessage(null);
    setSaving(true);
    try {
      const made = await addToEntity(token, entityId, 'assets', {
        categoryId: String(form.get('categoryId') || ''),
        assetNumber: form.get('assetNumber'),
        name: form.get('name'),
        acquisitionDate: form.get('acquisitionDate'),
        inServiceDate: form.get('inServiceDate'),
        // Decimal strings, exact (gap G-14).
        acquisitionCost: typedAmount(String(form.get('acquisitionCost') ?? '')),
        residualValue: typedAmount(String(form.get('residualValue') ?? '')),
        ...(form.get('totalUnits') ? { totalUnits: Number(form.get('totalUnits')) } : {}),
        ...(form.get('creditAccountId') ? { creditAccountId: String(form.get('creditAccountId')) } : {}),
        idempotencyKey: (assetKey.current ??= newRecordKey()),
      }, t('p4.assetFailed'));
      assetKey.current = null;
      formElement.reset();
      setAdding(false);
      setMessage({ text: t('p4.assetRegistered', { number: String(made['asset_number'] ?? '') }), ok: true });
    } catch (e) {
      setMessage({ text: errorText(e, t, t('p4.assetFailed')), ok: false });
      return;
    } finally {
      setSaving(false);
    }
    await Promise.all([loadAssets(), loadAssetRec()]);
  }

  const bookValue = sumAmounts(assets.map((asset) => text(asset['current_book_value'])));
  const cost = sumAmounts(assets.filter((asset) => asset.status !== 'DISPOSED').map((asset) => text(asset['acquisition_cost'])));
  const mayAddAsset = can(access, 'createAsset');
  const mayDispose = can(access, 'disposeAsset');
  const disposingAsset = assets.find((a) => a.id === disposing);
  const mayImpair = can(access, 'impairAsset');
  const impairingAsset = assets.find((a) => a.id === impairing);
  const viewedAsset = assets.find((a) => a.id === viewing);
  // Numbering series: an asset added without a number takes the next one (re-read after each save).
  const assetSeries = useSeries(token, entityId, 'FIXED_ASSET', mayAddAsset, assets.length);
  const addButton = (
    <button className="button" type="button" disabled={!entityId} onClick={() => { assetKey.current = null; setAssetCategory(''); setAdding(true); setMessage(null); }}><Plus size={16} aria-hidden="true" /> {t('p4.registerAsset')}</button>
  );

  return (
    <div className="shell">
      <Sidebar active="assets" />
      <main className="main">
        <PageHeader screen="assets" title="Fixed assets" actions={mayAddAsset ? addButton : undefined} />
        <SessionNotice />
        <LoadProblem loads={loads} />
        <ScreenMessage ok={message?.ok} text={message?.text} />

        {mayRead && (
          <>
            <section className="kpi-row kpi-3" aria-label={t('p4.assetFigures')}>
              <StatTile label={t('p4.fixedAssets')} icon={<Building size={16} />} value={String(assets.length)}
                foot={<span className="muted">{t('p4.inService', { n: assets.filter((a) => a.status === 'ACTIVE').length })}</span>} />
              <StatTile label={t('p4.cost')} icon={<CircleDollarSign size={16} />} value={formatAmount(cost)} foot={<span className="muted">{t('p4.costFoot')}</span>} />
              <StatTile label={t('p4.bookValue')} icon={<Package size={16} />} value={formatAmount(bookValue)} foot={<span className="muted">{t('p4.bookFoot')}</span>} />
            </section>
            {mayAddAsset && adding && (
              <FormDialog title={t('p4.registerTitle')} onClose={() => setAdding(false)}>
                <form className="form" onSubmit={(e) => void submitAsset(e)}>
                  <div className="field">
                    <label htmlFor="categoryId">{t('p4.category')}</label>
                    <select id="categoryId" name="categoryId" required value={assetCategory} onChange={(e) => setAssetCategory(e.target.value)}>
                      <option value="" disabled>{t('p4.chooseCategory')}</option>
                      {(categories ?? []).filter((c) => c.is_active).map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
                    </select>
                    {categories && categories.length === 0 && <p className="error">{t('p4.cat.none')}</p>}
                  </div>
                  <div className="field"><label htmlFor="assetNumber">{t('p4.assetNumber')}</label><input id="assetNumber" name="assetNumber" required={!assetSeries}
                    placeholder={assetSeries?.next} aria-describedby={assetSeries ? 'assetNumber-hint' : undefined} />
                    {assetSeries && <span className="muted" id="assetNumber-hint">{t('dseries.leaveEmpty', { next: assetSeries.next })}</span>}</div>
                  <div className="field"><label htmlFor="name">{t('p4.name')}</label><input id="name" name="name" required /></div>
                  <div className="field"><label htmlFor="acquisitionCost">{t('p4.acquisitionCost')}</label><input id="acquisitionCost" name="acquisitionCost" type="number" min="0" step="0.0001" required /></div>
                  <div className="field"><label htmlFor="acquisitionDate">{t('p4.acquisitionDate')}</label><input id="acquisitionDate" name="acquisitionDate" type="date" required /></div>
                  <div className="field"><label htmlFor="inServiceDate">{t('p4.inServiceDate')}</label><input id="inServiceDate" name="inServiceDate" type="date" required /></div>
                  <div className="field"><label htmlFor="residualValue">{t('p4.residualValue')}</label><input id="residualValue" name="residualValue" type="number" min="0" step="0.0001" defaultValue="0" /></div>
                  {byUnits(categories) && (
                    <div className="field"><label htmlFor="totalUnits">{t('p4.totalUnits')}</label>
                      <input id="totalUnits" name="totalUnits" type="number" min="0.0001" step="0.0001" required aria-describedby="totalUnits-hint" />
                      <span className="muted" id="totalUnits-hint">{t('p4.totalUnitsHelp')}</span></div>
                  )}
                  <div className="field">
                    <label htmlFor="creditAccountId">{t('p4.creditAccount')}</label>
                    <select id="creditAccountId" name="creditAccountId" defaultValue="">
                      <option value="">{t('p4.creditNone')}</option>
                      {postableAccounts(accounts ?? []).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
                    </select>
                  </div>
                  <p className="muted full-line">{t('p4.creditHelp')}</p>
                  <div className="actions">
                    <button className="button" type="submit" disabled={!entityId || saving}>{t('p4.registerAsset')}</button>
                    <button className="button secondary" type="button" onClick={() => setAdding(false)}>{t('p4.cancel')}</button>
                  </div>
                </form>
              </FormDialog>
            )}
            {disposingAsset && entityId && (
              <DisposeForm key={`${disposingAsset.id}-${disposeDate ?? ''}`} initialDate={disposeDate} token={token} entityId={entityId} accounts={accounts} notify={notify}
                asset={{ id: disposingAsset.id, assetNumber: text(disposingAsset['asset_number']), name: text(disposingAsset.name), bookValue: text(disposingAsset['current_book_value']) }}
                onClose={() => setDisposing(null)} onDone={async () => { await Promise.all([loadAssets(), loadAssetRec()]); setAssetsChanged((n) => n + 1); }} />
            )}
            {impairingAsset && entityId && (
              <ImpairForm token={token} entityId={entityId} notify={notify} reversing={reversing} key={`${impairingAsset.id}-${reversing}`}
                asset={{ id: impairingAsset.id, assetNumber: text(impairingAsset['asset_number']), name: text(impairingAsset.name), bookValue: text(impairingAsset['current_book_value']) }}
                onClose={() => setImpairing(null)} onDone={async () => { await Promise.all([loadAssets(), loadAssetRec()]); setAssetsChanged((n) => n + 1); }} />
            )}
            {viewedAsset && entityId && (() => {
              const status = text(viewedAsset.status);
              const known = Object.hasOwn(ASSET_TONE, status) ? (status as keyof typeof ASSET_TONE) : null;
              return (
                <RecordDialog recordId={viewedAsset.id} onClose={() => setViewing(null)}>
                  <section className="panel">
                    <div className="topbar">
                      <h2>
                        <span className="account-code">{text(viewedAsset['asset_number'])}</span> {text(viewedAsset.name)}{' '}
                        <span className={`state ${known ? ASSET_TONE[known] : 'tone-neutral'}`}>{known ? t(`p4.status.${known}`) : words(status)}</span>
                      </h2>
                      <div className="actions">
                        <Link className="button secondary" href={assetCardPrintHref(viewedAsset.id)}><Printer size={16} aria-hidden="true" /> {t('acard.print')}</Link>
                      </div>
                    </div>
                    <dl className="facts">
                      <dt>{t('p4.acquisitionDate')}</dt><dd>{text(viewedAsset['acquisition_date']).slice(0, 10)}</dd>
                      <dt>{t('p4.cost')}</dt><dd>{amount(viewedAsset['acquisition_cost'])}</dd>
                      <dt>{t('p4.col.depreciation')}</dt><dd>{amount(viewedAsset['accumulated_depreciation'])}</dd>
                      {Number(viewedAsset['accumulated_impairment'] ?? 0) > 0 && (
                        <><dt>{t('p4.imp.accumulated')}</dt><dd>{amount(viewedAsset['accumulated_impairment'])}</dd></>
                      )}
                      <dt>{t('p4.view.residual')}</dt><dd>{amount(viewedAsset['residual_value'])}</dd>
                      <dt>{t('p4.bookValue')}</dt><dd>{amount(viewedAsset['current_book_value'])}</dd>
                      {status === 'DISPOSED' && viewedAsset['disposal_date'] ? (
                        <>
                          <dt>{t('p4.view.disposed')}</dt><dd>{text(viewedAsset['disposal_date'])}</dd>
                          <dt>{t('p4.disp.proceeds')}</dt><dd>{amount(viewedAsset['disposal_proceeds'])}</dd>
                          <dt>{t('p4.view.gainLoss')}</dt>
                          <dd>{Number(viewedAsset['disposal_gain_loss']) < 0
                            ? t('p4.disp.loss', { amount: amount(text(viewedAsset['disposal_gain_loss']).replace('-', '')) })
                            : t('p4.disp.gain', { amount: amount(viewedAsset['disposal_gain_loss']) })}</dd>
                        </>
                      ) : null}
                    </dl>
                    <AssetPlacementPanel key={viewedAsset.id} token={token} entityId={entityId} assetId={viewedAsset.id} disposed={status === 'DISPOSED'}
                      canMove={can(access, 'moveAsset')} canReadEmployees={can(access, 'readPayroll')} onMoved={() => void loadAssets()} />
                    <AssetUsagePanel key={`usage-${viewedAsset.id}`} token={token} entityId={entityId} assetId={viewedAsset.id} disposed={status === 'DISPOSED'} canRecord={can(access, 'recordAssetUsage')} />
                    <ImpairmentsList token={token} entityId={entityId} assetId={viewedAsset.id} version={text(viewedAsset['accumulated_impairment'])} />
                    <AttachmentsPanel token={token} entityId={entityId} ownerType="fixed_asset" ownerId={viewedAsset.id} status={status}
                      canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} />
                    <RecordHistory token={token} subjectType="fixed_asset" subjectId={viewedAsset.id} canRead={can(access, 'readAudit')} />
                  </section>
                </RecordDialog>
              );
            })()}
            <section className="panel">
              {(() => {
                const choices = registerChoices(assets, locale);
                const assetStatus = (s: string) => (Object.hasOwn(ASSET_TONE, s) ? t(`p4.status.${s as keyof typeof ASSET_TONE}`) : words(s));
                const exportRegister = () => {
                  const csv = assetRegisterCsv(filterRegister(assets, registerFilter), (c) => t(`p4.reg.col.${c}`), assetStatus, locale);
                  const blob = new globalThis.Blob([String.fromCharCode(0xfeff), csv], { type: 'text/csv;charset=utf-8' });
                  const url = globalThis.URL.createObjectURL(blob);
                  const link = globalThis.document.createElement('a');
                  link.href = url;
                  link.download = `asset-register_${today()}.csv`;
                  link.click();
                  globalThis.URL.revokeObjectURL(url);
                };
                return (
                  <div className="panel-head">
                    <h2>{t('p4.register')}</h2>
                    {assets.length > 0 && (
                      <div className="inline-form">
                        <label htmlFor="reg-branch">{t('p4.reg.branch')}</label>
                        <select id="reg-branch" value={registerFilter.branchId} onChange={(e) => setRegisterFilter((f) => ({ ...f, branchId: e.target.value }))}>
                          <option value="">{t('p4.reg.allBranches')}</option>
                          {choices.branches.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                          <option value={REGISTER_NONE}>{t('p4.reg.noBranch')}</option>
                        </select>
                        <label htmlFor="reg-custodian">{t('p4.reg.custodian')}</label>
                        <select id="reg-custodian" value={registerFilter.custodianId} onChange={(e) => setRegisterFilter((f) => ({ ...f, custodianId: e.target.value }))}>
                          <option value="">{t('p4.reg.anyone')}</option>
                          {choices.custodians.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                          <option value={REGISTER_NONE}>{t('p4.reg.nobody')}</option>
                        </select>
                        <button type="button" className="button secondary" onClick={exportRegister}><Download size={16} aria-hidden="true" /> {t('report.exportCsv')}</button>
                      </div>
                    )}
                  </div>
                );
              })()}
              {assets.length === 0 ? (
                <EmptyState icon={Building} title={t('p4.noAssets')} action={mayAddAsset ? addButton : undefined}>
                  {t('p4.noAssetsBody')}
                </EmptyState>
              ) : filterRegister(assets, registerFilter).length === 0 ? (
                <p className="empty">{t('p4.reg.noMatch')}</p>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>{t('p4.col.number')}</th><th>{t('p4.name')}</th><th>{t('p4.col.acquired')}</th><th className="number">{t('p4.cost')}</th><th className="number">{t('p4.col.depreciation')}</th><th className="number">{t('p4.bookValue')}</th><th>{t('p4.col.status')}</th><th><span className="visually-hidden">{t('p4.disp.actions')}</span></th></tr></thead>
                    <tbody>
                      {filterRegister(assets, registerFilter).map((a) => {
                        const status = text(a.status);
                        const known = Object.hasOwn(ASSET_TONE, status) ? (status as keyof typeof ASSET_TONE) : null;
                        const label = known ? t(`p4.status.${known}`) : words(status);
                        const tone = known ? ASSET_TONE[known] : 'tone-neutral';
                        return (
                          <tr key={a.id} className={viewing === a.id ? 'selected' : undefined}>
                            <td><span className="account-code">{text(a['asset_number'])}</span></td>
                            <td>
                              <strong className="cell-title">{text(a.name)}</strong>
                              {(() => {
                                const at = placementParts(a['placement'] as AssetPlacement | null, locale);
                                const line = [...at.where, ...(at.custodian ? [at.custodian] : [])].join(' · ');
                                return line ? <><br /><span className="muted">{line}</span></> : null;
                              })()}
                            </td>
                            <td className="date-range">{text(a['acquisition_date']).slice(0, 10)}</td>
                            <td className="number">{amount(a['acquisition_cost'])}</td>
                            <td className="number">{amount(a['accumulated_depreciation'])}</td>
                            <td className="number">{amount(a['current_book_value'])}</td>
                            <td>
                              <span className={`state ${tone}`}>{label}</span>
                              {status === 'DISPOSED' && a['disposal_date'] ? <span className="muted"> {t('p4.disp.on', { date: text(a['disposal_date']) })}</span> : null}
                            </td>
                            <td className="nowrap row-actions">
                              <button className="button secondary" type="button" onClick={() => { setViewing(a.id); setDisposing(null); setImpairing(null); setAdding(false); }}>
                                {t('p4.view.open')}
                              </button>{' '}
                              {mayDispose && (status === 'ACTIVE' || status === 'FULLY_DEPRECIATED') && (
                                  <button className="button secondary" type="button" onClick={() => { setDisposing(a.id); setDisposeDate(undefined); setImpairing(null); setAdding(false); setMessage(null); }}>
                                    {t('p4.disp.button')}
                                  </button>
                              )}{' '}
                              {mayImpair && (status === 'ACTIVE' || status === 'FULLY_DEPRECIATED') && Number(a['current_book_value'] ?? 0) > 0 && (
                                  <button className="button secondary" type="button" onClick={() => { setImpairing(a.id); setReversing(false); setDisposing(null); setAdding(false); setMessage(null); }}>
                                    {t('p4.imp.button')}
                                  </button>
                              )}{' '}
                              {mayImpair && (status === 'ACTIVE' || status === 'FULLY_DEPRECIATED') && Number(a['accumulated_impairment'] ?? 0) > 0 && (
                                  <button className="button secondary" type="button" onClick={() => { setImpairing(a.id); setReversing(true); setDisposing(null); setAdding(false); setMessage(null); }}>
                                    {t('p4.rev.button')}
                                  </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
            {entityId && (
              <CategoriesPanel token={token} entityId={entityId} categories={categories} accounts={accounts}
                canManage={can(access, 'manageAssetCategories')} onChanged={loadCategories} notify={notify} />
            )}
            {assetRec !== undefined && (
              <AssetLedgerPanel r={assetRec} controls={
                <div className="inline-form">
                  <label htmlFor="asset-as-of">{t('cash.asOf')}</label>
                  <input id="asset-as-of" type="date" required value={asOf} onChange={(e) => setAsOf(e.target.value)} />
                </div>
              } />
            )}
            {entityId && <DepreciationRunsPanel token={token} entityId={entityId} canRun={can(access, 'runDepreciation')} notify={notify}
              onRun={async () => { setAssetsChanged((n) => n + 1); await Promise.all([loadAssets(), loadAssetRec()]); }} />}
            {entityId && <AssetSchedulePanel token={token} entityId={entityId} refresh={`${assets.length} ${cost} ${bookValue}`} />}
            {entityId && <AssetCountsPanel token={token} entityId={entityId} canManage={can(access, 'manageAssetCounts')} canComplete={can(access, 'completeAssetCounts')} notify={notify}
              refresh={assetsChanged}
              onWriteOff={mayDispose ? (id, date) => { setDisposing(id); setDisposeDate(date); setImpairing(null); setAdding(false); setMessage(null); } : undefined}
              onImpair={mayImpair ? (id) => { setImpairing(id); setReversing(false); setDisposing(null); setAdding(false); setMessage(null); } : undefined} />}
          </>
        )}
      </main>
    </div>
  );
}
