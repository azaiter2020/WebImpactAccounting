'use client';

import { BarChart3, FileDown, Webhook } from 'lucide-react';
import { useState } from 'react';
import { ConsolidationGroups } from '../../components/ConsolidationGroups';
import { EmptyState } from '../../components/EmptyState';
import { AppLink } from '../../components/AppLink';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { Sidebar } from '../../components/Sidebar';
import { canOpen } from '../../lib/access';
import { SECTIONS as SCREENS, screenLabel } from '../../lib/navigation';
import { TabList } from '../../components/TabList';

type Section = 'consolidation' | 'reporting' | 'webhooks' | 'data';
const SECTIONS: Section[] = ['consolidation', 'reporting', 'webhooks', 'data'];
/** The screens that do this work, by their key in the menu. */
const REPORTING = ['custom-statements', 'scheduled-reports'];
const DATA = ['ar', 'ap', 'accounts', 'journals', 'opening-balances', 'inventory', 'ar-price-lists'];

/** Consolidation groups, and the way to the reporting, webhook, and import and export screens. */
export default function PhaseFivePage() {
  const [section, setSection] = useState<Section>('consolidation');
  const { access } = useSession();
  const { t, locale } = useLocale();

  /** Links to the screens of a list that this user may open. */
  const screens = (keys: string[]) => SCREENS.flatMap((s) => s.links)
    .filter((link) => keys.includes(link.key) && canOpen(link.href, access))
    .map((link, i) => <span key={link.key}>{i > 0 && ' · '}<AppLink href={link.href}>{screenLabel(link.key, link.label, locale)}</AppLink></span>);

  return (
    <div className="shell">
      <Sidebar active="phase5" />
      <main className="main">
        <PageHeader screen="phase5" title="Consolidation and integrations" />
        <SessionNotice needsEntity={false} />
        <TabList className="tabs section-tabs" aria-label={t('p5.area')}>
          {SECTIONS.map((key) => (
            <button key={key} type="button" role="tab" aria-selected={section === key} className={section === key ? 'tab active' : 'tab'}
              onClick={() => setSection(key)}>{t(`p5.tab.${key}`)}</button>
          ))}
        </TabList>

        {section === 'consolidation' && <ConsolidationGroups />}

        {section === 'reporting' && (
          <section className="panel">
            <EmptyState icon={BarChart3} title={t('p5.reportingTitle')}>{t('p5.reportingBody')} {screens(REPORTING)}</EmptyState>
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
          <section className="panel">
            <EmptyState icon={FileDown} title={t('p5.dataTitle')}>{t('p5.dataBody')} {screens(DATA)}</EmptyState>
          </section>
        )}
      </main>
    </div>
  );
}
