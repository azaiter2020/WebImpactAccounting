'use client';

import { BarChart3, Webhook } from 'lucide-react';
import { FormEvent, useRef, useState } from 'react';
import { ConsolidationGroups } from '../../components/ConsolidationGroups';
import { EmptyState } from '../../components/EmptyState';
import { AppLink } from '../../components/AppLink';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { Sidebar } from '../../components/Sidebar';
import { can } from '../../lib/access';
import { TabList } from '../../components/TabList';

type Section = 'consolidation' | 'reporting' | 'webhooks' | 'data';
const SECTIONS: Section[] = ['consolidation', 'reporting', 'webhooks', 'data'];

/** Consolidation groups, management reporting, webhooks, and data import and export. */
export default function PhaseFivePage() {
  const [section, setSection] = useState<Section>('consolidation');
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  // Kept only while the server has not answered: trying again then cannot queue the same job twice.
  const jobKey = useRef<string | null>(null);
  const { token, access } = useSession();
  const { t } = useLocale();

  async function createJob(event: FormEvent<HTMLFormElement>, kind: 'imports' | 'exports') {
    event.preventDefault();
    setMessage(null);
    // Kept: React clears the event's currentTarget after the await.
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const failed = t(kind === 'imports' ? 'p5.importFailed' : 'p5.exportFailed');
    setBusy(true);
    try {
      const response = await fetch(`/api/v1/integrations/${kind}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({
          type: form.get('type'),
          format: form.get('format'),
          legalEntityId: form.get('legalEntityId') || undefined,
          idempotencyKey: (jobKey.current ??= `ui-${Date.now()}`),
        }),
      });
      jobKey.current = null;
      if (!response.ok) {
        setMessage({ text: (await response.json().catch(() => ({}))).error || failed, ok: false });
        return;
      }
      formElement.reset();
      setMessage({ text: t(kind === 'imports' ? 'p5.importQueued' : 'p5.exportQueued'), ok: true });
    } catch {
      setMessage({ text: failed, ok: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <Sidebar active="phase5" />
      <main className="main">
        <PageHeader screen="phase5" title="Consolidation and integrations" />
        <SessionNotice needsEntity={false} />
        {message && <p className={message.ok ? 'success' : 'error'} role="status">{message.text}</p>}
        <TabList className="tabs section-tabs" aria-label={t('p5.area')}>
          {SECTIONS.map((key) => (
            <button key={key} type="button" role="tab" aria-selected={section === key} className={section === key ? 'tab active' : 'tab'}
              onClick={() => setSection(key)}>{t(`p5.tab.${key}`)}</button>
          ))}
        </TabList>

        {section === 'consolidation' && <ConsolidationGroups />}

        {section === 'reporting' && (
          <section className="panel">
            <EmptyState icon={BarChart3} title={t('p5.reportingTitle')}>{t('p5.reportingBody')}</EmptyState>
          </section>
        )}

        {section === 'webhooks' && (
          <section className="panel">
            <EmptyState icon={Webhook} title={t('p5.webhooksTitle')}>
              {t('p5.webhooksBody')} <AppLink href="/settings/webhooks">{t('p5.webhooksLink')}</AppLink>
            </EmptyState>
          </section>
        )}

        {section === 'data' && (
          <>
            {can(access, 'queueImport') && (<section className="panel">
              <h2>{t('p5.queueImport')}</h2>
              <form className="form" onSubmit={(event) => void createJob(event, 'imports')}>
                <div className="field"><label htmlFor="importType">{t('p5.importType')}</label><input id="importType" name="type" placeholder="COA / JOURNAL / MASTER_DATA" required /></div>
                <div className="field"><label htmlFor="importFormat">{t('p5.format')}</label><select id="importFormat" name="format"><option value="CSV">CSV</option><option value="JSON">JSON</option><option value="XLSX">XLSX</option><option value="XML">XML</option></select></div>
                <div className="actions"><button className="button" type="submit" disabled={busy}>{t('p5.queueImportButton')}</button></div>
              </form>
            </section>)}
            {can(access, 'queueExport') && (<section className="panel">
              <h2>{t('p5.queueExport')}</h2>
              <form className="form" onSubmit={(event) => void createJob(event, 'exports')}>
                <div className="field"><label htmlFor="exportType">{t('p5.exportType')}</label><input id="exportType" name="type" placeholder="TRIAL_BALANCE / JOURNAL / MASTER_DATA" required /></div>
                <div className="field"><label htmlFor="exportFormat">{t('p5.format')}</label><select id="exportFormat" name="format"><option value="CSV">CSV</option><option value="JSON">JSON</option><option value="XLSX">XLSX</option><option value="XML">XML</option></select></div>
                <div className="actions"><button className="button" type="submit" disabled={busy}>{t('p5.queueExportButton')}</button></div>
              </form>
            </section>)}
          </>
        )}
      </main>
    </div>
  );
}
