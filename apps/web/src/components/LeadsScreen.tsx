'use client';

import { Plus, Search, UserPlus } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { can } from '../lib/access';
import { listAccounts, type Account } from '../lib/accounts';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import { listParties, type Party } from '../lib/ar-ap';
import {
  convertLead, convertProblem, inFilter, leadForm, leadOpen, leadProblem, LEAD_SOURCES, LEAD_STATUSES, listLeads, listOpportunities, matches, saveLead,
  type ConvertForm, type Lead, type LeadForm, type LeadSource, type LeadStatus, type Opportunity,
} from '../lib/crm';
import { listCurrencies, type Currency } from '../lib/currencies';
import { problemIn } from '../lib/form-problem';
import { postableAccounts } from '../lib/fx-revaluation';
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
import { useShownRecord } from './useShownRecord';

export const LEAD_TONE: Record<LeadStatus, string> = { NEW: 'tone-info', CONTACTED: 'tone-info', QUALIFIED: 'tone-warning', CONVERTED: 'tone-success', LOST: 'tone-neutral' };

/** Companies and people who might buy. A lead becomes a customer when they do. */
export function LeadsScreen() {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const canManage = can(access, 'manageCrm');
  const canConvert = canManage && can(access, 'createCustomer');
  const people = usePeople(token, entityId, canManage);
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [customers, setCustomers] = useState<Party[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [baseCurrency, setBaseCurrency] = useState('');
  const [filter, setFilter] = useState('open');
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [form, setForm] = useState<{ of: Lead | null; f: LeadForm } | null>(null);
  const [converting, setConverting] = useState<ConvertForm | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const selected = leads?.find((l) => l.id === openId) ?? null;
  const recordPanel = useShownRecord(selected?.id);
  const series = useSeries(token, entityId, 'LEAD', canManage, leads?.length);
  const customerSeries = useSeries(token, entityId, 'CUSTOMER', converting !== null);

  const loads = useLoads();
  const { watch } = loads;
  const load = useCallback(async () => {
    if (!token || !entityId) return;
    try {
      setLeads(await listLeads(token, entityId));
    } catch (e) {
      setError(errorText(e, t, t('crm.lead.loadFailed')));
    }
  }, [token, entityId, t]);
  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    const keep = <T,>(set: (v: T) => void) => (v: T) => { if (current) set(v); };
    void load();
    watch('listOpportunities', listOpportunities(token, entityId).then(keep(setOpportunities)));
    return () => { current = false; };
  }, [token, entityId, load, watch]);
  // What the "Make a customer" window chooses from, once it is opened.
  const choosing = converting !== null;
  useEffect(() => {
    if (!choosing || !token || !entityId) return;
    let current = true;
    const keep = <T,>(set: (v: T) => void) => (v: T) => { if (current) set(v); };
    watch('listParties', listParties(token, entityId, 'ar').then(keep(setCustomers)));
    watch('listCurrencies', listCurrencies(token).then(keep(setCurrencies)));
    watch('listEntities', listEntities(token).then((all) => { if (current) setBaseCurrency(all.find((e) => e.id === entityId)?.baseCurrency ?? ''); }));
    listAccounts(token, entityId).then((all) => { if (current) setAccounts(all.filter((a) => a.accountType === 'ASSET')); }, () => { /* Then it is set later, on the customer. */ });
    return () => { current = false; };
  }, [choosing, token, entityId, watch]);
  useRecordInAddress(Boolean(token && entityId), setOpenId);

  async function run(work: () => Promise<string>, fallback: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const done = await work();
      setForm(null);
      setConverting(null);
      setNotice(done);
      await load();
    } catch (e) {
      setError(errorText(e, t, fallback));
    } finally {
      setBusy(false);
    }
  }
  const clear = () => { setTried(false); setError(''); setNotice(''); };
  const start = (of: Lead | null) => { setForm({ of, f: leadForm(of) }); clear(); };
  const edit = (change: Partial<LeadForm>) => setForm((x) => (x ? { ...x, f: { ...x.f, ...change } } : x));
  const problem = form ? leadProblem(form.f, form.of !== null || series !== null) : null;
  const convertStop = converting ? convertProblem(converting, customerSeries !== null) : null;

  function save(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    setTried(true);
    if (problem) return;
    void run(async () => {
      const saved = await saveLead(token, entityId, form.of?.id ?? null, form.f);
      setOpenId(saved.id);
      return t('crm.lead.saved', { number: saved.number });
    }, t('crm.lead.saveFailed'));
  }
  function convert(event: FormEvent) {
    event.preventDefault();
    if (!converting || !selected) return;
    setTried(true);
    if (convertStop) return;
    void run(async () => {
      const made = await convertLead(token, entityId, selected.id, { ...converting, currency: converting.currency || baseCurrency });
      setOpportunities(await listOpportunities(token, entityId));
      return t('crm.lead.converted', { number: selected.number, code: made.customerCode, name: made.customerName });
    }, t('crm.lead.convertFailed'));
  }

  const shown = leads?.filter((l) => inFilter(filter, l.status, leadOpen(l.status)) && matches(query, l.number, l.name, l.contactName, l.email, l.phone, l.ownerName)) ?? null;
  const itsOpportunities = opportunities.filter((o) => o.leadId === selected?.id);
  const status = (l: Lead) => <span className={`state ${LEAD_TONE[l.status]}`}>{t(`crm.leadStatus.${l.status}`)}</span>;
  const text = (key: 'name' | 'contactName' | 'email' | 'phone', maxLength: number, type = 'text') => form && (
    <div className="field">
      <label htmlFor={`lead-${key}`}>{t(`crm.lead.${key}`)}</label>
      <input id={`lead-${key}`} type={type} maxLength={maxLength} dir={key === 'email' || key === 'phone' ? 'ltr' : undefined} value={form.f[key]} onChange={(e) => edit({ [key]: e.target.value })} />
    </div>
  );
  const newButton = canManage && (
    <button className="button" type="button" disabled={!entityId} onClick={() => start(null)}><Plus size={16} aria-hidden="true" /> {t('crm.lead.new')}</button>
  );

  return (
    <div className="shell">
      <Sidebar active="crm-leads" />
      <main className="main">
        <PageHeader screen="crm-leads" title={t('crm.lead.title')} actions={newButton || undefined} />
        <SessionNotice />
        <LoadProblem loads={loads} />
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {form && (
          <FormDialog title={form.of ? t('crm.lead.change', { number: form.of.number }) : t('crm.lead.new')} onClose={() => setForm(null)}>
            <form className="form" noValidate onSubmit={save}>
              {text('name', 255)}
              {!form.of && (
                <div className="field">
                  <label htmlFor="lead-number">{t('crm.number')}</label>
                  <input id="lead-number" maxLength={50} placeholder={series?.next} aria-describedby={series ? 'lead-number-hint' : undefined} value={form.f.number} onChange={(e) => edit({ number: e.target.value })} />
                  <SeriesHint id="lead-number-hint" series={series} />
                </div>
              )}
              {text('contactName', 200)}
              {text('email', 254, 'email')}
              {text('phone', 50)}
              <div className="field">
                <label htmlFor="lead-source">{t('crm.lead.source')}</label>
                <select id="lead-source" value={form.f.source} onChange={(e) => edit({ source: e.target.value as '' | LeadSource })}>
                  <option value="">{t('crm.lead.sourceUnknown')}</option>
                  {LEAD_SOURCES.map((s) => <option key={s} value={s}>{t(`crm.source.${s}`)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="lead-status">{t('inv.status')}</label>
                <select id="lead-status" value={form.f.status} onChange={(e) => edit({ status: e.target.value as LeadForm['status'] })}>
                  {LEAD_STATUSES.filter((s) => s !== 'CONVERTED').map((s) => <option key={s} value={s}>{t(`crm.leadStatus.${s}`)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="lead-owner">{t('crm.owner')}</label>
                <PersonSelect id="lead-owner" people={people} value={form.f.ownerId} name={form.of?.ownerName} onChange={(ownerId) => edit({ ownerId })} />
              </div>
              {form.f.status === 'LOST' && (
                <div className="field full-line">
                  <label htmlFor="lead-lost">{t('crm.lostReason')}</label>
                  <input id="lead-lost" maxLength={500} value={form.f.lostReason} onChange={(e) => edit({ lostReason: e.target.value })} />
                </div>
              )}
              <div className="field full-line">
                <label htmlFor="lead-note">{t('crm.note')}</label>
                <textarea id="lead-note" rows={3} maxLength={2000} value={form.f.note} onChange={(e) => edit({ note: e.target.value })} />
              </div>
              <FormProblem problem={tried && problem && problemIn(problem, t(`crm.problem.${problem}`))} form="lead" />
              <div className="actions full-line">
                <button className="button" type="submit" disabled={busy}>{t('crm.save')}</button>
                <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('inv.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {converting && selected && (
          <FormDialog title={t('crm.lead.convertTitle', { name: selected.name })} onClose={() => setConverting(null)}>
            <form className="form" noValidate onSubmit={convert}>
              <p className="muted full-line">{t('crm.lead.convertNote')}</p>
              <div className="field full-line">
                <label htmlFor="conv-customer">{t('crm.conv.which')}</label>
                <select id="conv-customer" value={converting.customerId} onChange={(e) => setConverting({ ...converting, customerId: e.target.value })}>
                  <option value="">{t('crm.conv.new', { name: selected.name })}</option>
                  {customers.filter((c) => c.is_active).map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
                </select>
              </div>
              {!converting.customerId && (
                <>
                  <div className="field">
                    <label htmlFor="conv-code">{t('crm.conv.code')}</label>
                    <input id="conv-code" maxLength={50} placeholder={customerSeries?.next} aria-describedby={customerSeries ? 'conv-code-hint' : undefined} value={converting.code} onChange={(e) => setConverting({ ...converting, code: e.target.value })} />
                    <SeriesHint id="conv-code-hint" series={customerSeries} />
                  </div>
                  <div className="field">
                    <label htmlFor="conv-currency">{t('inv.currency')}</label>
                    <select id="conv-currency" value={converting.currency || baseCurrency} onChange={(e) => setConverting({ ...converting, currency: e.target.value })}>
                      {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} {c.nameEn}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="conv-days">{t('crm.conv.days')}</label>
                    <input id="conv-days" inputMode="numeric" className="number" value={converting.paymentTermDays} onChange={(e) => setConverting({ ...converting, paymentTermDays: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="conv-account">{t('crm.conv.account')}</label>
                    <select id="conv-account" value={converting.accountId} aria-describedby="conv-account-hint" onChange={(e) => setConverting({ ...converting, accountId: e.target.value })}>
                      <option value="">{t('crm.conv.accountLater')}</option>
                      {postableAccounts(accounts).map((a) => <option key={a.id} value={a.id}>{a.code} {locale === 'ar' && a.nameAr ? a.nameAr : a.nameEn}</option>)}
                    </select>
                    <span className="muted" id="conv-account-hint">{t('crm.conv.accountHint')}</span>
                  </div>
                </>
              )}
              <FormProblem problem={tried && convertStop && problemIn(convertStop, t(`crm.problem.${convertStop}`))} form="conv" />
              <div className="actions full-line">
                <button className="button" type="submit" disabled={busy}>{t('crm.lead.convert')}</button>
                <button className="button secondary" type="button" onClick={() => setConverting(null)}>{t('inv.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {selected && entityId && (
          <section ref={recordPanel} className="panel">
            <div className="topbar">
              <h2>{selected.number} {selected.name}</h2>
              <div className="actions">
                {leadOpen(selected.status) && canConvert && (
                  <button className="button" type="button" onClick={() => { setConverting({ customerId: '', code: '', currency: '', paymentTermDays: '30', accountId: '' }); clear(); }}>{t('crm.lead.convert')}</button>
                )}
                {selected.status !== 'CONVERTED' && canManage && <button className="button secondary" type="button" onClick={() => start(selected)}>{t('crm.change')}</button>}
                {selected.status !== 'LOST' && canManage && <Link className="button secondary" href={`/crm/opportunities?newFor=${selected.id}`}>{t('crm.opp.new')}</Link>}
                <button className="button secondary" type="button" onClick={() => setOpenId(null)}>{t('inv.close')}</button>
              </div>
            </div>
            <dl className="facts">
              <dt>{t('inv.status')}</dt><dd>{status(selected)}</dd>
              {selected.lostReason && <><dt>{t('crm.lostReason')}</dt><dd>{selected.lostReason}</dd></>}
              {selected.customerCode && <><dt>{t('inv.ar.party')}</dt><dd><Link href={`/ar?activities=${selected.customerId}`}>{selected.customerCode}</Link></dd></>}
              {selected.contactName && <><dt>{t('crm.lead.contactName')}</dt><dd>{selected.contactName}</dd></>}
              {selected.email && <><dt>{t('crm.lead.email')}</dt><dd><a href={`mailto:${selected.email}`} dir="ltr">{selected.email}</a></dd></>}
              {selected.phone && <><dt>{t('crm.lead.phone')}</dt><dd><a href={`tel:${selected.phone.replace(/[^\d+]/g, '')}`} dir="ltr">{selected.phone}</a></dd></>}
              {selected.source && <><dt>{t('crm.lead.source')}</dt><dd>{t(`crm.source.${selected.source}`)}</dd></>}
              <dt>{t('crm.owner')}</dt><dd>{selected.ownerName}</dd>
              {selected.note && <><dt>{t('crm.note')}</dt><dd className="pre-line" dir="auto">{selected.note}</dd></>}
            </dl>
            {itsOpportunities.length > 0 && (
              <>
                <h3>{t('crm.opp.title')}</h3>
                <ul className="choice-list">
                  {itsOpportunities.map((o) => (
                    <li key={o.id}><Link href={`/crm/opportunities?id=${o.id}`}>{o.number} {o.title}</Link> <span className="muted">{formatAmount(o.expectedValue)} {o.currency} · {t(`crm.stage.${o.stage}`)}</span></li>
                  ))}
                </ul>
              </>
            )}
            <h3>{t('crm.act.title')}</h3>
            <CrmActivities key={selected.id} token={token} entityId={entityId} subject={{ type: 'lead', id: selected.id }} canManage={canManage} onChanged={() => { setNotice(''); void load(); }} />
            <RecordHistory token={token} subjectType="crm_lead" subjectId={selected.id} canRead={can(access, 'readAudit')} />
          </section>
        )}

        <section className="panel">
          <div className="toolbar">
            <h2>{t('crm.lead.list')} {shown && <span className="tab-count">{shown.length}</span>}</h2>
            <div className="toolbar-end">
              <select aria-label={t('inv.status')} value={filter} onChange={(e) => setFilter(e.target.value)}>
                <option value="open">{t('crm.filter.open')}</option>
                <option value="">{t('crm.filter.all')}</option>
                {LEAD_STATUSES.map((s) => <option key={s} value={s}>{t(`crm.leadStatus.${s}`)}</option>)}
              </select>
              <div className="search-input">
                <Search size={16} aria-hidden="true" />
                <input type="search" placeholder={t('crm.lead.search')} aria-label={t('crm.lead.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
              </div>
            </div>
          </div>
          {entityId && !leads && !error && <p className="empty">{t('crm.loading')}</p>}
          {leads && leads.length === 0 && <EmptyState icon={UserPlus} title={t('crm.lead.none')} action={newButton || undefined}>{t('crm.lead.emptyText')}</EmptyState>}
          {leads && leads.length > 0 && shown && shown.length === 0 && <p className="empty">{t('crm.noMatch')}</p>}
          {shown && shown.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('crm.number')}</th><th>{t('crm.lead.name')}</th><th>{t('crm.lead.contactName')}</th><th>{t('crm.lead.phone')}</th><th>{t('crm.owner')}</th>
                    <th>{t('crm.nextFollowUp')}</th><th>{t('inv.status')}</th><th aria-label={t('inv.actions')} />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((l) => (
                    <tr key={l.id}>
                      <td className="nowrap">{l.number}</td><td><strong className="cell-title">{l.name}</strong></td><td>{l.contactName ?? ''}</td>
                      <td className="nowrap"><span dir="ltr">{l.phone ?? ''}</span></td><td>{l.ownerName}</td><td className="nowrap">{l.nextFollowUp ?? ''}</td><td>{status(l)}</td>
                      <td className="row-actions"><button className="button secondary" type="button" aria-label={t('crm.openOne', { name: `${l.number} ${l.name}` })} onClick={() => { setOpenId(l.id); clear(); }}>{t('inv.open')}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {leads && leads.length >= 1000 && <p className="muted">{t('list.newest', { count: 1000 })}</p>}
        </section>
      </main>
    </div>
  );
}
