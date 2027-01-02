'use client';

import { SeriesHint } from './SeriesHint';
import { useSeries } from './useSeries';
import { Download, Plus, Printer, Tags, Trash2, Upload } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { CsvImportPanel } from './CsvImportPanel';
import { EmptyState } from './EmptyState';
import { ConfirmButton } from './ConfirmButton';
import { LoadProblem } from './LoadProblem';
import { useLocale } from './LocaleProvider';
import { RecordDialog } from './RecordDialog';
import { PageHeader } from './PageHeader';
import { RecordHistory } from './RecordHistory';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { priceListPrintHref } from '../lib/price-list-print';
import { Sidebar } from './Sidebar';
import { can } from '../lib/access';
import { errorText } from '../lib/api-error';
import { saveText } from '../lib/audit';
import { formatAmount } from '../lib/amounts';
import { listParties, type Party } from '../lib/ar-ap';
import { listCurrencies, type Currency } from '../lib/currencies';
import { listOrderItems, type OrderItem } from '../lib/orders';
import { localToday } from '../lib/periods';
import {
  addListCustomer, changePriceList, createPriceList, exportPrices, getPriceList, importPrices, listPriceLists, priceRowsProblem, priceRowsRequest, removeListCustomer, removePrice,
  samplePriceCsv, setPrices, type ImportedPrice, type PriceList, type PriceListDetail, type PriceRow,
} from '../lib/price-lists';
import { listEntities } from '../lib/session';
import { useLoads } from '../lib/use-loads';
import { FormProblem } from './FormProblem';

const emptyRow = (date: string): PriceRow => ({ itemId: '', validFrom: date, unitPrice: '' });

/** Sales price lists: each item's price from a date on; customers on a list get its prices on their quotations and orders. */
export function PriceListsScreen() {
  const { token, entityId, access } = useSession();
  const { locale, t: tr } = useLocale();
  const mayManage = can(access, 'managePrices');
  const today = localToday(new Date());
  const [lists, setLists] = useState<PriceList[] | null>(null);
  const [items, setItems] = useState<OrderItem[]>([]);
  const [customers, setCustomers] = useState<Party[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [newList, setNewList] = useState<{ code: string; name: string; currency: string } | null>(null);
  const series = useSeries(token, entityId, 'PRICE_LIST', newList !== null);
  const [baseCurrency, setBaseCurrency] = useState('');
  const [selected, setSelected] = useState<PriceListDetail | null>(null);
  const [day, setDay] = useState(today);
  const [rows, setRows] = useState<PriceRow[] | null>(null);
  const [importing, setImporting] = useState(false);
  const [tried, setTried] = useState(false);
  const [adding, setAdding] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loads = useLoads();
  const { watch } = loads;

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    const keep = <T,>(set: (v: T) => void) => (v: T) => { if (current) set(v); };
    watch('listEntities', listEntities(token).then((all) => { if (current) setBaseCurrency(all.find((e) => e.id === entityId)?.baseCurrency ?? ''); }));
    watch('listOrderItems', listOrderItems(token, entityId).then(keep(setItems)));
    watch('listParties', listParties(token, entityId, 'ar').then(keep(setCustomers)));
    watch('listCurrencies', listCurrencies(token).then(keep(setCurrencies)));
    listPriceLists(token, entityId).then(keep(setLists), (e: unknown) => { if (current) setError(errorText(e, tr, tr('fail.loadThePriceLists'))); });
    return () => { current = false; };
  }, [token, entityId, tr, watch]);

  async function open(id: string, date = day) {
    setError('');
    try {
      setSelected(await getPriceList(token, entityId, id, date));
    } catch (e) {
      setError(errorText(e, tr, tr('fail.loadThePriceList')));
    }
  }

  async function run(work: () => Promise<void>, fallback: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
    } catch (e) {
      setError(errorText(e, tr, fallback));
    } finally {
      setBusy(false);
    }
  }

  const refresh = async (id: string) => {
    setLists(await listPriceLists(token, entityId));
    await open(id);
  };

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!newList) return;
    void run(async () => {
      const made = await createPriceList(token, entityId, { code: newList.code.trim(), name: newList.name.trim(), currency: newList.currency });
      setNotice(tr('plist.created', { code: made.code }));
      setNewList(null);
      setRows([emptyRow(today)]);
      await refresh(made.id);
    }, tr('fail.savePriceList'));
  }

  const rowsProblem = rows ? priceRowsProblem(rows, locale) : null;
  const editRow = (index: number, change: Partial<PriceRow>) => setRows((r) => (r ? r.map((x, i) => (i === index ? { ...x, ...change } : x)) : r));

  function savePrices(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !rows) return;
    setTried(true);
    if (rowsProblem) return;
    void run(async () => {
      const { saved } = await setPrices(token, entityId, selected.id, priceRowsRequest(rows));
      setNotice(tr('plist.pricesSaved', { count: saved }));
      setRows(null);
      setTried(false);
      await refresh(selected.id);
    }, tr('fail.savePrices'));
  }

  function download(list: PriceListDetail) {
    void run(async () => {
      saveText(`price-list-${list.code}-${today}.csv`, (await exportPrices(token, entityId, list.id)).csv);
    }, tr('exp.failed'));
  }

  const onList = new Set(selected?.customers.map((c) => c.id) ?? []);
  const otherList = (c: Party) => !!c.price_list_id && c.price_list_id !== selected?.id;
  const newButton = mayManage && (
    <button className="button" type="button" disabled={!entityId} onClick={() => { setNewList({ code: '', name: '', currency: baseCurrency }); setSelected(null); }}>
      <Plus size={16} aria-hidden="true" /> {tr('plist.new')}
    </button>
  );

  return (
    <div className="shell">
      <Sidebar active="ar-price-lists" />
      <main className="main">
        <PageHeader screen="ar-price-lists" title={tr('plist.title')} actions={newButton || undefined} />
        <SessionNotice />
        <LoadProblem loads={loads} />
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {newList && (
          <FormDialog title={tr('plist.new')} onClose={() => setNewList(null)}>
            <p className="muted">{tr('plist.intro')}</p>
            <form className="form" onSubmit={create}>
              <div className="field">
                <label htmlFor="plist-code">{tr('plist.code')}</label>
                <input id="plist-code" required={!series} maxLength={50} placeholder={series?.next} aria-describedby={series ? 'plist-code-hint' : undefined} value={newList.code} onChange={(e) => setNewList({ ...newList, code: e.target.value })} />
                <SeriesHint id="plist-code-hint" series={series} />
              </div>
              <div className="field">
                <label htmlFor="plist-name">{tr('plist.name')}</label>
                <input id="plist-name" required maxLength={255} value={newList.name} onChange={(e) => setNewList({ ...newList, name: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="plist-currency">{tr('inv.currency')}</label>
                <select id="plist-currency" value={newList.currency} onChange={(e) => setNewList({ ...newList, currency: e.target.value })}>
                  {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} {c.nameEn}</option>)}
                </select>
              </div>
              <div className="actions full-line">
                <button className="button" type="submit" disabled={busy}>{tr('plist.create')}</button>
                <button className="button secondary" type="button" onClick={() => setNewList(null)}>{tr('inv.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {selected && (
          <RecordDialog recordId={selected.id} onClose={() => { setSelected(null); setImporting(false); }}>
            <section className="panel">
              <div className="topbar">
                <h2>{selected.code} {selected.name}</h2>
                <div className="actions">
                  {mayManage && (
                    <button className="button secondary" type="button" disabled={busy}
                      onClick={() => void run(async () => {
                        await changePriceList(token, entityId, selected.id, { isActive: !selected.is_active });
                        setNotice(tr(selected.is_active ? 'plist.stopped' : 'plist.restarted', { code: selected.code }));
                        await refresh(selected.id);
                      }, tr('fail.savePriceList'))}>
                      {tr(selected.is_active ? 'plist.stop' : 'plist.restart')}
                    </button>
                  )}
                </div>
              </div>
              <dl className="facts">
                <dt>{tr('inv.currency')}</dt><dd>{selected.currency}</dd>
                <dt>{tr('inv.status')}</dt>
                <dd><span className={`state ${selected.is_active ? 'tone-success' : 'tone-neutral'}`}>{tr(selected.is_active ? 'plist.active' : 'plist.inactive')}</span></dd>
              </dl>
              {!selected.is_active && <p className="warning-text">{tr('plist.inactiveNote')}</p>}

              <div className="toolbar">
                <h3>{tr('plist.prices')}</h3>
                <div className="toolbar-end inline-form">
                  <label htmlFor="plist-day">{tr('plist.on')}</label>
                  <input id="plist-day" type="date" value={day} onChange={(e) => { setDay(e.target.value); if (e.target.value) void open(selected.id, e.target.value); }} />
                </div>
              </div>
              {selected.prices.length === 0 ? <p className="empty">{tr('plist.noPrices')}</p> : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>{tr('ord.item')}</th><th>{tr('plist.from')}</th><th className="number">{tr('inv.price')}</th><th />
                        {mayManage && <th aria-label={tr('inv.actions')} />}
                      </tr>
                    </thead>
                    <tbody>
                      {selected.prices.map((p) => (
                        <tr key={p.id} className={p.current ? undefined : 'muted'}>
                          <td>{p.item_code} {p.item_name}</td>
                          <td className="nowrap">{p.valid_from}</td>
                          <td className="number">{formatAmount(p.unit_price)} {selected.currency}</td>
                          <td>{p.current ? <span className="state tone-info">{tr('plist.current')}</span> : p.valid_from > selected.date ? <span className="state tone-neutral">{tr('plist.future')}</span> : null}</td>
                          {mayManage && (
                            <td className="row-actions">
                              <ConfirmButton className="icon-button" disabled={busy} label={tr('plist.removePrice', { item: p.item_code, date: p.valid_from })}
                                question={tr('plist.removePriceAsk', { item: p.item_code, date: p.valid_from })}
                                onConfirm={() => void run(async () => {
                                  await removePrice(token, entityId, selected.id, p.id);
                                  setNotice(tr('plist.priceRemoved', { item: p.item_code, date: p.valid_from }));
                                  await refresh(selected.id);
                                }, tr('fail.savePrices'))}>
                                <Trash2 size={16} aria-hidden="true" />
                              </ConfirmButton>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {!rows && !importing && (
                <div className="actions">
                  {mayManage && <button className="button" type="button" onClick={() => { setRows([emptyRow(today)]); setTried(false); }}>{tr('plist.setPrices')}</button>}
                  {mayManage && (
                    <button className="button secondary" type="button" onClick={() => { setImporting(true); setNotice(''); setError(''); }}>
                      <Upload size={16} aria-hidden="true" /> {tr('jimp.open')}
                    </button>
                  )}
                  {selected.prices.length > 0 && (
                    <button className="button secondary" type="button" disabled={busy} onClick={() => download(selected)}>
                      <Download size={16} aria-hidden="true" /> {tr('exp.button')}
                    </button>
                  )}
                  {selected.prices.length > 0 && (
                    <Link className="button secondary" href={priceListPrintHref(selected.id, selected.date)}>
                      <Printer size={16} aria-hidden="true" /> {tr('plprint.open')}
                    </Link>
                  )}
                </div>
              )}
              {mayManage && importing && (
                <CsvImportPanel<ImportedPrice> id="plimp" t={tr} title={tr('plimp.title', { code: selected.code })} sub={tr('plimp.sub', { currency: selected.currency })}
                  columns={tr('plimp.columns')}
                  run={(file, dryRun) => importPrices(token, entityId, selected.id, file, dryRun)}
                  sample={() => samplePriceCsv(token, entityId)} sampleName="price-list-sample.csv"
                  head={<tr><th>{tr('ord.item')}</th><th>{tr('plist.from')}</th><th className="number">{tr('inv.price')}</th><th className="number">{tr('plimp.before')}</th></tr>}
                  rowKey={(p) => `${p.itemCode}|${p.validFrom}`}
                  row={(p) => (
                    <>
                      <td><span className="account-code">{p.itemCode}</span> {p.itemName}</td>
                      <td className="nowrap">{p.validFrom}</td>
                      <td className="number">{formatAmount(p.unitPrice)} {selected.currency}</td>
                      <td className="number">{p.replaces === null ? <span className="muted">{tr('plimp.new')}</span> : `${formatAmount(p.replaces)} ${selected.currency}`}</td>
                    </>
                  )}
                  summary={(n) => tr(n === 1 ? 'plimp.readyOne' : 'plimp.readyMany', { n })}
                  saveLabel={(n) => tr(n === 1 ? 'plimp.saveOne' : 'plimp.saveMany', { n })}
                  onCancel={() => setImporting(false)}
                  onDone={(outcome) => {
                    setImporting(false);
                    setNotice(outcome.existed ? tr('pimp.addedBefore') : tr('plist.pricesSaved', { count: outcome.rows.length }));
                    void refresh(selected.id);
                  }} />
              )}
              {mayManage && rows && (
                <FormDialog title={tr('plist.setPrices')} onClose={() => setRows(null)}>
                  <form className="form" onSubmit={savePrices}>
                    <p className="muted full-line">{tr('plist.setNote', { currency: selected.currency })}</p>
                    <div className="table-wrap full-line">
                      <table>
                        <thead><tr><th>{tr('ord.item')}</th><th>{tr('plist.from')}</th><th className="number">{tr('inv.price')}</th><th aria-label={tr('inv.actions')} /></tr></thead>
                        <tbody>
                          {rows.map((row, index) => {
                            const label = (field: string) => tr('inv.lineField', { n: index + 1, field });
                            return (
                              <tr key={index}>
                                <td>
                                  <select id={`plist-line-${index + 1}-item`} aria-label={label(tr('ord.item'))} value={row.itemId} onChange={(e) => editRow(index, { itemId: e.target.value })}>
                                    <option value="">{tr('inv.choose')}</option>
                                    {items.filter((i) => i.is_active).map((i) => <option key={i.id} value={i.id}>{i.code} {i.name}</option>)}
                                  </select>
                                </td>
                                <td><input id={`plist-line-${index + 1}-from`} aria-label={label(tr('plist.from'))} type="date" value={row.validFrom} onChange={(e) => editRow(index, { validFrom: e.target.value })} /></td>
                                <td><input id={`plist-line-${index + 1}-price`} aria-label={label(tr('inv.price'))} className="number" inputMode="decimal" value={row.unitPrice} onChange={(e) => editRow(index, { unitPrice: e.target.value })} /></td>
                                <td className="row-actions">
                                  {rows.length > 1 && <button className="button secondary" type="button" onClick={() => setRows(rows.filter((_, i) => i !== index))}>{tr('inv.remove')}</button>}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    <div className="actions full-line">
                      <button className="button secondary" type="button" onClick={() => setRows([...rows, emptyRow(rows[rows.length - 1]?.validFrom ?? today)])}>{tr('inv.addLine')}</button>
                    </div>
                    <FormProblem problem={tried && rowsProblem} form="plist" />
                    <div className="actions full-line">
                      <button className="button" type="submit" disabled={busy}>{tr('plist.savePrices')}</button>
                      <button className="button secondary" type="button" onClick={() => setRows(null)}>{tr('inv.cancel')}</button>
                    </div>
                  </form>
                </FormDialog>
              )}

              <h3>{tr('plist.customers')}</h3>
              {selected.customers.length === 0 ? <p className="empty">{tr('plist.noCustomers')}</p> : (
                <ul className="choice-list">
                  {selected.customers.map((c) => (
                    <li key={c.id}>
                      {c.code} {c.name}{c.currency !== selected.currency && <span className="muted"> {tr('plist.otherCurrency', { currency: c.currency })}</span>}
                      {mayManage && (
                        <> <button className="button secondary" type="button" disabled={busy}
                          onClick={() => void run(async () => {
                            await removeListCustomer(token, entityId, selected.id, c.id);
                            setNotice(tr('plist.customerOff', { name: c.name }));
                            await refresh(selected.id);
                          }, tr('fail.saveListCustomers'))}>{tr('plist.takeOff')}</button></>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {mayManage && (
                <div className="inline-form">
                  <label htmlFor="plist-add-customer">{tr('plist.addCustomer')}</label>
                  <select id="plist-add-customer" value={adding} onChange={(e) => setAdding(e.target.value)}>
                    <option value="">{tr('inv.ar.chooseParty')}</option>
                    {customers.filter((c) => c.is_active && !onList.has(c.id)).map((c) => (
                      <option key={c.id} value={c.id}>{c.code} {c.name}{otherList(c) ? ` ${tr('plist.movesFrom')}` : ''}</option>
                    ))}
                  </select>
                  <button className="button secondary" type="button" disabled={busy || !adding}
                    onClick={() => void run(async () => {
                      await addListCustomer(token, entityId, selected.id, adding);
                      setNotice(tr('plist.customerOn', { name: customers.find((c) => c.id === adding)?.name ?? '' }));
                      setAdding('');
                      setCustomers(await listParties(token ?? '', entityId, 'ar'));
                      await refresh(selected.id);
                    }, tr('fail.saveListCustomers'))}>{tr('plist.putOn')}</button>
                </div>
              )}
              <RecordHistory token={token} subjectType="price_list" subjectId={selected.id} canRead={can(access, 'readAudit')} />
            </section>
          </RecordDialog>
        )}

        <section className="panel">
          <h2>{tr('plist.list')}</h2>
          {entityId && !lists && !error && <p className="empty">{tr('plist.loading')}</p>}
          {lists && lists.length === 0 && <EmptyState icon={Tags} title={tr('plist.none')} action={newButton || undefined}>{tr('plist.emptyText')}</EmptyState>}
          {lists && lists.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{tr('plist.code')}</th><th>{tr('plist.name')}</th><th>{tr('inv.currency')}</th>
                    <th className="number">{tr('plist.itemCount')}</th><th className="number">{tr('plist.customerCount')}</th><th>{tr('inv.status')}</th>
                    <th aria-label={tr('inv.actions')} />
                  </tr>
                </thead>
                <tbody>
                  {lists.map((l) => (
                    <tr key={l.id}>
                      <td><strong className="cell-title">{l.code}</strong></td><td>{l.name}</td><td>{l.currency}</td>
                      <td className="number">{l.item_count ?? 0}</td><td className="number">{l.customer_count ?? 0}</td>
                      <td><span className={`state ${l.is_active ? 'tone-success' : 'tone-neutral'}`}>{tr(l.is_active ? 'plist.active' : 'plist.inactive')}</span></td>
                      <td className="row-actions"><button className="button secondary" type="button" onClick={() => { setRows(null); setImporting(false); void open(l.id); }}>{tr('inv.open')}</button></td>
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
