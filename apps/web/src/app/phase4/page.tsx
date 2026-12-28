'use client';

import { Building, CircleDollarSign, Download, Package, Plus, Printer, Receipt, Users } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { AssetLedgerPanel, AssetSchedulePanel, CategoriesPanel, DisposeForm, ImpairForm, ImpairmentsList } from '../../components/AssetWork';
import { AttachmentsPanel } from '../../components/AttachmentsPanel';
import { AssetPlacementPanel } from '../../components/AssetPlacement';
import { AssetCountsPanel } from '../../components/AssetCounts';
import { DepreciationRunsPanel } from '../../components/AssetDepreciation';
import { LeavePanel } from '../../components/LeavePanel';
import { MinimumWagePanel } from '../../components/MinimumWagePanel';
import { PayrollSummaryPanel } from '../../components/PayrollSummaryPanel';
import { RecordHistory } from '../../components/RecordHistory';
import { BudgetsSection } from '../../components/BudgetWork';
import { EmployeesPanel, PayrollAccountsPanel, PayrollLedgerPanel, RunsPanel } from '../../components/PayrollWork';
import { PayItemsPanel, RemittancesPanel } from '../../components/PayrollSetup';
import { EmptyState } from '../../components/EmptyState';
import { ProjectProfitPanel, ProjectsPanel, TaskChoice } from '../../components/ProjectWork';
import { ProjectTimePanel } from '../../components/ProjectTime';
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
import { errorText, readApiError } from '../../lib/api-error';
import {
  assetRegisterCsv, filterRegister, listCategories, loadAssetReconciliation, placementParts, registerChoices, REGISTER_NONE,
  type AssetCategory, type AssetPlacement, type AssetReconciliation, type RegisterFilter,
} from '../../lib/assets';
import { accountName, listAccounts, postableAccounts, type Account } from '../../lib/fx-revaluation';
import {
  listEmployees, listRuns, loadPayrollAccounts, loadPayrollReconciliation,
  type Employee, type PayrollAccounts, type PayrollReconciliation, type PayrollRun,
} from '../../lib/payroll';
import { projectName, type Project } from '../../lib/projects';
import { today } from '../../lib/reconciliation';
import { useLatest, useLoads } from '../../lib/use-loads';
import { TabList } from '../../components/TabList';

type SummaryItem = { id: string; name?: string; status?: string; [key: string]: unknown };
type Section = 'assets' | 'tax' | 'payroll' | 'projects' | 'budgets';
const SECTIONS: Section[] = ['assets', 'tax', 'payroll', 'projects', 'budgets'];
const ASSET_TONE = { ACTIVE: 'tone-success', DRAFT: 'tone-neutral', FULLY_DEPRECIATED: 'tone-info', DISPOSED: 'tone-neutral', IMPAIRED: 'tone-warning' } as const;
const TAX_DIRECTIONS = ['OUTPUT', 'INPUT', 'WHT'] as const;
const COST_TYPES = ['LABOR', 'MATERIAL', 'EXPENSE', 'OTHER'] as const;
const amount = (value: unknown) => formatAmount(String(value ?? 0));
const text = (value: unknown) => (value === null || value === undefined ? '' : String(value));
const words = (value: unknown) => text(value).charAt(0) + text(value).slice(1).toLowerCase().replace(/_/g, ' ');

/** Fixed assets, the tax summary, payroll, projects and budgets of the entity. */
const newKey = () => globalThis.crypto?.randomUUID?.() ?? `p4-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export default function PhaseFourPage() {
  const [section, setSection] = useState<Section>('assets');
  // Each tab's figures load when it is first opened, not all of them with the page.
  const [seen, setSeen] = useState<ReadonlySet<Section>>(new Set());
  const openSection = useCallback((next: Section) => {
    setSection(next);
    setSeen((now) => (now.has(next) ? now : new Set(now).add(next)));
  }, []);
  const needs = { assets: seen.has('assets'), tax: seen.has('tax'), payroll: seen.has('payroll'), projects: seen.has('projects') };
  /** The lists that have been asked for and answered, so an empty one is not shown before its answer. */
  const [loaded, setLoaded] = useState<ReadonlySet<string>>(new Set());
  // A budget or payroll run named in the address (from the approvals inbox) opens on load.
  const [linked, setLinked] = useState<{ budget: string | null; run: string | null; leave: string | null; project: string | null; time: { projectId: string; from: string } | null }>({ budget: null, run: null, leave: null, project: null, time: null });
  useEffect(() => {
    const params = new URL(globalThis.location.href).searchParams;
    const named = params.get('section');
    openSection(named && (SECTIONS as string[]).includes(named) ? named as Section : 'assets');
    const id = (key: string) => { const v = params.get(key); return v && /^[0-9a-f-]{36}$/i.test(v) ? v : null; };
    const from = params.get('from');
    setLinked({ budget: id('budget'), run: id('run'), leave: id('leave'), project: id('project'), time: id('time') ? { projectId: id('time')!, from: from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : '' } : null });
  }, [openSection]);
  const [assets, setAssets] = useState<SummaryItem[]>([]);
  const [tax, setTax] = useState<SummaryItem[]>([]);
  const [taxByCode, setTaxByCode] = useState<SummaryItem[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  // The project chosen on the cost form, whose open tasks it offers.
  const [costProject, setCostProject] = useState('');
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  // One key per asset being registered: trying again after a lost reply finds it instead of registering a second one.
  const assetKey = useRef<string | null>(null);
  const costKey = useRef<string | null>(null);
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
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [asOf, setAsOf] = useState(today);
  const [assetRec, setAssetRec] = useState<AssetReconciliation | null | undefined>(undefined);
  const [employees, setEmployees] = useState<Employee[] | null>(null);
  const [runs, setRuns] = useState<PayrollRun[] | null>(null);
  const [payrollAccounts, setPayrollAccounts] = useState<PayrollAccounts | null | undefined>(undefined);
  const [payrollAsOf, setPayrollAsOf] = useState(today);
  const [payrollRec, setPayrollRec] = useState<PayrollReconciliation | null | undefined>(undefined);
  const { token, entityId, access, session } = useSession();
  const { t, locale } = useLocale();
  const loads = useLoads();
  const { settle, watch } = loads;
  const notify = (text: string, ok: boolean) => setMessage({ text, ok });

  /** One of the page's own lists: kept as it was when it cannot be loaded, and the page says so. */
  const loadPart = useCallback(async (path: string, wanted: boolean, use: (body: Record<string, never[]>) => void) => {
    if (!entityId || !wanted) return;
    const body = await settle(path, fetch(`/api/v1/entities/${entityId}/${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store',
    }).then(async (response) => {
      if (!response.ok) throw await readApiError(response, 'Unable to load the page');
      return response.json();
    }), null);
    if (body) use(body);
    setLoaded((now) => new Set(now).add(path));
  }, [entityId, token, settle]);
  const loadAssets = useCallback(() => loadPart('assets', needs.assets, (body) => setAssets(body['assets'] ?? [])), [loadPart, needs.assets]);
  const loadTax = useCallback(() => loadPart('tax-summary', needs.tax, (body) => { setTax(body['summary'] ?? []); setTaxByCode(body['byCode'] ?? []); }), [loadPart, needs.tax]);
  const loadProjects = useCallback(() => loadPart('project-costs', needs.projects, (body) => setProjects(body['projects'] ?? [])), [loadPart, needs.projects]);
  useEffect(() => { void loadAssets(); }, [loadAssets]);
  useEffect(() => { void loadTax(); }, [loadTax]);
  useEffect(() => { void loadProjects(); }, [loadProjects]);
  const loadData = async () => { await Promise.all([loadAssets(), loadTax(), loadProjects()]); };

  const loadCategories = useCallback(async () => {
    if (!entityId || !needs.assets) return;
    setCategories(await settle('listCategories', listCategories(token, entityId), []));
  }, [entityId, token, needs.assets, settle]);
  useEffect(() => { void loadCategories(); }, [loadCategories]);

  const begin = useLatest();
  const loadAssetRec = useCallback(async () => {
    if (!entityId || !asOf || !needs.assets) return;
    const latest = begin();
    const found = await settle('loadAssetReconciliation', loadAssetReconciliation(token, entityId, asOf), null);
    if (latest()) setAssetRec(found);
  }, [entityId, token, asOf, needs.assets, settle, begin]);
  useEffect(() => { void loadAssetRec(); }, [loadAssetRec]);

  const mayReadPayroll = can(access, 'readPayroll');
  const needsPayroll = mayReadPayroll && needs.payroll;
  const loadPayroll = useCallback(async () => {
    if (!entityId || !needsPayroll) return;
    const [loadedEmployees, loadedRuns, loadedAccounts] = await Promise.all([
      settle('listEmployees', listEmployees(token, entityId), []),
      settle('listRuns', listRuns(token, entityId), []),
      settle('loadPayrollAccounts', loadPayrollAccounts(token, entityId), null),
    ]);
    setEmployees(loadedEmployees);
    setRuns(loadedRuns);
    setPayrollAccounts(loadedAccounts);
  }, [entityId, token, needsPayroll, settle]);
  useEffect(() => { void loadPayroll(); }, [loadPayroll]);

  const beginPayroll = useLatest();
  const loadPayrollRec = useCallback(async () => {
    if (!entityId || !payrollAsOf || !needsPayroll) return;
    const latest = beginPayroll();
    const found = await settle('loadPayrollReconciliation', loadPayrollReconciliation(token, entityId, payrollAsOf), null);
    if (latest()) setPayrollRec(found);
  }, [beginPayroll, entityId, token, payrollAsOf, needsPayroll, settle]);
  useEffect(() => { void loadPayrollRec(); }, [loadPayrollRec]);
  const [payrollVersion, setPayrollVersion] = useState(0);
  const payrollChanged = useCallback(async () => { setPayrollVersion((v) => v + 1); await Promise.all([loadPayroll(), loadPayrollRec()]); }, [loadPayroll, loadPayrollRec]);

  useEffect(() => {
    if (!entityId || !token) return;
    let current = true;
    watch('listAccounts', listAccounts(token, entityId).then((loaded) => { if (current) setAccounts(loaded); }, (e: unknown) => { if (current) setAccounts([]); throw e; }));
    return () => { current = false; };
  }, [entityId, token, watch]);

  /** Posts a form to the API; on success clears it (the element is kept: React clears the event after an await). */
  async function send(event: FormEvent<HTMLFormElement>, path: string, body: Record<string, unknown>, done: (made: Record<string, unknown>) => string, failed: string) {
    event.preventDefault();
    const formElement = event.currentTarget;
    setMessage(null);
    setSaving(true);
    try {
      const response = await fetch(`/api/v1/entities/${entityId}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw await readApiError(response, failed);
      const made = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      assetKey.current = null;
      costKey.current = null;
      formElement.reset();
      setAdding(false);
      setMessage({ text: done(made), ok: true });
    } catch (e) {
      setMessage({ text: errorText(e, t, failed), ok: false });
      return;
    } finally {
      setSaving(false);
    }
    await Promise.all([loadData(), loadAssetRec()]);
  }

  function submitAsset(event: FormEvent<HTMLFormElement>) {
    const form = new FormData(event.currentTarget);
    return send(event, 'assets', {
      categoryId: String(form.get('categoryId') || ''),
      assetNumber: form.get('assetNumber'),
      name: form.get('name'),
      acquisitionDate: form.get('acquisitionDate'),
      inServiceDate: form.get('inServiceDate'),
      // Decimal strings, exact (gap G-14).
      acquisitionCost: typedAmount(String(form.get('acquisitionCost') ?? '')),
      residualValue: typedAmount(String(form.get('residualValue') ?? '')),
      ...(form.get('creditAccountId') ? { creditAccountId: String(form.get('creditAccountId')) } : {}),
      idempotencyKey: (assetKey.current ??= newKey()),
    }, (made) => t('p4.assetRegistered', { number: String(made['asset_number'] ?? '') }), t('p4.assetFailed'));
  }

  function submitProject(event: FormEvent<HTMLFormElement>) {
    const form = new FormData(event.currentTarget);
    return send(event, 'projects', {
      code: form.get('code'),
      name: form.get('name'),
      nameAr: form.get('nameAr') || undefined,
      startDate: form.get('startDate') || undefined,
      endDate: form.get('endDate') || undefined,
      budgetAmount: typedAmount(String(form.get('budgetAmount') ?? '')),
    }, (made) => t('p4.projectCreated', { code: String(made['code'] ?? '') }), t('p4.projectFailed'));
  }

  function submitProjectCost(event: FormEvent<HTMLFormElement>) {
    const form = new FormData(event.currentTarget);
    return send(event, 'project-costs', {
      projectId: form.get('projectId'),
      costDate: form.get('costDate'),
      costType: form.get('costType'),
      amount: typedAmount(String(form.get('amount') ?? '')),
      documentReference: form.get('documentReference') || undefined,
      ...(form.get('taskId') ? { taskId: form.get('taskId') } : {}),
      idempotencyKey: (costKey.current ??= newKey()),
    }, () => t('p4.costRecorded'), t('p4.costFailed'));
  }

  const bookValue = sumAmounts(assets.map((asset) => text(asset['current_book_value'])));
  const cost = sumAmounts(assets.filter((asset) => asset.status !== 'DISPOSED').map((asset) => text(asset['acquisition_cost'])));
  const mayAddAsset = can(access, 'createAsset');
  const mayDispose = can(access, 'disposeAsset');
  const disposingAsset = assets.find((a) => a.id === disposing);
  const mayImpair = can(access, 'impairAsset');
  const impairingAsset = assets.find((a) => a.id === impairing);
  const viewedAsset = assets.find((a) => a.id === viewing);
  const mayManageProjects = can(access, 'manageProjects');
  // Numbering series: an asset or project added without a number takes the next one (re-read after each save).
  const assetSeries = useSeries(token, entityId, 'FIXED_ASSET', mayAddAsset, assets.length);
  const projectSeries = useSeries(token, entityId, 'PROJECT', mayManageProjects, projects.length);
  const addButton = (label: string) => !adding && (
    <button className="button" type="button" disabled={!entityId} onClick={() => { assetKey.current = null; setAdding(true); setMessage(null); }}><Plus size={16} aria-hidden="true" /> {label}</button>
  );

  return (
    <div className="shell">
      <Sidebar active="phase4" />
      <main className="main">
        <PageHeader screen="phase4" title="Assets, tax, payroll and projects"
          actions={(section === 'assets' && mayAddAsset && addButton(t('p4.registerAsset'))) || (section === 'projects' && mayManageProjects && addButton(t('p4.newProject'))) || undefined} />
        <SessionNotice />
        <LoadProblem loads={loads} />
        {message && <p className={message.ok ? 'success' : 'error'} role="status">{message.text}</p>}

        <TabList className="tabs section-tabs" aria-label={t('p4.area')}>
          {SECTIONS.map((key) => (
            <button key={key} type="button" role="tab" aria-selected={section === key} className={section === key ? 'tab active' : 'tab'}
              onClick={() => { openSection(key); setAdding(false); }}>{t(`p4.tab.${key}`)}</button>
          ))}
        </TabList>

        {section === 'assets' && (
          <>
            <section className="kpi-row kpi-3" aria-label={t('p4.assetFigures')}>
              <StatTile label={t('p4.fixedAssets')} icon={<Building size={16} />} value={String(assets.length)}
                foot={<span className="muted">{t('p4.inService', { n: assets.filter((a) => a.status === 'ACTIVE').length })}</span>} />
              <StatTile label={t('p4.cost')} icon={<CircleDollarSign size={16} />} value={formatAmount(cost)} foot={<span className="muted">{t('p4.costFoot')}</span>} />
              <StatTile label={t('p4.bookValue')} icon={<Package size={16} />} value={formatAmount(bookValue)} foot={<span className="muted">{t('p4.bookFoot')}</span>} />
            </section>
            {mayAddAsset && adding && (
              <section className="panel">
                <h2>{t('p4.registerTitle')}</h2>
                <form className="form" onSubmit={(e) => void submitAsset(e)}>
                  <div className="field">
                    <label htmlFor="categoryId">{t('p4.category')}</label>
                    <select id="categoryId" name="categoryId" required defaultValue="">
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
              </section>
            )}
            {disposingAsset && entityId && (
              <DisposeForm key={`${disposingAsset.id}-${disposeDate ?? ''}`} initialDate={disposeDate} token={token} entityId={entityId} accounts={accounts} notify={notify}
                asset={{ id: disposingAsset.id, assetNumber: text(disposingAsset['asset_number']), name: text(disposingAsset.name), bookValue: text(disposingAsset['current_book_value']) }}
                onClose={() => setDisposing(null)} onDone={async () => { await Promise.all([loadData(), loadAssetRec()]); setAssetsChanged((n) => n + 1); }} />
            )}
            {impairingAsset && entityId && (
              <ImpairForm token={token} entityId={entityId} notify={notify} reversing={reversing} key={`${impairingAsset.id}-${reversing}`}
                asset={{ id: impairingAsset.id, assetNumber: text(impairingAsset['asset_number']), name: text(impairingAsset.name), bookValue: text(impairingAsset['current_book_value']) }}
                onClose={() => setImpairing(null)} onDone={async () => { await Promise.all([loadData(), loadAssetRec()]); setAssetsChanged((n) => n + 1); }} />
            )}
            {viewedAsset && entityId && (() => {
              const status = text(viewedAsset.status);
              const known = Object.hasOwn(ASSET_TONE, status) ? (status as keyof typeof ASSET_TONE) : null;
              return (
                <section className="panel">
                  <div className="topbar">
                    <h2>
                      <span className="account-code">{text(viewedAsset['asset_number'])}</span> {text(viewedAsset.name)}{' '}
                      <span className={`state ${known ? ASSET_TONE[known] : 'tone-neutral'}`}>{known ? t(`p4.status.${known}`) : words(status)}</span>
                    </h2>
                    <div className="actions">
                      <Link className="button secondary" href={assetCardPrintHref(viewedAsset.id)}><Printer size={16} aria-hidden="true" /> {t('acard.print')}</Link>
                      <button className="button secondary" type="button" onClick={() => setViewing(null)}>{t('p4.view.close')}</button>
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
                    canMove={can(access, 'moveAsset')} canReadEmployees={mayReadPayroll} onMoved={() => void loadData()} />
                  <ImpairmentsList token={token} entityId={entityId} assetId={viewedAsset.id} version={text(viewedAsset['accumulated_impairment'])} />
                  <AttachmentsPanel token={token} entityId={entityId} ownerType="fixed_asset" ownerId={viewedAsset.id} status={status}
                    canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} />
                  <RecordHistory token={token} subjectType="fixed_asset" subjectId={viewedAsset.id} canRead={can(access, 'readAudit')} />
                </section>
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
                <EmptyState icon={Building} title={t('p4.noAssets')} action={mayAddAsset ? addButton(t('p4.registerAsset')) || undefined : undefined}>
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
              onRun={async () => { setAssetsChanged((n) => n + 1); await Promise.all([loadData(), loadAssetRec()]); }} />}
            {entityId && <AssetSchedulePanel token={token} entityId={entityId} />}
            {entityId && <AssetCountsPanel token={token} entityId={entityId} canManage={can(access, 'manageAssetCounts')} canComplete={can(access, 'completeAssetCounts')} notify={notify}
              refresh={assetsChanged}
              onWriteOff={mayDispose ? (id, date) => { setDisposing(id); setDisposeDate(date); setImpairing(null); setAdding(false); setMessage(null); } : undefined}
              onImpair={mayImpair ? (id) => { setImpairing(id); setReversing(false); setDisposing(null); setAdding(false); setMessage(null); } : undefined} />}
          </>
        )}

        {section === 'tax' && !loaded.has('tax-summary') && entityId && <p className="muted" role="status">{t('rep.loading')}</p>}
        {section === 'tax' && (loaded.has('tax-summary') || !entityId) && (
          <section className="panel">
            <h2>{t('p4.taxSummary')}</h2>
            {tax.length === 0 ? (
              <EmptyState icon={Receipt} title={t('p4.noTax')}>{t('p4.noTaxBody')}</EmptyState>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>{t('p4.col.direction')}</th><th className="number">{t('p4.col.taxable')}</th><th className="number">{t('p4.col.tax')}</th></tr></thead>
                  <tbody>{tax.map((row) => (
                    <tr key={text(row['direction'])}><td>{(TAX_DIRECTIONS as readonly string[]).includes(text(row['direction'])) ? t(`p4.dir.${text(row['direction']) as (typeof TAX_DIRECTIONS)[number]}`) : words(row['direction'])}</td><td className="number">{amount(row['taxable_amount'])}</td><td className="number">{amount(row['tax_amount'])}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            )}
            {taxByCode.length > 0 && (
              <>
                <h3 className="editor-subhead">{t('tax.byCode')}</h3>
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>{t('p4.col.direction')}</th><th>{t('tax.col.code')}</th><th className="number">{t('tax.col.rate')}</th><th>{t('tax.col.box')}</th><th className="number">{t('tax.col.count')}</th><th className="number">{t('p4.col.taxable')}</th><th className="number">{t('p4.col.tax')}</th></tr></thead>
                    <tbody>{taxByCode.map((row) => (
                      <tr key={`${text(row['direction'])}-${text(row['tax_code_id'])}`}>
                        <td>{(TAX_DIRECTIONS as readonly string[]).includes(text(row['direction'])) ? t(`p4.dir.${text(row['direction']) as (typeof TAX_DIRECTIONS)[number]}`) : words(row['direction'])}</td>
                        <td><span className="account-code">{text(row['tax_code'])}</span> {locale === 'ar' && row['name_ar'] ? text(row['name_ar']) : text(row['name_en'])}</td>
                        <td className="number">{Number(row['rate'])}%</td>
                        <td>{text(row['reporting_box'])}</td>
                        <td className="number">{Number(row['transactions'])}</td>
                        <td className="number">{amount(row['taxable_amount'])}</td>
                        <td className="number">{amount(row['tax_amount'])}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        )}

        {section === 'payroll' && !mayReadPayroll && (
          <section className="panel">
            <EmptyState icon={Users} title={t('pay.noAccess')}>{t('pay.noAccessBody')}</EmptyState>
          </section>
        )}
        {section === 'payroll' && mayReadPayroll && entityId && (
          <>
            <section className="kpi-row kpi-3" aria-label={t('pay.figures')}>
              <StatTile label={t('pay.emp.title')} icon={<Users size={16} />} value={String((employees ?? []).filter((e) => e.employment_status === 'ACTIVE').length)}
                foot={<span className="muted">{t('pay.kpi.employeesFoot')}</span>} />
              <StatTile label={t('pay.kpi.lastRun')} icon={<CircleDollarSign size={16} />} value={runs && runs[0] ? formatAmount(runs[0].gross_total) : '—'}
                foot={<span className="muted">{runs && runs[0] ? t('pay.kpi.lastRunFoot', { number: runs[0].run_number, date: runs[0].payroll_date }) : t('pay.run.none')}</span>} />
              <StatTile label={t('pay.rec.unpaid')} icon={<Receipt size={16} />} value={payrollRec ? formatAmount(payrollRec.unpaidNetPay) : '—'}
                foot={<span className="muted">{t('pay.kpi.unpaidFoot', { date: payrollAsOf })}</span>} />
            </section>
            <RunsPanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} runs={runs} employees={employees} chart={accounts}
              canRun={can(access, 'runPayroll')} canApprove={can(access, 'approvePayroll')} canPay={can(access, 'payPayroll')}
              accountsSet={Boolean(payrollAccounts)} userId={session?.user?.id ?? null} openRunId={linked.run} />
            <EmployeesPanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} employees={employees}
              canManage={can(access, 'manageEmployees')} canManageItems={can(access, 'managePayItems')} />
            <LeavePanel key={linked.leave ?? 'leave'} token={token} entityId={entityId} employees={employees} notify={notify}
              canManage={can(access, 'manageLeave')} canApprove={can(access, 'approveLeave')} openLeaveId={linked.leave} />
            <PayItemsPanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} canManage={can(access, 'managePayItems')} />
            <RemittancesPanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} chart={accounts}
              canRemit={can(access, 'remitPayroll')} version={payrollVersion} />
            <PayrollSummaryPanel token={token} entityId={entityId} version={payrollVersion} />
            <PayrollAccountsPanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} chart={accounts}
              current={payrollAccounts} canManage={can(access, 'managePayrollAccounts')} />
            <MinimumWagePanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} canManage={can(access, 'managePayrollAccounts')} />
            {payrollRec !== undefined && (
              <PayrollLedgerPanel r={payrollRec} controls={
                <div className="inline-form">
                  <label htmlFor="payroll-as-of">{t('cash.asOf')}</label>
                  <input id="payroll-as-of" type="date" required value={payrollAsOf} onChange={(e) => setPayrollAsOf(e.target.value)} />
                </div>
              } />
            )}
          </>
        )}

        {section === 'projects' && !loaded.has('project-costs') && entityId && <p className="muted" role="status">{t('rep.loading')}</p>}
        {section === 'projects' && (loaded.has('project-costs') || !entityId) && (
          <>
            {mayManageProjects && adding && (
              <section className="panel">
                <h2>{t('p4.newProject')}</h2>
                <form className="form" onSubmit={(e) => void submitProject(e)}>
                  <div className="field"><label htmlFor="code">{t('p4.projectCode')}</label><input id="code" name="code" required={!projectSeries}
                    placeholder={projectSeries?.next} aria-describedby={projectSeries ? 'code-hint' : undefined} />
                    {projectSeries && <span className="muted" id="code-hint">{t('dseries.leaveEmpty', { next: projectSeries.next })}</span>}</div>
                  <div className="field"><label htmlFor="name">{t('p4.name')}</label><input id="name" name="name" required /></div>
                  <div className="field"><label htmlFor="nameAr">{t('prj.nameAr')}</label><input id="nameAr" name="nameAr" dir="rtl" /></div>
                  <div className="field"><label htmlFor="startDate">{t('p4.startDate')}</label><input id="startDate" name="startDate" type="date" /></div>
                  <div className="field"><label htmlFor="endDate">{t('p4.endDate')}</label><input id="endDate" name="endDate" type="date" /></div>
                  <div className="field"><label htmlFor="budgetAmount">{t('p4.budget')}</label><input id="budgetAmount" name="budgetAmount" type="number" min="0" step="0.0001" defaultValue="0" /></div>
                  <div className="actions">
                    <button className="button" type="submit" disabled={!entityId || saving}>{t('p4.createProject')}</button>
                    <button className="button secondary" type="button" onClick={() => setAdding(false)}>{t('p4.cancel')}</button>
                  </div>
                </form>
              </section>
            )}
            <ProjectsPanel projects={projects} token={token} entityId={entityId ?? ''} manage={mayManageProjects}
              addAction={mayManageProjects ? addButton(t('p4.newProject')) || undefined : undefined}
              onChanged={loadData} notify={notify} openId={linked.project} />
            {entityId && <ProjectProfitPanel token={token} entityId={entityId} />}
            {entityId && (
              <ProjectTimePanel token={token} entityId={entityId} projects={projects} userId={session?.user?.id ?? null}
                canRecord={can(access, 'recordProjectTime')} canApprove={can(access, 'approveProjectTime')} notify={notify} linked={linked.time} />
            )}
            {mayManageProjects && projects.some((p) => p.status === 'ACTIVE') && (
              <section className="panel">
                <h2>{t('p4.recordCost')}</h2>
                <form className="form" onSubmit={(e) => void submitProjectCost(e)}>
                  <div className="field">
                    <label htmlFor="projectId">{t('p4.project')}</label>
                    <select id="projectId" name="projectId" required value={costProject} onChange={(e) => setCostProject(e.target.value)}>
                      <option value="">{t('p4.chooseProject')}</option>
                      {projects.filter((p) => p.status === 'ACTIVE').map((p) => <option key={p.id} value={p.id}>{p.code} {projectName(p, locale)}</option>)}
                    </select>
                  </div>
                  {entityId && <TaskChoice token={token} entityId={entityId} projectId={costProject} />}
                  <div className="field"><label htmlFor="costDate">{t('p4.costDate')}</label><input id="costDate" name="costDate" type="date" required /></div>
                  <div className="field"><label htmlFor="costType">{t('p4.costType')}</label><select id="costType" name="costType">{COST_TYPES.map((c) => <option key={c} value={c}>{t(`p4.ct.${c}`)}</option>)}</select></div>
                  <div className="field"><label htmlFor="amount">{t('p4.amount')}</label><input id="amount" name="amount" type="number" min="0" step="0.0001" required /></div>
                  <div className="field full"><label htmlFor="documentReference">{t('p4.docRef')}</label><input id="documentReference" name="documentReference" /></div>
                  <div className="actions"><button className="button" type="submit" disabled={!entityId || saving}>{t('p4.recordCostButton')}</button></div>
                </form>
              </section>
            )}
          </>
        )}

        {section === 'budgets' && !can(access, 'readBudgets') && (
          <section className="panel">
            <EmptyState icon={CircleDollarSign} title={t('bud.noAccess')}>{t('bud.noAccessBody')}</EmptyState>
          </section>
        )}
        {section === 'budgets' && can(access, 'readBudgets') && entityId && (
          <BudgetsSection token={token} entityId={entityId} chart={accounts} userId={session?.user?.id ?? null}
            canManage={can(access, 'manageBudgets')} canApprove={can(access, 'approveBudgets')} notify={notify} openId={linked.budget} />
        )}
      </main>
    </div>
  );
}
