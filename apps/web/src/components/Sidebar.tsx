'use client';

import { Building2, ChevronRight, ChevronsUpDown, LogIn, Menu, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from 'react';
import { breadcrumb, screenLabel, sectionTitle, SIDEBAR_COLLAPSED_KEY, visibleSections, type SidebarKey } from '../lib/navigation';
import { CommandMenu } from './CommandMenu';
import { useLocale } from './LocaleProvider';
import { NotificationsLink } from './NotificationsLink';
import { useSession } from './SessionProvider';
import { UserMenu } from './UserMenu';

export type { SidebarKey } from '../lib/navigation';

// Whether the menu is collapsed to icons: kept in localStorage, shared by every screen.
const COLLAPSE_EVENT = 'impact:sidebar';
function subscribeCollapsed(onChange: () => void) {
  globalThis.addEventListener(COLLAPSE_EVENT, onChange);
  globalThis.addEventListener('storage', onChange);
  return () => { globalThis.removeEventListener(COLLAPSE_EVENT, onChange); globalThis.removeEventListener('storage', onChange); };
}
const readCollapsed = () => globalThis.localStorage?.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
function setCollapsed(collapsed: boolean) {
  globalThis.localStorage?.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0');
  globalThis.dispatchEvent(new globalThis.Event(COLLAPSE_EVENT));
}

/**
 * The app's frame: the side menu (grouped by area, collapsible to icons, a
 * drawer on small screens) and the header above the screen (breadcrumb,
 * screen search, notifications, account menu). Pages render it first inside
 * `.shell`, then their `<main className="main">`. `unread` overrides the
 * notification badge (the notifications page knows it already).
 */
export function Sidebar({ active, unread }: { active: SidebarKey; unread?: number }) {
  const { ready, session, signOut, access } = useSession();
  const { locale, t } = useLocale();
  const sections = visibleSections(active, access);
  const user = session?.user;
  const collapsed = useSyncExternalStore(subscribeCollapsed, readCollapsed, () => false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const crumb = breadcrumb(active, locale);

  // Keep the current screen's link in view when the menu is taller than the window.
  const navRef = useRef<ComponentRef<'nav'>>(null);
  useEffect(() => {
    navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [active, sections.length]);

  const signOutAndLeave = () => void signOut().then(() => globalThis.location.assign('/sign-in'));
  const sidebarClass = ['sidebar', collapsed && 'collapsed', drawerOpen && 'open'].filter(Boolean).join(' ');

  return (
    <>
      <aside className={sidebarClass} aria-label={t('menu.main')}>
        <div className="sidebar-top">
          <a className="brand" href="/" title="Impact ERP">
            <span className="brand-mark" aria-hidden="true">I</span>
            <span className="brand-text">Impact ERP<small>{t('brand.tagline')}</small></span>
          </a>
          <button type="button" className="drawer-close" aria-label={t('menu.close')} onClick={() => setDrawerOpen(false)}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {ready && user && (
          <a className="workspace" href="/sign-in" title={`${session.entityName ?? t('workspace.choose')} — ${t('workspace.switch')}`}>
            <span className="workspace-icon"><Building2 size={16} aria-hidden="true" /></span>
            <span className="workspace-text">
              <strong>{session.entityName ?? t('workspace.choose')}</strong>
              <span>{session.companyName ?? t('workspace.legalEntity')}</span>
            </span>
            <ChevronsUpDown size={15} aria-hidden="true" />
          </a>
        )}

        <nav className="nav" aria-label="Main" ref={navRef}>
          {sections.map((section) => (
            <div key={section.title} role="group" aria-label={sectionTitle(section.title, locale)} className="nav-group">
              <div className="nav-section" aria-hidden="true">{sectionTitle(section.title, locale)}</div>
              {section.links.map((link) => {
                const Icon = link.icon;
                const current = active === link.key;
                const label = screenLabel(link.key, link.label, locale);
                return (
                  <a key={link.key} href={link.href} className={current ? 'active' : undefined} aria-current={current ? 'page' : undefined}
                    title={collapsed ? label : undefined}>
                    <Icon size={18} aria-hidden="true" />
                    <span className="nav-label">{label}</span>
                  </a>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          <button type="button" className="collapse-toggle" onClick={() => setCollapsed(!collapsed)}
            aria-label={collapsed ? t('menu.expand') : t('menu.collapse')} title={collapsed ? t('menu.expand') : t('menu.collapse')}>
            {collapsed ? <PanelLeftOpen size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}
            <span className="nav-label">{t('menu.collapse')}</span>
          </button>
        </div>
      </aside>
      {drawerOpen && <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)} aria-hidden="true" />}

      <header className="app-header">
        <button type="button" className="header-icon menu-button" aria-label={t('menu.open')} onClick={() => setDrawerOpen(true)}>
          <Menu size={20} aria-hidden="true" />
        </button>
        {crumb && (
          <nav className="breadcrumb" aria-label={t('breadcrumb')}>
            <span>{crumb.section}</span>
            <ChevronRight size={14} aria-hidden="true" />
            <span aria-current="page">{crumb.label}</span>
          </nav>
        )}
        <div className="header-end">
          <CommandMenu sections={sections} />
          {ready && user && <NotificationsLink active={active === 'notifications'} {...(unread === undefined ? {} : { unread })} />}
          {ready && (user
            ? <UserMenu user={user} onSignOut={signOutAndLeave} />
            : (
              <a className="button secondary" href="/sign-in">
                <LogIn size={16} aria-hidden="true" /> {session ? t('user.signInEnv') : t('user.signIn')}
              </a>
            ))}
        </div>
      </header>
    </>
  );
}
