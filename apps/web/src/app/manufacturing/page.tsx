'use client';

import { Factory, Layers, PackageCheck, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ScreenMessage } from '../../components/ScreenMessage';
import { EmptyState } from '../../components/EmptyState';
import { LoadProblem } from '../../components/LoadProblem';
import { useLocale } from '../../components/LocaleProvider';
import {
  BomsPanel, ManufacturingAccountsPanel, NewOrderForm, OrderView, OrdersTable, WipPanel,
} from '../../components/ManufacturingWork';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { Sidebar } from '../../components/Sidebar';
import { StatTile } from '../../components/StatTile';
import { can, canOpen } from '../../lib/access';
import { errorText, readApiError } from '../../lib/api-error';
import { formatAmount, sumShown } from '../../lib/amounts';
import { listAccounts, type Account } from '../../lib/fx-revaluation';
import { listWarehouses, type Item, type Warehouse } from '../../lib/inventory';
import {
  getManufacturingAccounts, getOrder, listBoms, listOrders, loadWip,
  type Bom, type ManufacturingAccounts, type OrderDetail, type ProductionOrder, type WipReconciliation,
} from '../../lib/manufacturing';
import { today } from '../../lib/reconciliation';
import { useLatest, useLoads } from '../../lib/use-loads';
import { TabList } from '../../components/TabList';

const SECTIONS = ['orders', 'boms', 'wip'] as const;
type Section = (typeof SECTIONS)[number];

/** Raw materials into production, finished goods into stock at actual cost, and the work in progress between. */
export default function ManufacturingPage() {
  const [section, setSection] = useState<Section>('orders');
  const [orders, setOrders] = useState<ProductionOrder[] | null>(null);
  const [boms, setBoms] = useState<Bom[] | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [settings, setSettings] = useState<ManufacturingAccounts | null | undefined>(undefined);
  const [wip, setWip] = useState<WipReconciliation | null>(null);
  const [asOf, setAsOf] = useState(today);
  const [open, setOpen] = useState<OrderDetail | null>(null);
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const { token, entityId, access } = useSession();
  const { t } = useLocale();
  const seesCosts = can(access, 'seeCosts');
  const may = { create: can(access, 'createProductionOrder'), execute: can(access, 'executeProduction') };
  const mayManageBoms = can(access, 'manageBoms');
  const mayManageAccounts = can(access, 'manageManufacturingAccounts');
  const notify = (text: string, ok: boolean) => setMessage(text ? { text, ok } : null);

  const loads = useLoads();
  const { settle, watch } = loads;

  const loadOrders = useCallback(async () => {
    if (!entityId) return;
    setOrders(await settle('listOrders', listOrders(token, entityId), []));
  }, [token, entityId, settle]);

  const loadBoms = useCallback(async () => {
    if (!entityId) return;
    setBoms(await settle('listBoms', listBoms(token, entityId), []));
  }, [token, entityId, settle]);

  const loadSettings = useCallback(async () => {
    if (!entityId) return;
    setSettings(await settle('getManufacturingAccounts', getManufacturingAccounts(token, entityId), null));
  }, [token, entityId, settle]);

  const begin = useLatest();
  const loadWipNow = useCallback(async () => {
    if (!entityId || !asOf || !seesCosts) return;
    const latest = begin();
    const found = await settle('loadWip', loadWip(token, entityId, asOf), null);
    if (latest()) setWip(found);
  }, [token, entityId, asOf, seesCosts, settle, begin]);

  useEffect(() => { void loadOrders(); }, [loadOrders]);
  useEffect(() => { void loadBoms(); }, [loadBoms]);
  useEffect(() => { void loadSettings(); }, [loadSettings]);
  useEffect(() => { void loadWipNow(); }, [loadWipNow]);

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    const headers = { Authorization: `Bearer ${token}` };
    watch('items', fetch(`/api/v1/entities/${entityId}/items`, { headers, cache: 'no-store' })
      .then(async (r) => { if (!r.ok) throw await readApiError(r, 'Unable to load the items'); return r.json(); })
      .then((body: { items?: Item[] }) => { if (current) setItems(body.items ?? []); }));
    watch('listWarehouses', listWarehouses(token, entityId).then((w) => { if (current) setWarehouses(w); }));
    watch('listAccounts', listAccounts(token, entityId).then((a) => { if (current) setAccounts(a); }, (e: unknown) => { if (current) setAccounts([]); throw e; }));
    return () => { current = false; };
  }, [token, entityId, watch]);

  async function openOrder(id: string) {
    if (!entityId) return;
    try {
      setOpen(await getOrder(token, entityId, id));
      setAdding(false);
      setSection('orders');
    } catch (e) {
      notify(errorText(e, t, t('mf.order.loadFailed')), false);
    }
  }

  // An order named in the address (?order=, from its printed page) opens once the company is known.
  useEffect(() => {
    if (!entityId) return;
    const id = new URL(globalThis.location.href).searchParams.get('order');
    if (id && /^[0-9a-f-]{36}$/i.test(id)) void openOrder(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once the company is known
  }, [entityId]);

  async function afterChange(order: OrderDetail | null) {
    if (order) setOpen(order);
    await Promise.all([loadOrders(), loadWipNow()]);
  }

  const active = (orders ?? []).filter((o) => o.status === 'DRAFT' || o.status === 'RELEASED');
  const wipTotal = sumShown(active.map((o) => o.wip_value));
  const completed = (orders ?? []).filter((o) => o.status === 'COMPLETED');
  const madeValue = sumShown(completed.map((o) => o.finished_value));
  const newButton = section === 'orders' && may.create
    ? <button className="button" type="button" disabled={!entityId} onClick={() => { setAdding(true); setOpen(null); setMessage(null); }}><Plus size={16} aria-hidden="true" /> {t('mf.order.new')}</button>
    : undefined;

  // Not open (no role for it, or the module is switched off): the header says why, nothing else to show.
  if (!canOpen('/manufacturing', access)) {
    return (
      <div className="shell">
        <Sidebar active="manufacturing" />
        <main className="main">
          <PageHeader screen="manufacturing" title="Manufacturing" />
        </main>
      </div>
    );
  }

  return (
    <div className="shell">
      <Sidebar active="manufacturing" />
      <main className="main">
        <PageHeader screen="manufacturing" title="Manufacturing" actions={newButton} />
        <SessionNotice />
        <LoadProblem loads={loads} />
        <ScreenMessage ok={message?.ok} text={message?.text} />
        {settings === null && section !== 'wip' && (
          <p className="warning-text">{t('mf.acc.missing')} {mayManageAccounts && <button className="link-button" type="button" onClick={() => setSection('wip')}>{t('mf.acc.setUp')}</button>}</p>
        )}

        <section className="kpi-row kpi-3" aria-label={t('mf.figures')}>
          <StatTile label={t('mf.kpi.open')} icon={<Factory size={16} />} value={orders ? String(active.length) : '—'}
            foot={<span className="muted">{t('mf.kpi.released', { n: active.filter((o) => o.status === 'RELEASED').length })}</span>} />
          {seesCosts && <StatTile label={t('mf.wip')} icon={<Layers size={16} />} value={orders ? formatAmount(wipTotal) : '—'} foot={<span className="muted">{t('mf.kpi.wipFoot')}</span>} />}
          <StatTile label={t('mf.kpi.made')} icon={<PackageCheck size={16} />} value={orders ? formatAmount(madeValue) : '—'}
            foot={<span className="muted">{t('mf.kpi.madeFoot', { n: completed.length })}</span>} />
        </section>

        <TabList className="tabs section-tabs" aria-label={t('mf.area')}>
          {SECTIONS.map((key) => (
            <button key={key} type="button" role="tab" aria-selected={section === key} className={section === key ? 'tab active' : 'tab'}
              onClick={() => { setSection(key); setAdding(false); }}>{t(`mf.tab.${key}`)}</button>
          ))}
        </TabList>

        {section === 'orders' && (
          <>
            {adding && entityId && (
              <NewOrderForm token={token} entityId={entityId} boms={boms ?? []} warehouses={warehouses} notify={notify}
                onCancel={() => setAdding(false)} onCreated={async (order) => { setAdding(false); setOpen(order); await loadOrders(); }} />
            )}
            {open && entityId && (
              <OrderView key={open.id} token={token} entityId={entityId} order={open} may={may} notify={notify}
                onChanged={afterChange} onClose={() => setOpen(null)} />
            )}
            <section className="panel">
              <h2>{t('mf.orders')} {orders && <span className="tab-count">{orders.length}</span>}</h2>
              {!orders && entityId && <p className="empty">{t('mf.loading')}</p>}
              {orders && orders.length === 0 && (
                <EmptyState icon={Factory} title={t('mf.order.emptyTitle')} action={newButton}>{t('mf.order.emptyBody')}</EmptyState>
              )}
              {orders && orders.length > 0 && <OrdersTable orders={orders} onOpen={(id) => void openOrder(id)} />}
            </section>
          </>
        )}

        {section === 'boms' && entityId && (
          <BomsPanel token={token} entityId={entityId} boms={boms} items={items} canManage={mayManageBoms} notify={notify} onChanged={loadBoms} />
        )}

        {section === 'wip' && entityId && (
          <>
            {settings !== undefined && (
              <ManufacturingAccountsPanel key={settings?.updatedAt ?? 'none'} token={token} entityId={entityId} saved={settings} accounts={accounts}
                canManage={mayManageAccounts} notify={notify} onSaved={async () => { await Promise.all([loadSettings(), loadWipNow()]); }} />
            )}
            {seesCosts && <WipPanel wip={wip} asOf={asOf} setAsOf={setAsOf} onOpen={(id) => void openOrder(id)} />}
          </>
        )}
      </main>
    </div>
  );
}
