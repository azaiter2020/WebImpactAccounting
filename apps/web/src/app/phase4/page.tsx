'use client';

import { Building, CircleDollarSign, Download, Package, Plus, Printer, Receipt, Users } from 'lucide-react';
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
import { TaxSummaryPanel } from '../../components/TaxSummaryPanel';
import { useSession } from '../../components/SessionProvider';
import { useSeries } from '../../components/useSeries';
import { Sidebar } from '../../components/Sidebar';
import { StatTile } from '../../components/StatTile';
import { can, type Action } from '../../lib/access';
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
import { RecordDialog } from '../../components/RecordDialog';

type SummaryItem = { id: string; name?: string; status?: string; [key: string]: unknown };
type Section = 'assets' | 'tax' | 'payroll' | 'projects' | 'budgets';
const SECTIONS: Section[] = ['assets', 'tax', 'payroll', 'projects', 'budgets'];
/** What opens each tab. */
const OPENS = { assets: 'readAssets', tax: 'readTaxSummary', payroll: 'readPayroll', projects: 'readProjects', budgets: 'readBudgets' } as const satisfies Record<Section, Action>;
const ASSET_TONE = { ACTIVE: 'tone-success', DRAFT: 'tone-neutral', FULLY_DEPRECIATED: 'tone-info', DISPOSED: 'tone-neutral', IMPAIRED: 'tone-warning' } as const;
const COST_TYPES = ['LABOR', 'MATERIAL', 'EXPENSE', 'OTHER'] as const;
const amount = (value: unknown) => formatAmount(String(value ?? 0));
const text = (value: unknown) => (value === null || value === undefined ? '' : String(value));
const words = (value: unknown) => text(value).charAt(0) + text(value).slice(1).toLowerCase().replace(/_/g, ' ');

/** Fixed assets, the tax summary, payroll, projects and budgets of the entity. */
const newKey = () => globalThis.crypto?.randomUUID?.() ?? `p4-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export default function PhaseFourPage() {
  const { token, entityId, session, access } = useSession();
  const offered = SECTIONS.filter((key) => can(access, OPENS[key]));
  // Opened by hand or named in the address; else the first the reader may open.
  const [chosen, setSection] = useState<Section | null>(null);
  const section = chosen ?? offered[0] ?? 'assets';
  // Nothing loads before the address is read: it may name another tab.
  const [addressRead, setAddressRead] = useState(false);
  // Each tab's figures load when it is first opened, not all of them with the page.
  const [seen, setSeen] = useState<ReadonlySet<Section>>(new Set());
  useEffect(() => { if (addressRead) setSeen((now) => (now.has(section) ? now : new Set(now).add(section))); }, [section, addressRead]);
  const needed = (key: Section) => addressRead && (seen.has(key) || section === key) && offered.includes(key);
  const needs = { assets: needed('assets'), payroll: needed('payroll'), projects: needed('projects') };
  /** The lists that have been asked for and answered, so an empty one is not shown before its answer. */
  const [loaded, setLoaded] = useState<ReadonlySet<string>>(new Set());
  // A budget or payroll run named in the address (from the approvals inbox) opens on load.
  const [linked, setLinked] = useState<{ budget: string | null; run: string | null; leave: string | null; project: string | null; time: { projectId: string; from: string } | null }>({ budget: null, run: null, leave: null, project: null, time: null });
  useEffect(() => {
    const params = new URL(globalThis.location.href).searchParams;
    const named = params.get('section');
    if (named && (SECTIONS as string[]).includes(named)) setSection(named as Section);
    setAddressRead(true);
    const id = (key: string) => { const v = params.get(key); return v && /^[0-9a-f-]{36}$/i.test(v) ? v : null; };
    const from = params.get('from');
    setLinked({ budget: id('budget'), run: id('run'), leave: id('leave'), project: id('project'), time: id('time') ? { projectId: id('time')!, from: from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : '' } : null });
  }, []);
  const [assets, setAssets] = useState<SummaryItem[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  // The project chosen on the cost form, whose open tasks it offers.
  const [costProject, setCostProject] = useState('');
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [addingCost, setAddingCost] = useState(false);
  const [saving, setSaving] = useState(false);
  // One key per asset being registered: trying again after a lost reply finds it instead of registering a second one.
  const assetKey = useRef<string | null>(null);
  // The category chosen in the asset form: one depreciated by units asks for the total units.
  const [assetCategory, setAssetCategory] = useState('');
  const byUnits = (categories: AssetCategory[] | null) => categories?.find((c) => c.id === assetCategory)?.depreciation_method === 'UNITS_OF_PRODUCTION';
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
  const loadProjects = useCallback(() => loadPart('project-costs', needs.projects, (body) => setProjects(body['projects'] ?? [])), [loadPart, needs.projects]);
  useEffect(() => { void loadAssets(); }, [loadAssets]);
  useEffect(() => { void loadProjects(); }, [loadProjects]);
  const loadData = async () => { await Promise.all([loadAssets(), loadProjects()]); };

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
  /** Runs, payslips and what is owed are all about pay. */
  const seesPay = can(access, 'seePay');
  const loadPayroll = useCallback(async () => {
    if (!entityId || !needsPayroll) return;
    const [loadedEmployees, loadedRuns, loadedAccounts] = await Promise.all([
      settle('listEmployees', listEmployees(token, entityId), []),
      seesPay ? settle('listRuns', listRuns(token, entityId), []) : Promise.resolve([]),
      settle('loadPayrollAccounts', loadPayrollAccounts(token, entityId), null),
    ]);
    setEmployees(loadedEmployees);
    setRuns(loadedRuns);
    setPayrollAccounts(loadedAccounts);
  }, [entityId, token, needsPayroll, seesPay, settle]);
  useEffect(() => { void loadPayroll(); }, [loadPayroll]);

  const beginPayroll = useLatest();
  const loadPayrollRec = useCallback(async () => {
    if (!entityId || !payrollAsOf || !needsPayroll || !seesPay) return;
    const latest = beginPayroll();
    const found = await settle('loadPayrollReconciliation', loadPayrollReconciliation(token, entityId, payrollAsOf), null);
    if (latest()) setPayrollRec(found);
  }, [beginPayroll, entityId, token, payrollAsOf, needsPayroll, seesPay, settle]);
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
      setAddingCost(false);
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
      ...(form.get('totalUnits') ? { totalUnits: Number(form.get('totalUnits')) } : {}),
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
  const addButton = (label: string) => (
    <button className="button" type="button" disabled={!entityId} onClick={() => { assetKey.current = null; setAssetCategory(''); setAdding(true); setMessage(null); }}><Plus size={16} aria-hidden="true" /> {label}</button>
  );

  return (
    <div className="shell">
      <Sidebar active="phase4" />
      <main className="main">
        <PageHeader screen="phase4" title="Assets, tax, payroll and projects"
          actions={(section === 'assets' && mayAddAsset && addButton(t('p4.registerAsset'))) || (section === 'projects' && mayManageProjects && addButton(t('p4.newProject'))) || undefined} />
        <SessionNotice />
        <LoadProblem loads={loads} />
        <ScreenMessage ok={message?.ok} text={message?.text} />

        <TabList className="tabs section-tabs" aria-label={t('p4.area')}>
          {offered.map((key) => (
            <button key={key} type="button" role="tab" aria-selected={section === key} className={section === key ? 'tab active' : 'tab'}
              onClick={() => { setSection(key); setAdding(false); }}>{t(`p4.tab.${key}`)}</button>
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
                      canMove={can(access, 'moveAsset')} canReadEmployees={mayReadPayroll} onMoved={() => void loadData()} />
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
            {entityId && <AssetSchedulePanel token={token} entityId={entityId} refresh={`${assets.length} ${cost} ${bookValue}`} />}
            {entityId && <AssetCountsPanel token={token} entityId={entityId} canManage={can(access, 'manageAssetCounts')} canComplete={can(access, 'completeAssetCounts')} notify={notify}
              refresh={assetsChanged}
              onWriteOff={mayDispose ? (id, date) => { setDisposing(id); setDisposeDate(date); setImpairing(null); setAdding(false); setMessage(null); } : undefined}
              onImpair={mayImpair ? (id) => { setImpairing(id); setReversing(false); setDisposing(null); setAdding(false); setMessage(null); } : undefined} />}
          </>
        )}

        {section === 'tax' && <TaxSummaryPanel token={token} entityId={entityId} settle={settle} />}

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
              {seesPay && <StatTile label={t('pay.kpi.lastRun')} icon={<CircleDollarSign size={16} />} value={runs && runs[0] ? formatAmount(runs[0].gross_total) : '—'}
                foot={<span className="muted">{runs && runs[0] ? t('pay.kpi.lastRunFoot', { number: runs[0].run_number, date: runs[0].payroll_date }) : t('pay.run.none')}</span>} />}
              {seesPay && <StatTile label={t('pay.rec.unpaid')} icon={<Receipt size={16} />} value={payrollRec ? formatAmount(payrollRec.unpaidNetPay) : '—'}
                foot={<span className="muted">{t('pay.kpi.unpaidFoot', { date: payrollAsOf })}</span>} />}
            </section>
            {seesPay && <RunsPanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} runs={runs} employees={employees} chart={accounts}
              canRun={can(access, 'runPayroll')} canApprove={can(access, 'approvePayroll')} canPay={can(access, 'payPayroll')}
              accountsSet={Boolean(payrollAccounts)} userId={session?.user?.id ?? null} openRunId={linked.run} />}
            <EmployeesPanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} employees={employees}
              canManage={can(access, 'manageEmployees')} canManageItems={can(access, 'managePayItems')} />
            <LeavePanel key={linked.leave ?? 'leave'} token={token} entityId={entityId} employees={employees} notify={notify}
              canManage={can(access, 'manageLeave')} canApprove={can(access, 'approveLeave')} openLeaveId={linked.leave} />
            <PayItemsPanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} canManage={can(access, 'managePayItems')} />
            {seesPay && <RemittancesPanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} chart={accounts}
              canRemit={can(access, 'remitPayroll')} version={payrollVersion} />}
            {seesPay && <PayrollSummaryPanel token={token} entityId={entityId} version={payrollVersion} />}
            <PayrollAccountsPanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} chart={accounts}
              current={payrollAccounts} canManage={can(access, 'managePayrollAccounts')} />
            <MinimumWagePanel token={token} entityId={entityId} notify={notify} onChanged={payrollChanged} canManage={can(access, 'managePayrollAccounts')} />
            {seesPay && payrollRec !== undefined && (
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
              <FormDialog title={t('p4.newProject')} onClose={() => setAdding(false)}>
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
              </FormDialog>
            )}
            <ProjectsPanel projects={projects} token={token} entityId={entityId ?? ''} manage={mayManageProjects}
              addAction={mayManageProjects ? addButton(t('p4.newProject')) || undefined : undefined}
              onChanged={loadData} notify={notify} openId={linked.project} />
            {mayManageProjects && projects.some((p) => p.status === 'ACTIVE') && (
              <div className="actions">
                <button className="button secondary" type="button" onClick={() => { setMessage(null); setAddingCost(true); }}><Plus size={16} aria-hidden="true" /> {t('p4.recordCost')}</button>
              </div>
            )}
            {entityId && <ProjectProfitPanel token={token} entityId={entityId} />}
            {entityId && (
              <ProjectTimePanel token={token} entityId={entityId} projects={projects} userId={session?.user?.id ?? null}
                canRecord={can(access, 'recordProjectTime')} canApprove={can(access, 'approveProjectTime')} notify={notify} linked={linked.time} />
            )}
            {mayManageProjects && addingCost && (
              <FormDialog title={t('p4.recordCost')} onClose={() => setAddingCost(false)}>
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
                  <div className="actions">
                    <button className="button" type="submit" disabled={!entityId || saving}>{t('p4.recordCostButton')}</button>
                    <button className="button secondary" type="button" onClick={() => setAddingCost(false)}>{t('p4.cancel')}</button>
                  </div>
                </form>
              </FormDialog>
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
