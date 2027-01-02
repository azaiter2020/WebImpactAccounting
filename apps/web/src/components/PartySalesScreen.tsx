'use client';

import { Download, Printer } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useLocale } from './LocaleProvider';
import { PageHeader } from './PageHeader';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { Sidebar } from './Sidebar';
import { errorText } from '../lib/api-error';
import { formatAmount, isZeroAmount } from '../lib/amounts';
import type { Kind } from '../lib/ar-ap';
import { saveText } from '../lib/audit';
import { byCategory, categorySalesCsv, changeText, getItemParties, getItemSales, type ItemParties, hasCost, hasCategory, categoryText, marginOf, marginText, getPartySales, itemSalesCsv, monthStart, partySalesCsv, shareText, type ItemSales, type PartySales } from '../lib/party-sales';
import { localToday } from '../lib/periods';
import { statementHref } from '../lib/statements';
import { useLatest } from '../lib/use-loads';
import { TabList } from './TabList';
import { RecordDialog } from './RecordDialog';

/**
 * Sales by customer ('ar') or purchases by supplier ('ap') over a period, in the company's currency:
 * posted invoices less posted credit notes, before tax, biggest first, beside the period before.
 * Shown by customer/supplier or by item.
 */
type View = 'party' | 'item' | 'category';

export function PartySalesScreen({ kind }: { kind: Kind }) {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const screen = kind === 'ar' ? 'ar-sales' : 'ap-purchases';
  const today = localToday(new Date());
  const [from, setFrom] = useState(monthStart(today));
  const [to, setTo] = useState(today);
  const [view, setView] = useState<View>('party');
  const [report, setReport] = useState<PartySales | null>(null);
  const [byItem, setByItem] = useState<ItemSales | null>(null);
  // One item opened from the by-item table: who bought it (customers) or who it was bought from (suppliers).
  const [opened, setOpened] = useState<{ itemId: string | null; label: string } | null>(null);
  const [parties, setParties] = useState<ItemParties | null>(null);
  const [partiesError, setPartiesError] = useState('');
  useEffect(() => {
    setParties(null);
    setPartiesError('');
    if (!opened || !byItem || !token || !entityId) return;
    let current = true;
    getItemParties(token, entityId, kind, opened.itemId, byItem.from, byItem.to).then(
      (p) => { if (current) setParties(p); },
      (e) => { if (current) setPartiesError(errorText(e, t, t(kind === 'ar' ? 'psales.ar.failed' : 'psales.ap.failed'))); },
    );
    return () => { current = false; };
  }, [opened, byItem, token, entityId, kind, t]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const begin = useLatest();
  const load = useCallback(async (start: string, end: string, by: View) => {
    if (!token || !entityId) return;
    const latest = begin();
    setBusy(true);
    setError('');
    try {
      setOpened(null);
      if (by !== 'party') {
        const found = await getItemSales(token, entityId, kind, start, end);
        if (!latest()) return;
        setByItem(found);
        setReport(null);
      }
      else {
        const found = await getPartySales(token, entityId, kind, start, end);
        if (!latest()) return;
        setReport(found);
        setByItem(null);
      }
    } catch (e) {
      if (!latest()) return;
      setReport(null);
      setByItem(null);
      setError(errorText(e, t, t(kind === 'ar' ? 'psales.ar.failed' : 'psales.ap.failed')));
    } finally {
      setBusy(false);
    }
  }, [token, entityId, kind, t, begin]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(from, to, view); }, [load]);

  function show(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void load(from, to, view);
  }

  function choose(by: View) {
    if (by === view) return;
    setView(by);
    if (from && to && from <= to) void load(from, to, by);
  }

  function exportCsv() {
    if (byItem && view === 'category') {
      const csv = categorySalesCsv(byItem, {
        code: t('psales.code'), category: t('icat.category'), noCategory: t('icat.none'), items: t('icat.items'),
        invoiced: t('psales.invoiced'), credited: t('psales.credited'), net: t(`psales.${kind}.net`), previous: t('psales.previous'), totals: t('psales.totals'),
        cost: t('psales.cost'), margin: t('psales.margin'), marginPercent: t('psales.marginPercent'),
      }, locale === 'ar');
      saveText(`${kind === 'ar' ? 'sales-by-category' : 'purchases-by-category'}-${byItem.from}-${byItem.to}.csv`, csv);
      return;
    }
    if (byItem) {
      const csv = itemSalesCsv(byItem, {
        code: t('psales.code'), item: t('inv.item'), category: t('icat.category'), noItem: t('psales.noItem'), invoices: t('psales.invoices'), quantity: t('psales.quantity'),
        invoiced: t('psales.invoiced'), creditedQuantity: t('psales.creditedQuantity'), credited: t('psales.credited'),
        net: t(`psales.${kind}.net`), previous: t('psales.previous'), totals: t('psales.totals'),
        cost: t('psales.cost'), margin: t('psales.margin'), marginPercent: t('psales.marginPercent'),
      }, locale === 'ar');
      saveText(`${kind === 'ar' ? 'sales-by-item' : 'purchases-by-item'}-${byItem.from}-${byItem.to}.csv`, csv);
      return;
    }
    if (!report) return;
    const csv = partySalesCsv(report, {
      code: t('psales.code'), party: t(`inv.${kind}.party`), invoices: t('psales.invoices'), invoiced: t('psales.invoiced'), credited: t('psales.credited'),
      net: t(`psales.${kind}.net`), tax: t('psales.tax'), previous: t('psales.previous'), totals: t('psales.totals'),
    }, locale === 'ar');
    saveText(`${kind === 'ar' ? 'sales-by-customer' : 'purchases-by-supplier'}-${report.from}-${report.to}.csv`, csv);
  }

  const isZero = (v: string) => isZeroAmount(v);
  const name = (r: { name: string; nameAr: string | null }) => (locale === 'ar' && r.nameAr ? r.nameAr : r.name);
  const shown = report ?? byItem;
  const costed = !!byItem && hasCost(byItem);
  const grouped = !!byItem && hasCategory(byItem);
  const costCells = (r: { net: string; cost?: string | null }) => {
    const margin = marginOf(r.net, r.cost);
    const percent = marginText(r.net, r.cost);
    const loss = margin.startsWith('-');
    return (
      <>
        <td className="number">{isZero(r.cost ?? '0') ? <span className="muted">—</span> : formatAmount(r.cost ?? '0')}</td>
        <td className="number"><span className={loss ? 'tone-text-danger' : undefined}>{formatAmount(margin)}</span></td>
        <td className="number">{percent ? <span className={loss ? 'tone-text-danger' : undefined}><bdi>{percent}</bdi></span> : <span className="muted">—</span>}</td>
      </>
    );
  };
  const cur = shown?.currency ?? '';
  // Printed above the table, since the view tabs are not.
  const viewLabel = t(view === 'party' ? `psales.${kind}.byParty` : view === 'item' ? 'psales.byItem' : 'psales.byCategory');
  const change = (net: string, previous: string) => {
    const text = changeText(net, previous);
    if (!text) return <span className="muted">—</span>;
    return <span className={text.startsWith('-') ? 'tone-text-danger' : undefined}><bdi>{text}</bdi></span>;
  };

  return (
    <div className="shell">
      <Sidebar active={screen} />
      <main className="main">
        <PageHeader screen={screen} title={t(`psales.${kind}.title`)} actionsClassName="no-print"
          actions={<>
            <button className="button secondary" type="button" disabled={!shown || busy} onClick={() => globalThis.print()}>
              <Printer size={16} aria-hidden="true" /> {t('report.print')}
            </button>
            <button className="button secondary" type="button" disabled={!shown || shown.rows.length === 0} onClick={exportCsv}>
              <Download size={16} aria-hidden="true" /> {t('psales.csv')}
            </button>
          </>} />
        <SessionNotice />

        <section className="panel no-print">
          <TabList className="tabs" aria-label={t('psales.view')} style={{ marginBottom: 12 }}>
            <button type="button" role="tab" aria-selected={view === 'party'} className={`tab${view === 'party' ? ' active' : ''}`} onClick={() => choose('party')}>{t(`psales.${kind}.byParty`)}</button>
            <button type="button" role="tab" aria-selected={view === 'item'} className={`tab${view === 'item' ? ' active' : ''}`} onClick={() => choose('item')}>{t('psales.byItem')}</button>
            <button type="button" role="tab" aria-selected={view === 'category'} className={`tab${view === 'category' ? ' active' : ''}`} onClick={() => choose('category')}>{t('psales.byCategory')}</button>
          </TabList>
          <form className="inline-form" onSubmit={show}>
            <label htmlFor="psales-from">{t('psales.from')}</label>
            <input id="psales-from" type="date" required value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
            <label htmlFor="psales-to">{t('psales.to')}</label>
            <input id="psales-to" type="date" required value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
            <button className="button" type="submit" disabled={busy || !entityId}>{t('psales.show')}</button>
          </form>
          <p className="muted">{t(`psales.${kind}.intro`)}</p>
        </section>

        {error && <p className="error" role="alert">{error}</p>}
        {busy && !shown && <p className="muted" role="status">{t('print.loading')}</p>}

        {byItem && view === 'category' && (
          <section className="panel" aria-labelledby="psales-heading">
            <p className="print-only muted">{viewLabel}</p>
            <h2 id="psales-heading">{t('psales.period', { from: byItem.from, to: byItem.to })}</h2>
            <p className="muted">{t('psales.previousPeriod', { from: byItem.previousFrom, to: byItem.previousTo })}{cur ? ` ${t('psales.inCurrency', { currency: cur })}` : ''}</p>
            {byItem.rows.length === 0 ? <p className="empty">{t(`psales.${kind}.none`)}</p> : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t('icat.category')}</th><th className="number">{t('icat.items')}</th>
                      <th className="number">{t('psales.invoiced')}</th><th className="number">{t('psales.credited')}</th>
                      <th className="number">{t(`psales.${kind}.net`)}</th><th className="number">{t('psales.share')}</th>
                      {costed && <><th className="number">{t('psales.cost')}</th><th className="number">{t('psales.margin')}</th><th className="number">{t('psales.marginPercent')}</th></>}
                      <th className="number">{t('psales.previous')}</th><th className="number">{t('psales.change')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byCategory(byItem).map((c) => (
                      <tr key={c.code ?? 'none'}>
                        <td>{c.code === null ? <span className="muted">{t('icat.none')}</span> : <><span className="account-code">{c.code}</span> {locale === 'ar' && c.nameAr ? c.nameAr : c.name}</>}</td>
                        <td className="number">{c.items}</td>
                        <td className="number">{formatAmount(c.invoiced)}</td>
                        <td className="number">{isZero(c.credited) ? <span className="muted">—</span> : formatAmount(c.credited)}</td>
                        <td className="number"><strong>{formatAmount(c.net)}</strong></td>
                        <td className="number">{shareText(c.net, byItem.totals.net) ?? '—'}</td>
                        {costed && costCells(c)}
                        <td className="number">{formatAmount(c.previousNet)}</td>
                        <td className="number">{change(c.net, c.previousNet)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">{t('psales.totals')}</th>
                      <td />
                      <td className="number">{formatAmount(byItem.totals.invoiced)}</td>
                      <td className="number">{formatAmount(byItem.totals.credited)}</td>
                      <td className="number"><strong>{formatAmount(byItem.totals.net)} {cur}</strong></td>
                      <td />
                      {costed && costCells(byItem.totals)}
                      <td className="number">{formatAmount(byItem.totals.previousNet)}</td>
                      <td className="number">{change(byItem.totals.net, byItem.totals.previousNet)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
            {byItem.rows.length > 0 && !grouped && <p className="muted">{t('psales.noCategories')}</p>}
            {byItem.rows.length > 0 && <p className="muted">{t('psales.categoryNote')}{costed ? ` ${t('psales.costNote')}` : ''}</p>}
          </section>
        )}

        {byItem && view === 'item' && (
          <section className="panel" aria-labelledby="psales-heading">
            <p className="print-only muted">{viewLabel}</p>
            <h2 id="psales-heading">{t('psales.period', { from: byItem.from, to: byItem.to })}</h2>
            <p className="muted">{t('psales.previousPeriod', { from: byItem.previousFrom, to: byItem.previousTo })}{cur ? ` ${t('psales.inCurrency', { currency: cur })}` : ''}</p>
            {byItem.rows.length === 0 ? <p className="empty">{t(`psales.${kind}.none`)}</p> : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t('inv.item')}</th>
                      {grouped && <th>{t('icat.category')}</th>}
                      <th className="number">{t('psales.invoices')}</th><th className="number">{t('psales.quantity')}</th><th className="number">{t('psales.invoiced')}</th>
                      <th className="number">{t('psales.creditedQuantity')}</th><th className="number">{t('psales.credited')}</th>
                      <th className="number">{t(`psales.${kind}.net`)}</th><th className="number">{t('psales.share')}</th>
                      {costed && <><th className="number">{t('psales.cost')}</th><th className="number">{t('psales.margin')}</th><th className="number">{t('psales.marginPercent')}</th></>}
                      <th className="number">{t('psales.previous')}</th><th className="number">{t('psales.change')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byItem.rows.map((r) => (
                      <tr key={r.itemId ?? 'none'}>
                        <td>
                          {(() => {
                            const label = r.itemId === null ? t('psales.noItem') : `${r.code} ${(locale === 'ar' && r.nameAr ? r.nameAr : r.name) ?? ''}`;
                            const open = opened?.itemId === r.itemId;
                            return (
                              <button type="button" className="link-button" aria-expanded={open} disabled={r.invoices === 0 && isZero(r.credited)}
                                onClick={() => setOpened(open ? null : { itemId: r.itemId, label })}>
                                {r.itemId === null ? <span className="muted">{label}</span> : <><span className="account-code">{r.code}</span> {locale === 'ar' && r.nameAr ? r.nameAr : r.name}</>}
                              </button>
                            );
                          })()}
                        </td>
                        {grouped && <td>{r.category ? categoryText(r.category, locale === 'ar') : <span className="muted">—</span>}</td>}
                        <td className="number">{r.invoices}</td>
                        <td className="number">{formatAmount(r.quantity, 4)}</td>
                        <td className="number">{formatAmount(r.invoiced)}</td>
                        <td className="number">{isZero(r.creditedQuantity) ? <span className="muted">—</span> : formatAmount(r.creditedQuantity, 4)}</td>
                        <td className="number">{isZero(r.credited) ? <span className="muted">—</span> : formatAmount(r.credited)}</td>
                        <td className="number"><strong>{formatAmount(r.net)}</strong></td>
                        <td className="number">{shareText(r.net, byItem.totals.net) ?? '—'}</td>
                        {costed && costCells(r)}
                        <td className="number">{formatAmount(r.previousNet)}</td>
                        <td className="number">{change(r.net, r.previousNet)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">{t('psales.totals')}</th>
                      {grouped && <td />}
                      <td /><td />
                      <td className="number">{formatAmount(byItem.totals.invoiced)}</td>
                      <td />
                      <td className="number">{formatAmount(byItem.totals.credited)}</td>
                      <td className="number"><strong>{formatAmount(byItem.totals.net)} {cur}</strong></td>
                      <td />
                      {costed && costCells(byItem.totals)}
                      <td className="number">{formatAmount(byItem.totals.previousNet)}</td>
                      <td className="number">{change(byItem.totals.net, byItem.totals.previousNet)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
            {opened && (
              <RecordDialog onClose={() => setOpened(null)}>
                <section aria-labelledby="psales-item-heading">
                  <h3 id="psales-item-heading">{t(`psales.${kind}.itemParties`, { item: opened.label })}</h3>
                  {partiesError && <p className="error" role="alert">{partiesError}</p>}
                  {!parties && !partiesError && <p className="muted" role="status">{t('print.loading')}</p>}
                  {parties && (parties.rows.length === 0 ? <p className="empty">{t(`psales.${kind}.none`)}</p> : (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>{t(`inv.${kind}.party`)}</th>
                            <th className="number">{t('psales.invoices')}</th><th className="number">{t('psales.quantity')}</th><th className="number">{t('psales.invoiced')}</th>
                            <th className="number">{t('psales.credited')}</th><th className="number">{t(`psales.${kind}.net`)}</th><th className="number">{t('psales.share')}</th>
                            <th className="number">{t('psales.previous')}</th><th className="number">{t('psales.change')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {parties.rows.map((p) => (
                            <tr key={p.partyId}>
                              <td><span className="account-code">{p.code}</span> <Link href={statementHref(kind, p.partyId, { from: parties.from, to: parties.to })}>{name(p)}</Link></td>
                              <td className="number">{p.invoices}</td>
                              <td className="number">{formatAmount(p.quantity, 4)}</td>
                              <td className="number">{formatAmount(p.invoiced)}</td>
                              <td className="number">{isZero(p.credited) ? <span className="muted">—</span> : formatAmount(p.credited)}</td>
                              <td className="number"><strong>{formatAmount(p.net)}</strong></td>
                              <td className="number">{shareText(p.net, parties.totals.net) ?? '—'}</td>
                              <td className="number">{formatAmount(p.previousNet)}</td>
                              <td className="number">{change(p.net, p.previousNet)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </section>
              </RecordDialog>
            )}
            {byItem.rows.length > 0 && <p className="muted">{t('psales.itemNote')}{costed ? ` ${t('psales.costNote')}` : ''}</p>}
          </section>
        )}

        {report && (
          <section className="panel" aria-labelledby="psales-heading">
            <p className="print-only muted">{viewLabel}</p>
            <h2 id="psales-heading">{t('psales.period', { from: report.from, to: report.to })}</h2>
            <p className="muted">{t('psales.previousPeriod', { from: report.previousFrom, to: report.previousTo })}{cur ? ` ${t('psales.inCurrency', { currency: cur })}` : ''}</p>
            {report.rows.length === 0 ? <p className="empty">{t(`psales.${kind}.none`)}</p> : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t(`inv.${kind}.party`)}</th>
                      <th className="number">{t('psales.invoices')}</th><th className="number">{t('psales.invoiced')}</th><th className="number">{t('psales.credited')}</th>
                      <th className="number">{t(`psales.${kind}.net`)}</th><th className="number">{t('psales.share')}</th>
                      <th className="number">{t('psales.previous')}</th><th className="number">{t('psales.change')}</th><th>{t('psales.last')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((r) => (
                      <tr key={r.partyId}>
                        <td><span className="account-code">{r.code}</span> <Link href={statementHref(kind, r.partyId, { from: report.from, to: report.to })}>{name(r)}</Link></td>
                        <td className="number">{r.invoices}</td>
                        <td className="number">{formatAmount(r.invoiced)}</td>
                        <td className="number">{r.credits > 0 ? formatAmount(r.credited) : <span className="muted">—</span>}</td>
                        <td className="number"><strong>{formatAmount(r.net)}</strong></td>
                        <td className="number">{shareText(r.net, report.totals.net) ?? '—'}</td>
                        <td className="number">{formatAmount(r.previousNet)}</td>
                        <td className="number">{change(r.net, r.previousNet)}</td>
                        <td className="nowrap"><bdi>{r.lastInvoice ?? '—'}</bdi></td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">{t('psales.totals')}</th>
                      <td className="number">{report.totals.invoices}</td>
                      <td className="number">{formatAmount(report.totals.invoiced)}</td>
                      <td className="number">{formatAmount(report.totals.credited)}</td>
                      <td className="number"><strong>{formatAmount(report.totals.net)} {cur}</strong></td>
                      <td />
                      <td className="number">{formatAmount(report.totals.previousNet)}</td>
                      <td className="number">{change(report.totals.net, report.totals.previousNet)}</td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
