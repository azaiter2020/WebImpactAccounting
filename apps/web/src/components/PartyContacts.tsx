'use client';

import { Plus, Star, Trash2 } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { errorText } from '../lib/api-error';
import type { Kind } from '../lib/ar-ap';
import {
  blankContact, contactForm, contactProblem, listContacts, removeContact, saveContact, type ContactForm, type PartyContact,
} from '../lib/party-contacts';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { ConfirmButton } from './ConfirmButton';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { RecordDialog } from './RecordDialog';

/** The people to deal with at one customer or supplier: listed for anyone who reads them, changed by those who edit the party. */
export function PartyContactsPanel({ token, entityId, kind, party, canEdit, onClose }: {
  token: string | null; entityId: string; kind: Kind; party: { id: string; code: string; name: string }; canEdit: boolean; onClose: () => void;
}) {
  const { t } = useLocale();
  const [contacts, setContacts] = useState<PartyContact[] | null>(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState<{ id: string | null; f: ContactForm } | null>(null);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    try {
      setContacts(await listContacts(token, entityId, kind, party.id));
      setError('');
    } catch (e) {
      setError(errorText(e, t, t('pcon.loadFailed')));
    }
  }, [token, entityId, kind, party.id, t]);
  useEffect(() => { void load(); }, [load]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    const p = contactProblem(form.f);
    if (p) { setProblem(problemIn(p, t(`pcon.problem.${p}`))); return; }
    setBusy(true);
    try {
      const saved = await saveContact(token, entityId, kind, party.id, form.id, form.f);
      setForm(null); setProblem('');
      setMessage(t('pcon.saved', { name: saved.name }));
      await load();
    } catch (err) {
      setProblem(errorText(err, t, t('pcon.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function remove(c: PartyContact) {
    setBusy(true);
    try {
      await removeContact(token, entityId, kind, party.id, c.id);
      setMessage(t('pcon.removed', { name: c.name }));
      if (form?.id === c.id) setForm(null);
      await load();
    } catch (err) {
      setError(errorText(err, t, t('pcon.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  const field = (key: 'name' | 'jobTitle' | 'email' | 'phone' | 'note', label: string, extra: { type?: string; dir?: 'ltr'; maxLength: number }) => form && (
    <div className={key === 'note' ? 'field full-line' : 'field'}>
      <label htmlFor={`pcon-${key}`}>{label}</label>
      <input id={`pcon-${key}`} type={extra.type ?? 'text'} dir={extra.dir} maxLength={extra.maxLength} value={form.f[key]}
        onChange={(e) => setForm({ ...form, f: { ...form.f, [key]: e.target.value } })} />
    </div>
  );

  return (
    <RecordDialog onClose={onClose}>
      <section className="panel" aria-labelledby="pcon-title">
        <div className="panel-head">
          <h2 id="pcon-title">{t('pcon.title', { code: party.code, name: party.name })}</h2>
          <div className="actions">
            {canEdit && (
              <button className="button" type="button" onClick={() => { setForm({ id: null, f: blankContact((contacts ?? []).length === 0) }); setProblem(''); setMessage(''); }}>
                <Plus size={16} aria-hidden="true" /> {t('pcon.add')}
              </button>
            )}
          </div>
        </div>
        <p className="muted">{t('pcon.intro')}</p>
        <ScreenMessage ok text={message} />
        <ScreenMessage text={error} />

        {form && (
          <FormDialog title={form.id ? t('pcon.changeTitle') : t('pcon.add')} onClose={() => { setForm(null); setProblem(''); }}>
            <form className="form" noValidate onSubmit={(e) => void save(e)} aria-label={form.id ? t('pcon.changeTitle') : t('pcon.add')}>
              {field('name', t('pcon.name'), { maxLength: 200 })}
              {field('jobTitle', t('pcon.jobTitle'), { maxLength: 200 })}
              {field('email', t('pcon.email'), { type: 'email', dir: 'ltr', maxLength: 254 })}
              {field('phone', t('pcon.phone'), { dir: 'ltr', maxLength: 50 })}
              {field('note', t('pcon.note'), { maxLength: 500 })}
              <div className="field full-line">
                <label htmlFor="pcon-primary">
                  <input id="pcon-primary" type="checkbox" checked={form.f.isPrimary} onChange={(e) => setForm({ ...form, f: { ...form.f, isPrimary: e.target.checked } })} /> {t('pcon.primary')}
                </label>
                <span className="muted">{t('pcon.primaryNote')}</span>
              </div>
              <FormProblem problem={problem} form="pcon" className="warning-text full-line" />
              <div className="actions">
                <button className="button" type="submit" disabled={busy}>{t('pcon.save')}</button>
                <button className="button secondary" type="button" onClick={() => { setForm(null); setProblem(''); }}>{t('p4.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {contacts && contacts.length === 0 && <p className="muted">{t('pcon.none')}</p>}
        {contacts && contacts.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead><tr><th>{t('pcon.name')}</th><th>{t('pcon.jobTitle')}</th><th>{t('pcon.email')}</th><th>{t('pcon.phone')}</th>
                {canEdit && <th><span className="visually-hidden">{t('p4.disp.actions')}</span></th>}</tr></thead>
              <tbody>
                {contacts.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <strong className="cell-title">{c.name}</strong>
                      {c.isPrimary && <span className="state tone-success"><Star size={12} aria-hidden="true" /> {t('pcon.main')}</span>}
                      {c.note && <div className="muted">{c.note}</div>}
                    </td>
                    <td>{c.jobTitle ?? ''}</td>
                    <td>{c.email ? <a href={`mailto:${c.email}`} dir="ltr">{c.email}</a> : ''}</td>
                    <td>{c.phone ? <a href={`tel:${c.phone.replace(/[^\d+]/g, '')}`} dir="ltr">{c.phone}</a> : ''}</td>
                    {canEdit && (
                      <td className="nowrap row-actions">
                        <button className="button secondary small" type="button" disabled={busy} onClick={() => { setForm({ id: c.id, f: contactForm(c) }); setProblem(''); setMessage(''); }}>{t('pcon.change')}</button>
                        <ConfirmButton className="button secondary small" disabled={busy} label={t('pcon.remove', { name: c.name })}
                          question={t('mem.removeAsk', { name: c.name })} onConfirm={() => void remove(c)}>
                          <Trash2 size={14} aria-hidden="true" />
                        </ConfirmButton>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </RecordDialog>
  );
}
