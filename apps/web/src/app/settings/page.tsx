'use client';

import { useSyncExternalStore } from 'react';
import { AppLink } from '../../components/AppLink';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { useSession } from '../../components/SessionProvider';
import { Sidebar } from '../../components/Sidebar';
import type { MessageKey } from '../../lib/i18n';
import { settingsPanel, type SettingsKey } from '../../lib/navigation';
import { SETTINGS_VIEW_KEY, SETTINGS_VIEWS, settingsViewOr, type SettingsView } from '../../lib/settings-view';

/** What an icon says it is for: its screen's own line, but for the two screens that have none under their title. */
const aboutKey = (key: SettingsKey): MessageKey =>
  key === 'files' ? 'files.intro' : key === 'webhooks' ? 'settings.webhooks' : `page.${key}`;

// The chosen view: kept in localStorage.
const VIEW_EVENT = 'impact:settings-view';
function subscribeView(onChange: () => void) {
  globalThis.addEventListener(VIEW_EVENT, onChange);
  globalThis.addEventListener('storage', onChange);
  return () => { globalThis.removeEventListener(VIEW_EVENT, onChange); globalThis.removeEventListener('storage', onChange); };
}
const readView = () => settingsViewOr(globalThis.localStorage?.getItem(SETTINGS_VIEW_KEY));
function setView(view: SettingsView) {
  globalThis.localStorage?.setItem(SETTINGS_VIEW_KEY, view);
  globalThis.dispatchEvent(new globalThis.Event(VIEW_EVENT));
}

const ICON_SIZE: Record<SettingsView, number> = { category: 26, 'extra-large': 56, large: 32, small: 17, details: 17 };

/** Every setting the user may open, as icons: by category, or all together by name in the size they choose. */
export default function SettingsPage() {
  const { ready, token, access } = useSession();
  const { locale, t } = useLocale();
  // Not known until the page runs in the browser: a choice made any earlier would be lost.
  const view = useSyncExternalStore(subscribeView, readView, () => null);
  const categories = ready && token && view ? settingsPanel(access, locale) : [];
  const tiles = categories.flatMap(({ id, tiles }) => tiles.map((tile) => ({ ...tile, category: id })));
  const byName = [...tiles].sort((a, b) => a.label.localeCompare(b.label, locale));

  const icon = ({ icon: Icon, category }: (typeof tiles)[number]) => (
    <span className={`settings-icon ${category}`} aria-hidden="true"><Icon size={ICON_SIZE[view ?? 'category']} /></span>
  );
  const icons = (list: typeof tiles, about: boolean) => (
    <ul className={`settings-tiles ${view}`}>
      {list.map((tile) => (
        <li key={tile.key}>
          <AppLink className="settings-tile" href={tile.href} title={about ? undefined : t(aboutKey(tile.key))}>
            {icon(tile)}
            <span className="settings-text"><strong>{tile.label}</strong>{about && <span>{t(aboutKey(tile.key))}</span>}</span>
          </AppLink>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="shell">
      <Sidebar active="settings" />
      <main className="main">
        <PageHeader screen="settings" title="Settings" actions={(
          <label className="inline-form">{t('settings.viewBy')}{' '}
            <select value={view ?? 'category'} disabled={!view} onChange={(e) => setView(settingsViewOr(e.target.value))}>
              {SETTINGS_VIEWS.map((v) => <option key={v} value={v}>{t(`settings.view.${v}`)}</option>)}
            </select>
          </label>
        )} />
        <SessionNotice needsEntity={false} />
        {view === 'category' && categories.map(({ id }) => (
          <section key={id} className="panel" aria-labelledby={`settings-${id}`}>
            <h2 id={`settings-${id}`}>{t(`settings.${id}`)}</h2>
            {icons(tiles.filter((tile) => tile.category === id), true)}
          </section>
        ))}
        {view !== 'category' && byName.length > 0 && (
          <section className="panel" aria-label={t('settings.all')}>
            {view === 'details' ? (
              <div className="table-wrap">
                <table className="settings-details">
                  <thead><tr><th>{t('settings.name')}</th><th>{t('settings.view.category')}</th><th>{t('settings.about')}</th></tr></thead>
                  <tbody>
                    {byName.map((tile) => (
                      <tr key={tile.key}>
                        <td><AppLink href={tile.href}>{icon(tile)}<strong>{tile.label}</strong></AppLink></td>
                        <td className="nowrap">{t(`settings.${tile.category}`)}</td>
                        <td>{t(aboutKey(tile.key))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : icons(byName, false)}
          </section>
        )}
      </main>
    </div>
  );
}
