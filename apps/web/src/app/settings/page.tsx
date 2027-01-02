'use client';

import { AppLink } from '../../components/AppLink';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { Sidebar } from '../../components/Sidebar';
import type { MessageKey } from '../../lib/i18n';
import { settingsPanel, type SettingsKey } from '../../lib/navigation';

/** What an icon says it is for: its screen's own line, but for the two screens that have none under their title. */
const aboutKey = (key: SettingsKey): MessageKey =>
  key === 'files' ? 'files.intro' : key === 'webhooks' ? 'settings.webhooks' : `page.${key}`;

/** Every setting the user may open, as icons by category. */
export default function SettingsPage() {
  const { ready, token, access } = useSession();
  const { locale, t } = useLocale();
  return (
    <div className="shell">
      <Sidebar active="settings" />
      <main className="main">
        <PageHeader screen="settings" title="Settings" />
        <SessionNotice needsEntity={false} />
        {ready && token && settingsPanel(access, locale).map(({ id, tiles }) => (
          <section key={id} className="panel" aria-labelledby={`settings-${id}`}>
            <h2 id={`settings-${id}`}>{t(`settings.${id}`)}</h2>
            <ul className="settings-tiles">
              {tiles.map(({ key, href, label, icon: Icon }) => (
                <li key={key}>
                  <AppLink className="settings-tile" href={href}>
                    <span className={`settings-icon ${id}`} aria-hidden="true"><Icon size={26} /></span>
                    <span className="settings-text"><strong>{label}</strong><span>{t(aboutKey(key))}</span></span>
                  </AppLink>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </main>
    </div>
  );
}
