'use client';

import { Copy, KeyRound, ListChecks, Plus, Power, RotateCcw, Send, Trash2, Webhook as WebhookIcon } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { FormDialog } from '../../../components/FormDialog';
import { ScreenMessage } from '../../../components/ScreenMessage';
import { EmptyState } from '../../../components/EmptyState';
import { FormProblem } from '../../../components/FormProblem';
import { problemIn, type Problem } from '../../../lib/form-problem';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { SessionNotice } from '../../../components/SessionNotice';
import { Sidebar } from '../../../components/Sidebar';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { localTime as when } from '../../../lib/devices';
import type { MessageKey } from '../../../lib/i18n';
import {
  createWebhook, failureText, listDeliveries, listWebhooks, offReasonText, removeWebhook, replaceSecret, retryDelivery, retryable, sendTest,
  updateWebhook, webhookFormProblem, type Delivery, type Webhook, type WebhookEvent,
} from '../../../lib/webhooks';
import { RecordDialog } from '../../../components/RecordDialog';

const EVENT_LABEL: Record<string, MessageKey> = {
  journal_posted: 'hook.ev.journal_posted',
  customer_invoice_posted: 'hook.ev.customer_invoice_posted',
  customer_invoice_paid: 'hook.ev.customer_invoice_paid',
  customer_receipt_recorded: 'hook.ev.customer_receipt_recorded',
  supplier_invoice_posted: 'hook.ev.supplier_invoice_posted',
  supplier_invoice_paid: 'hook.ev.supplier_invoice_paid',
  supplier_payment_recorded: 'hook.ev.supplier_payment_recorded',
  webhook_test: 'hook.ev.webhook_test',
};
const STATUS_LABEL: Record<Delivery['status'], MessageKey> = {
  PENDING: 'hook.st.PENDING', DELIVERED: 'hook.st.DELIVERED', FAILED: 'hook.st.FAILED', CANCELLED: 'hook.st.CANCELLED',
};
const STATUS_CLASS: Record<Delivery['status'], string> = { PENDING: 'status warning', DELIVERED: 'status', FAILED: 'status danger', CANCELLED: 'status muted-status' };

/** A change that is confirmed first. */
type Pending = { kind: 'secret' | 'remove'; hook: Webhook };

/**
 * Settings › Webhooks: company events sent to the company's own HTTPS endpoints. Each
 * webhook has a signing secret, shown once when it is made or replaced, so the receiver
 * can check a request came from here. Deliveries are retried; a webhook that keeps
 * failing is switched off with the reason.
 */
export default function WebhooksPage() {
  const { token } = useSession();
  const { t } = useLocale();
  const [hooks, setHooks] = useState<Webhook[] | null>(null);
  const [events, setEvents] = useState<WebhookEvent[]>([]);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ endpointUrl: '', description: '', eventTypes: ['journal_posted'] as WebhookEvent[] });
  const [secret, setSecret] = useState<{ hook: string; value: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<Delivery[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem | string>('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const listed = await listWebhooks(token);
      setHooks(listed.webhooks);
      setEvents(listed.events);
    } catch (e) {
      setError(errorText(e, t, t('hook.err.load')));
    }
  }, [token, t]);
  useEffect(() => { void load(); }, [load]);

  const loadDeliveries = useCallback(async (id: string) => {
    setDeliveries(null);
    try {
      setDeliveries(await listDeliveries(token, id));
    } catch (e) {
      setError(errorText(e, t, t('hook.err.load')));
    }
  }, [token, t]);

  /** Runs a change: clears the messages, says what happened, and reloads either way (a failed test is a delivery too). */
  async function run(work: () => Promise<string | null>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const said = await work();
      if (said) setNotice(said);
    } catch (e) {
      setError(errorText(e, t, t('hook.err.save')));
    } finally {
      await load();
      if (open) await loadDeliveries(open);
      setBusy(false);
    }
  }

  function add(event: FormEvent) {
    event.preventDefault();
    const problem = webhookFormProblem(form.endpointUrl, form.eventTypes);
    if (problem) {
      setError(problemIn(problem === 'hook.err.events' ? undefined : 'url', t(problem)));
      return;
    }
    void run(async () => {
      const made = await createWebhook(token, {
        endpointUrl: form.endpointUrl.trim(), eventTypes: form.eventTypes, ...(form.description.trim() ? { description: form.description.trim() } : {}),
      });
      setSecret({ hook: made.id, value: made.signingSecret });
      setAdding(false);
      setForm({ endpointUrl: '', description: '', eventTypes: ['journal_posted'] });
      return t('hook.added');
    });
  }

  function confirmPending() {
    if (!pending) return;
    const { kind, hook } = pending;
    setPending(null);
    void run(async () => {
      if (kind === 'secret') {
        const made = await replaceSecret(token, hook.id);
        setSecret({ hook: hook.id, value: made.signingSecret });
        return t('hook.secretReplaced');
      }
      await removeWebhook(token, hook.id);
      if (open === hook.id) setOpen(null);
      return t('hook.removed', { url: hook.endpointUrl });
    });
  }

  function toggleDeliveries(id: string) {
    if (open === id) {
      setOpen(null);
      return;
    }
    setOpen(id);
    void loadDeliveries(id);
  }

  const eventNames = (types: string[]) => types.map((e) => (EVENT_LABEL[e] ? t(EVENT_LABEL[e]!) : e)).join(', ');

  return (
    <div className="shell">
      <Sidebar active="webhooks" />
      <main className="main">
        <PageHeader screen="webhooks" title="Webhooks" actions={!adding ? (
          <button type="button" className="button" onClick={() => { setAdding(true); setError(''); setNotice(''); }}>
            <Plus size={16} aria-hidden="true" /> {t('hook.add')}
          </button>
        ) : undefined} />

        <SessionNotice />
        <FormProblem problem={error} form="hook" className="error" />
        <ScreenMessage ok text={notice} />

        {secret && (
          <section className="panel narrow-panel recovery-panel" aria-labelledby="hook-secret">
            <h2 id="hook-secret"><KeyRound size={18} aria-hidden="true" /> {t('hook.secretTitle')}</h2>
            <p>{t('hook.secretIntro')}</p>
            <div className="setup-key" dir="ltr"><code>{secret.value}</code></div>
            <div className="actions">
              <button className="button secondary" type="button" onClick={() => void globalThis.navigator.clipboard?.writeText(secret.value)}>
                <Copy size={16} aria-hidden="true" /> {t('hook.copy')}
              </button>
              <button className="button" type="button" onClick={() => setSecret(null)}>{t('hook.secretSaved')}</button>
            </div>
          </section>
        )}

        {adding && (
          <FormDialog title={t('hook.add')} onClose={() => setAdding(false)}>
            <form className="form" method="post" onSubmit={add}>
              <div className="field full">
                <label htmlFor="hook-url">{t('hook.url')}</label>
                <input id="hook-url" dir="ltr" type="url" required maxLength={2000} placeholder="https://hooks.example.com/impact"
                  value={form.endpointUrl} onChange={(e) => setForm((f) => ({ ...f, endpointUrl: e.target.value }))} />
                <span className="note">{t('hook.urlNote')}</span>
              </div>
              <div className="field full">
                <label htmlFor="hook-desc">{t('hook.description')}</label>
                <input id="hook-desc" maxLength={200} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
              </div>
              <fieldset className="field full">
                <legend>{t('hook.events')}</legend>
                {events.map((ev) => (
                  <label key={ev} className="check-label">
                    <input type="checkbox" checked={form.eventTypes.includes(ev)}
                      onChange={(e) => setForm((f) => ({ ...f, eventTypes: e.target.checked ? [...f.eventTypes, ev] : f.eventTypes.filter((x) => x !== ev) }))} />
                    {' '}{EVENT_LABEL[ev] ? t(EVENT_LABEL[ev]!) : ev} <code className="muted">{ev}</code>
                  </label>
                ))}
              </fieldset>
              <div className="actions">
                <button type="button" className="button secondary" onClick={() => setAdding(false)}>{t('hook.cancel')}</button>
                <button type="submit" className="button" disabled={busy}>{t('hook.save')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        <section className="panel">
          <h2>{t('hook.listTitle')}</h2>
          <p className="muted">{t('hook.intro')}</p>
          {hooks === null && !error && <p className="muted">{t('hook.loading')}</p>}
          {hooks?.length === 0 && <EmptyState icon={WebhookIcon} title={t('hook.none')}>{t('hook.noneBody')}</EmptyState>}
          {hooks && hooks.length > 0 && (
            <ul className="key-list hook-list">
              {hooks.map((hook) => (
                <li key={hook.id}>
                  <div className="key-row">
                    <WebhookIcon size={18} aria-hidden="true" className="key-icon" />
                    <span className="key-name">
                      <strong>
                        <bdi dir="ltr" className="hook-url">{hook.endpointUrl}</bdi>
                        <span className={hook.isActive ? 'status' : 'status warning'}>{hook.isActive ? t('hook.on') : t('hook.off')}</span>
                      </strong>
                      {hook.description && <span><bdi>{hook.description}</bdi></span>}
                      <span className="muted">{t('hook.sends', { events: eventNames(hook.eventTypes) })}</span>
                      <span className="muted">
                        {hook.lastDelivery
                          ? t('hook.last', {
                            status: t(STATUS_LABEL[hook.lastDelivery.status as Delivery['status']] ?? 'hook.st.PENDING'),
                            when: when(hook.lastDelivery.at),
                          })
                          : t('hook.never')}
                      </span>
                      {!hook.isActive && hook.disabledReason && <span className="warning-text">{offReasonText(hook.disabledReason, t)}</span>}
                    </span>
                  </div>
                  <div className="actions hook-actions">
                    <button type="button" className="button secondary" disabled={busy}
                      onClick={() => void run(async () => {
                        const res = await sendTest(token, hook.id);
                        if (!res.delivered) throw new Error(t('hook.testFailed', { reason: res.error ? failureText(res.error, t) : `HTTP ${res.httpStatus ?? '?'}` }));
                        return t('hook.testOk', { status: res.httpStatus ?? 200 });
                      })}>
                      <Send size={15} aria-hidden="true" /> {t('hook.test')}
                    </button>
                    <button type="button" className="button secondary" disabled={busy}
                      onClick={() => void run(async () => {
                        await updateWebhook(token, hook.id, { isActive: !hook.isActive });
                        return hook.isActive ? t('hook.switchedOff') : t('hook.switchedOn');
                      })}>
                      <Power size={15} aria-hidden="true" /> {hook.isActive ? t('hook.switchOff') : t('hook.switchOn')}
                    </button>
                    <button type="button" className="button secondary" aria-expanded={open === hook.id} onClick={() => toggleDeliveries(hook.id)}>
                      <ListChecks size={15} aria-hidden="true" /> {t('hook.deliveries')}
                    </button>
                    <button type="button" className="button secondary" disabled={busy} onClick={() => setPending({ kind: 'secret', hook })}>
                      <KeyRound size={15} aria-hidden="true" /> {t('hook.newSecret')}
                    </button>
                    <button type="button" className="icon-button" disabled={busy} aria-label={t('hook.removeName', { url: hook.endpointUrl })}
                      onClick={() => setPending({ kind: 'remove', hook })}>
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </div>
                  {pending?.hook.id === hook.id && (
                    <div className="confirm-change">
                      <p role="alert">{pending.kind === 'secret' ? t('hook.confirmSecret') : t('hook.confirmRemove')}</p>
                      <div className="actions">
                        <button type="button" className="button danger" disabled={busy} onClick={confirmPending}>
                          {pending.kind === 'secret' ? t('hook.newSecret') : t('hook.remove')}
                        </button>
                        <button type="button" className="button secondary" onClick={() => setPending(null)}>{t('hook.cancel')}</button>
                      </div>
                    </div>
                  )}
                  {open === hook.id && (
                    <RecordDialog title={<>{t('hook.deliveries')} · <bdi>{hook.endpointUrl}</bdi></>} onClose={() => setOpen(null)}>
                      <div className="table-wrap hook-deliveries">
                        {deliveries === null ? <p className="muted">{t('hook.loading')}</p> : deliveries.length === 0 ? (
                          <p className="muted">{t('hook.noDeliveries')}</p>
                        ) : (
                          <table>
                            <thead>
                              <tr>
                                <th>{t('hook.col.when')}</th><th>{t('hook.col.event')}</th><th>{t('hook.col.status')}</th>
                                <th>{t('hook.col.attempts')}</th><th>{t('hook.col.answer')}</th><th aria-label={t('hook.col.actions')} />
                              </tr>
                            </thead>
                            <tbody>
                              {deliveries.map((d) => (
                                <tr key={d.id}>
                                  <td>{when(d.deliveredAt ?? d.createdAt)}</td>
                                  <td>{EVENT_LABEL[d.eventType] ? t(EVENT_LABEL[d.eventType]!) : d.eventType}</td>
                                  <td>
                                    <span className={STATUS_CLASS[d.status]}>{t(STATUS_LABEL[d.status])}</span>
                                    {d.status === 'PENDING' && d.nextAttemptAt && <span className="muted small"> {t('hook.nextTry', { when: when(d.nextAttemptAt) })}</span>}
                                  </td>
                                  <td className="num">{d.attempts}</td>
                                  <td><bdi>{d.error ? failureText(d.error, t) : d.httpStatus ? `HTTP ${d.httpStatus}` : '—'}{d.responseMs !== null ? ` · ${d.responseMs} ms` : ''}</bdi></td>
                                  <td>
                                    {retryable(d) && hook.isActive && (
                                      <button type="button" className="link-button" disabled={busy}
                                        onClick={() => void run(async () => { await retryDelivery(token, hook.id, d.id); return t('hook.retried'); })}>
                                        <RotateCcw size={14} aria-hidden="true" /> {t('hook.retry')}
                                      </button>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    </RecordDialog>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
