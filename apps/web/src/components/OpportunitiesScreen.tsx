'use client';

import { Plus, Search, Target } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { can } from '../lib/access';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import { listParties, type Party } from '../lib/ar-ap';
import {
  getOpportunity, inFilter, leadOpen, linkQuotation, listLeads, listOpportunities, matches, opportunityForm, opportunityProblem, pipeline, quotationForOpportunityHref, saveOpportunity,
  stageOpen, STAGES, type Lead, type Opportunity, type OpportunityDetail, type OpportunityForm, type Stage,
} from '../lib/crm';
import { listCurrencies, type Currency } from '../lib/currencies';
import { problemIn } from '../lib/form-problem';
import { localToday } from '../lib/periods';
import { listQuotations, type Quotation } from '../lib/quotations';
import { listEntities } from '../lib/session';
import { useLoads } from '../lib/use-loads';
import { CrmActivities, PersonSelect, usePeople } from './CrmActivities';
import { EmptyState } from './EmptyState';
import { FormDialog } from './FormDialog';
import { FormProblem } from './FormProblem';
import { LoadProblem } from './LoadProblem';
import { useLocale } from './LocaleProvider';
import { PageHeader } from './PageHeader';
import { RecordHistory } from './RecordHistory';
import { ScreenMessage } from './ScreenMessage';
import { SeriesHint } from './SeriesHint';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { Sidebar } from './Sidebar';
import { useRecordInAddress } from './useRecordInAddress';
import { useSeries } from './useSeries';
import { RecordDialog } from './RecordDialog';

const TONE: Record<Stage, string> = { NEW: 'tone-info', QUALIFIED: 'tone-info', PROPOSAL: 'tone-warning', NEGOTIATION: 'tone-warning', WON: 'tone-success', LOST: 'tone-neutral' };

/** Possible sales: how far each one is, what it may bring, and the quotations made for it. */
export function OpportunitiesScreen() {
  const { token, entityId, access } = useSession();
  const { t } = useLocale();
  const canManage = can(access, 'manageCrm');
  const canQuote = can(access, 'createQuotation');
  const canReadQuotations = !access || access.permissions.includes('sales.quotation.read');
  const people = usePeople(token, entityId, canManage);
  const [opportunities, setOpportunities] = useState<Opportunity[] | null>(null);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [customers, setCustomers] = useState<Party[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [quotations, setQuotations] = useState<Quotation[]>([]);
  const [baseCurrency, setBaseCurrency] = useState('');
  const [filter, setFilter] = useState('open');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<OpportunityDetail | null>(null);
  const [form, setForm] = useState<{ of: Opportunity | null; f: OpportunityForm } | null>(null);
  const [adding, setAdding] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const series = useSeries(token, entityId, 'OPPORTUNITY', canManage, opportunities?.length);
  const today = localToday(new Date());

  const loads = useLoads();
  const { watch } = loads;
  const load = useCallback(async () => {
    if (!token || !entityId) return;
    try {
      setOpportunities(await listOpportunities(token, entityId));
    } catch (e) {
      setError(errorText(e, t, t('crm.opp.loadFailed')));
    }
  }, [token, entityId, t]);
  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    const keep = <T,>(set: (v: T) => void) => (v: T) => { if (current) set(v); };
    void load();
    watch('listEntities', listEntities(token).then((all) => { if (current) setBaseCurrency(all.find((e) => e.id === entityId)?.baseCurrency ?? ''); }));
    if (canManage) {
      watch('listLeads', listLeads(token, entityId).then(keep(setLeads)));
      watch('listParties', listParties(token, entityId, 'ar').then(keep(setCustomers)));
      watch('listCurrencies', listCurrencies(token).then(keep(setCurrencies)));
      if (canReadQuotations) watch('listQuotations', listQuotations(token, entityId).then(keep(setQuotations)));
    }
    return () => { current = false; };
  }, [token, entityId, load, watch, canManage, canReadQuotations]);

  async function open(id: string) {
    setAdding('');
    try {
      setSelected(await getOpportunity(token, entityId, id));
    } catch (e) {
      setError(errorText(e, t, t('crm.opp.loadFailed')));
    }
  }
  useRecordInAddress(Boolean(token && entityId), (id) => void open(id));
  // From a lead: ?newFor=<lead id> opens the window for it, once.
  const [newFor, setNewFor] = useState<string | null>(null);
  useEffect(() => { setNewFor(new globalThis.URLSearchParams(globalThis.location.search).get('newFor')); }, []);
  useEffect(() => {
    const lead = newFor ? leads.find((l) => l.id === newFor) : undefined;
    if (!lead || !baseCurrency) return;
    setNewFor(null);
    setForm({ of: null, f: opportunityForm(null, baseCurrency, lead.customerId ? `customer:${lead.customerId}` : `lead:${lead.id}`) });
  }, [newFor, leads, baseCurrency]);

  async function run(work: () => Promise<string>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const done = await work();
      setForm(null);
      setNotice(done);
      await load();
    } catch (e) {
      setError(errorText(e, t, t('crm.opp.saveFailed')));
    } finally {
      setBusy(false);
    }
  }
  const clear = () => { setTried(false); setError(''); setNotice(''); };
  const start = (of: Opportunity | null) => { setForm({ of, f: opportunityForm(of, baseCurrency) }); clear(); };
  const edit = (change: Partial<OpportunityForm>) => setForm((x) => (x ? { ...x, f: { ...x.f, ...change } } : x));
  const problem = form ? opportunityProblem(form.f, form.of !== null || series !== null) : null;

  function save(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    setTried(true);
    if (problem) return;
    void run(async () => {
      const saved = await saveOpportunity(token, entityId, form.of?.id ?? null, form.f);
      await open(saved.id);
      return t('crm.opp.saved', { number: saved.number });
    });
  }
  const link = (quotationId: string, number: string, on: boolean) => void run(async () => {
    setSelected(await linkQuotation(token, entityId, selected!.id, quotationId, on));
    setAdding('');
    return t(on ? 'crm.opp.quotationOn' : 'crm.opp.quotationOff', { number });
  });

  const shown = opportunities?.filter((o) => inFilter(filter, o.stage, stageOpen(o.stage)) && matches(query, o.number, o.title, o.partyCode, o.partyName, o.ownerName)) ?? null;
  const stages = pipeline(opportunities ?? []);
  const stage = (o: Opportunity) => <span className={`state ${TONE[o.stage]}`}>{t(`crm.stage.${o.stage}`)}</span>;
  const late = (o: Opportunity) => stageOpen(o.stage) && o.expectedClose !== null && o.expectedClose < today;
  const linkable = selected?.customerId ? quotations.filter((q) => q.party_id === selected.customerId && !selected.quotations.some((x) => x.id === q.id)) : [];
  const newButton = canManage && (
    <button className="button" type="button" disabled={!entityId || !baseCurrency} onClick={() => start(null)}><Plus size={16} aria-hidden="true" /> {t('crm.opp.new')}</button>
  );

  return (
    <div className="shell">
      <Sidebar active="crm-opportunities" />
      <main className="main">
        <PageHeader screen="crm-opportunities" title={t('crm.opp.title')} actions={newButton || undefined} />
        <SessionNotice />
        <LoadProblem loads={loads} />
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {form && (
          <FormDialog title={form.of ? t('crm.opp.change', { number: form.of.number }) : t('crm.opp.new')} onClose={() => setForm(null)}>
            <form className="form" noValidate onSubmit={save}>
              {form.of ? <p className="full-line"><span className="muted">{t('crm.opp.party')}:</span> {form.of.partyCode} {form.of.partyName}</p> : (
                <>
                  <div className="field">
                    <label htmlFor="opp-party">{t('crm.opp.party')}</label>
                    <select id="opp-party" value={form.f.party} onChange={(e) => edit({ party: e.target.value })}>
                      <option value="">{t('crm.opp.chooseParty')}</option>
                      <optgroup label={t('crm.lead.title')}>
                        {leads.filter((l) => leadOpen(l.status)).map((l) => <option key={l.id} value={`lead:${l.id}`}>{l.number} {l.name}</option>)}
                      </optgroup>
                      <optgroup label={t('crm.opp.customers')}>
                        {customers.filter((c) => c.is_active).map((c) => <option key={c.id} value={`customer:${c.id}`}>{c.code} {c.name}</option>)}
                      </optgroup>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="opp-number">{t('crm.number')}</label>
                    <input id="opp-number" maxLength={50} placeholder={series?.next} aria-describedby={series ? 'opp-number-hint' : undefined} value={form.f.number} onChange={(e) => edit({ number: e.target.value })} />
                    <SeriesHint id="opp-number-hint" series={series} />
                  </div>
                </>
              )}
              <div className="field full-line">
                <label htmlFor="opp-title">{t('crm.opp.name')}</label>
                <input id="opp-title" maxLength={255} value={form.f.title} onChange={(e) => edit({ title: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="opp-value">{t('crm.opp.value')}</label>
                <input id="opp-value" className="number" inputMode="decimal" value={form.f.expectedValue} onChange={(e) => edit({ expectedValue: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="opp-currency">{t('inv.currency')}</label>
                <select id="opp-currency" value={form.f.currency} onChange={(e) => edit({ currency: e.target.value })}>
                  {!currencies.some((c) => c.code === form.f.currency) && <option value={form.f.currency}>{form.f.currency}</option>}
                  {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} {c.nameEn}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="opp-stage">{t('crm.opp.stage')}</label>
                <select id="opp-stage" value={form.f.stage} onChange={(e) => edit({ stage: e.target.value as Stage })}>
                  {STAGES.map((s) => <option key={s} value={s}>{t(`crm.stage.${s}`)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="opp-close">{t('crm.opp.expectedClose')}</label>
                <input id="opp-close" type="date" value={form.f.expectedClose} onChange={(e) => edit({ expectedClose: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="opp-owner">{t('crm.owner')}</label>
                <PersonSelect id="opp-owner" people={people} value={form.f.ownerId} name={form.of?.ownerName} onChange={(ownerId) => edit({ ownerId })} />
              </div>
              {form.f.stage === 'LOST' && (
                <div className="field full-line">
                  <label htmlFor="opp-lost">{t('crm.lostReason')}</label>
                  <input id="opp-lost" maxLength={500} value={form.f.lostReason} onChange={(e) => edit({ lostReason: e.target.value })} />
                </div>
              )}
              <div className="field full-line">
                <label htmlFor="opp-note">{t('crm.note')}</label>
                <textarea id="opp-note" rows={3} maxLength={2000} value={form.f.note} onChange={(e) => edit({ note: e.target.value })} />
              </div>
              <FormProblem problem={tried && problem && problemIn(problem, t(`crm.problem.${problem}`))} form="opp" />
              <div className="actions full-line">
                <button className="button" type="submit" disabled={busy}>{t('crm.save')}</button>
                <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('inv.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {selected && entityId && (
          <RecordDialog recordId={selected.id} onClose={() => setSelected(null)}>
            <section className="panel">
              <div className="topbar">
                <h2>{selected.number} {selected.title}</h2>
                <div className="actions">
                  {canQuote && selected.customerId && stageOpen(selected.stage) && <Link className="button" href={quotationForOpportunityHref(selected.id)}>{t('crm.opp.newQuotation')}</Link>}
                  {canManage && <button className="button secondary" type="button" onClick={() => start(selected)}>{t('crm.change')}</button>}
                </div>
              </div>
              <dl className="facts">
                <dt>{t('crm.opp.party')}</dt>
                <dd><Link href={selected.customerId ? `/ar?activities=${selected.customerId}` : `/crm/leads?id=${selected.leadId}`}>{selected.partyCode} {selected.partyName}</Link>{!selected.customerId && <span className="muted"> ({t('crm.subject.lead')})</span>}</dd>
                <dt>{t('crm.opp.stage')}</dt><dd>{stage(selected)}</dd>
                {selected.lostReason && <><dt>{t('crm.lostReason')}</dt><dd>{selected.lostReason}</dd></>}
                <dt>{t('crm.opp.value')}</dt><dd><strong>{formatAmount(selected.expectedValue)} {selected.currency}</strong></dd>
                {selected.expectedClose && <><dt>{t('crm.opp.expectedClose')}</dt><dd>{selected.expectedClose}{late(selected) && <> <span className="state tone-warning">{t('crm.opp.late')}</span></>}</dd></>}
                <dt>{t('crm.owner')}</dt><dd>{selected.ownerName}</dd>
                {selected.note && <><dt>{t('crm.note')}</dt><dd className="pre-line" dir="auto">{selected.note}</dd></>}
              </dl>

              <h3>{t('crm.opp.quotations')}</h3>
              {!selected.customerId && <p className="muted">{t('crm.opp.leadFirst')}</p>}
              {selected.customerId && selected.quotations.length === 0 && <p className="empty">{t('crm.opp.noQuotations')}</p>}
              {selected.quotations.length > 0 && (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>{t('inv.colDate')}</th><th>{t('inv.colNumber')}</th><th className="number">{t('inv.total')}</th><th>{t('inv.status')}</th>{canManage && <th aria-label={t('inv.actions')} />}</tr></thead>
                    <tbody>
                      {selected.quotations.map((q) => (
                        <tr key={q.id}>
                          <td className="nowrap">{q.date}</td>
                          <td>{canReadQuotations ? <Link href={`/ar/quotations?id=${q.id}`}>{q.number}</Link> : q.number}</td>
                          <td className="number">{formatAmount(q.total)} {q.currency}</td><td>{t(`quo.status.${q.status}`)}</td>
                          {canManage && <td className="row-actions"><button className="button secondary small" type="button" disabled={busy} aria-label={t('crm.opp.takeOffOne', { number: q.number })} onClick={() => link(q.id, q.number, false)}>{t('crm.opp.takeOff')}</button></td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {canManage && linkable.length > 0 && (
                <div className="inline-form">
                  <label htmlFor="opp-quotation">{t('crm.opp.addQuotation')}</label>
                  <select id="opp-quotation" value={adding} onChange={(e) => setAdding(e.target.value)}>
                    <option value="">{t('inv.choose')}</option>
                    {linkable.map((q) => <option key={q.id} value={q.id}>{q.quotation_number} {q.quotation_date}</option>)}
                  </select>
                  <button className="button secondary" type="button" disabled={busy || !adding} onClick={() => link(adding, linkable.find((q) => q.id === adding)?.quotation_number ?? '', true)}>{t('crm.opp.putOn')}</button>
                </div>
              )}

              <h3>{t('crm.act.title')}</h3>
              <CrmActivities key={selected.id} token={token} entityId={entityId} subject={{ type: 'opportunity', id: selected.id }} canManage={canManage} onChanged={() => { setNotice(''); void load(); }} />
              <RecordHistory token={token} subjectType="crm_opportunity" subjectId={selected.id} canRead={can(access, 'readAudit')} />
            </section>
          </RecordDialog>
        )}

        {stages.some((s) => s.count > 0) && (
          <section className="panel">
            <h2>{t('crm.opp.pipeline')}</h2>
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('crm.opp.stage')}</th><th className="number">{t('crm.opp.count')}</th><th className="number">{t('crm.opp.value')}</th></tr></thead>
                <tbody>
                  {stages.map((s) => (
                    <tr key={s.stage}>
                      <td>{t(`crm.stage.${s.stage}`)}</td><td className="number">{s.count}</td>
                      <td className="number">{s.values.map((v) => <div key={v.currency}>{formatAmount(v.value)} {v.currency}</div>)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <section className="panel">
          <div className="toolbar">
            <h2>{t('crm.opp.list')} {shown && <span className="tab-count">{shown.length}</span>}</h2>
            <div className="toolbar-end">
              <select aria-label={t('crm.opp.stage')} value={filter} onChange={(e) => setFilter(e.target.value)}>
                <option value="open">{t('crm.filter.open')}</option>
                <option value="">{t('crm.filter.all')}</option>
                {STAGES.map((s) => <option key={s} value={s}>{t(`crm.stage.${s}`)}</option>)}
              </select>
              <div className="search-input">
                <Search size={16} aria-hidden="true" />
                <input type="search" placeholder={t('crm.opp.search')} aria-label={t('crm.opp.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
              </div>
            </div>
          </div>
          {entityId && !opportunities && !error && <p className="empty">{t('crm.loading')}</p>}
          {opportunities && opportunities.length === 0 && <EmptyState icon={Target} title={t('crm.opp.none')} action={newButton || undefined}>{t('crm.opp.emptyText')}</EmptyState>}
          {opportunities && opportunities.length > 0 && shown && shown.length === 0 && <p className="empty">{t('crm.noMatch')}</p>}
          {shown && shown.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('crm.number')}</th><th>{t('crm.opp.name')}</th><th>{t('crm.opp.party')}</th><th className="number">{t('crm.opp.value')}</th><th>{t('crm.opp.expectedClose')}</th>
                    <th>{t('crm.owner')}</th><th>{t('crm.nextFollowUp')}</th><th>{t('crm.opp.stage')}</th><th aria-label={t('inv.actions')} />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((o) => (
                    <tr key={o.id}>
                      <td className="nowrap">{o.number}</td><td><strong className="cell-title">{o.title}</strong></td><td>{o.partyName}</td>
                      <td className="number">{formatAmount(o.expectedValue)} {o.currency}</td>
                      <td className="nowrap">{o.expectedClose ?? ''}{late(o) && <> <span className="state tone-warning">{t('crm.opp.late')}</span></>}</td>
                      <td>{o.ownerName}</td><td className="nowrap">{o.nextFollowUp ?? ''}</td><td>{stage(o)}</td>
                      <td className="row-actions"><button className="button secondary" type="button" aria-label={t('crm.openOne', { name: `${o.number} ${o.title}` })} onClick={() => { clear(); void open(o.id); }}>{t('inv.open')}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {opportunities && opportunities.length >= 1000 && <p className="muted">{t('list.newest', { count: 1000 })}</p>}
        </section>
      </main>
    </div>
  );
}
