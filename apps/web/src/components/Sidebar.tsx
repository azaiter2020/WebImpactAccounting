'use client';

import { Building2, ChevronDown, ChevronRight, ChevronsUpDown, LogIn, Menu, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import {
  breadcrumb, openGroupFor, screenLabel, sectionTitle, SIDEBAR_COLLAPSED_KEY, SIDEBAR_GROUP_KEY, visibleSections, type NavLink, type NavSection, type SidebarKey,
} from '../lib/navigation';
import { BrandMark } from './BrandMark';
import { CommandMenu } from './CommandMenu';
import { AppLink } from './AppLink';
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

// Which menu group is open (one at most): kept in localStorage too, as the group's English title.
const GROUP_EVENT = 'impact:sidebar-group';
function subscribeGroup(onChange: () => void) {
  globalThis.addEventListener(GROUP_EVENT, onChange);
  globalThis.addEventListener('storage', onChange);
  return () => { globalThis.removeEventListener(GROUP_EVENT, onChange); globalThis.removeEventListener('storage', onChange); };
}
const readOpenGroup = () => globalThis.localStorage?.getItem(SIDEBAR_GROUP_KEY) || null;
function setOpenGroup(title: string | null) {
  globalThis.localStorage?.setItem(SIDEBAR_GROUP_KEY, title ?? '');
  globalThis.dispatchEvent(new globalThis.Event(GROUP_EVENT));
}

// Whether the window is wide enough for the side menu (narrower, it is a drawer that never shrinks to icons).
const WIDE = '(min-width: 901px)';
function subscribeWide(onChange: () => void) {
  const query = globalThis.matchMedia?.(WIDE);
  query?.addEventListener('change', onChange);
  return () => query?.removeEventListener('change', onChange);
}
const readWide = () => globalThis.matchMedia?.(WIDE).matches ?? true;

/** Moves the focus past the menu to the screen, without touching the address. */
function skipToContent(event: MouseEvent) {
  event.preventDefault();
  const main = globalThis.document.querySelector<ComponentRef<'main'>>('main');
  if (!main) return;
  main.tabIndex = -1;
  main.focus();
}

const groupId = (title: string) => `nav-group-${title.toLowerCase().replace(/[^a-z]+/g, '-')}`;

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
  const wide = useSyncExternalStore(subscribeWide, readWide, () => true);
  const iconMode = collapsed && wide;
  // Narrow screens: the menu is a drawer over the page. Shut, it is out of reach; open, it holds the focus until it closes.
  const drawer = !wide;
  const drawerRef = useRef<ComponentRef<'aside'>>(null);
  const menuButtonRef = useRef<ComponentRef<'button'>>(null);
  const closeDrawer = () => { setDrawerOpen(false); menuButtonRef.current?.focus(); };
  useEffect(() => {
    if (drawer && drawerOpen) drawerRef.current?.querySelector<ComponentRef<'button'>>('.drawer-close')?.focus();
  }, [drawer, drawerOpen]);
  const onDrawerKey = (event: KeyboardEvent<ComponentRef<'aside'>>) => {
    if (!drawer || !drawerOpen) return;
    if (event.key === 'Escape') { closeDrawer(); return; }
    if (event.key !== 'Tab') return;
    const stops = [...event.currentTarget.querySelectorAll<ComponentRef<'a'>>('a[href], button')]
      .filter((el) => !el.closest('[inert]') && el.getClientRects().length > 0);
    const [from, to] = event.shiftKey ? [stops[0], stops.at(-1)] : [stops.at(-1), stops[0]];
    if (globalThis.document.activeElement === from) { event.preventDefault(); to?.focus(); }
  };

  // One group is open at a time. The current screen's group opens whenever the screen changes.
  const openGroup = useSyncExternalStore(subscribeGroup, readOpenGroup, () => openGroupFor(active, null));
  useEffect(() => {
    const now = readOpenGroup();
    const next = openGroupFor(active, now);
    if (next !== now) setOpenGroup(next);
  }, [active]);

  // When the menu is taller than the window, keep in view the current screen's link, or the group just opened
  // (its header first). Folding moves them, so this runs again when a group has finished folding.
  const navRef = useRef<ComponentRef<'nav'>>(null);
  const opened = useRef<ComponentRef<'button'> | null>(null);
  const keepInView = () => {
    const button = opened.current;
    const targets = button ? [button.parentElement, button] : [navRef.current?.querySelector('a.active')];
    for (const el of targets) el?.scrollIntoView({ block: 'nearest' });
  };
  useEffect(() => {
    opened.current = null;
    keepInView();
  }, [active, sections.length]);
  const toggleGroup = (title: string, button: ComponentRef<'button'>) => {
    opened.current = button;
    setOpenGroup(openGroup === title ? null : title);
  };

  // Narrowed to icons, a group's screens show in a panel beside its icon.
  const [flyout, setFlyout] = useState<{ title: string; top: number; focus: boolean } | null>(null);
  const flyoutRef = useRef<ComponentRef<'div'>>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelClose = () => clearTimeout(closeTimer.current);
  const closeSoon = () => { cancelClose(); closeTimer.current = setTimeout(() => setFlyout(null), 160); };
  const openFlyout = (title: string, button: ComponentRef<'button'>, focus = false) => {
    cancelClose();
    setFlyout({ title, top: button.getBoundingClientRect().top, focus });
  };
  const toggleOf = (title: string) => navRef.current?.querySelector<ComponentRef<'button'>>(`[data-group="${title}"]`);
  const closeFlyout = (refocus: boolean) => {
    const title = flyout?.title;
    setFlyout(null);
    if (refocus && title) toggleOf(title)?.focus();
  };
  useEffect(() => { if (!iconMode) setFlyout(null); }, [iconMode]);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  useLayoutEffect(() => {
    const panel = flyoutRef.current;
    if (!panel || !flyout) return;
    // Keep the panel inside the window, and move into it when opened from the keyboard.
    const overflow = panel.getBoundingClientRect().bottom - (globalThis.innerHeight - 8);
    if (overflow > 0) panel.style.top = `${Math.max(8, flyout.top - overflow)}px`;
    if (flyout.focus) panel.querySelector<ComponentRef<'a'>>('a')?.focus();
  }, [flyout]);
  useEffect(() => {
    if (!flyout) return;
    const onPointer = (event: { target: unknown }) => {
      const target = event.target as ComponentRef<'div'>;
      if (!flyoutRef.current?.contains(target) && !toggleOf(flyout.title)?.contains(target)) setFlyout(null);
    };
    globalThis.document.addEventListener('pointerdown', onPointer);
    return () => globalThis.document.removeEventListener('pointerdown', onPointer);
  }, [flyout]);

  const renderLink = (link: NavLink, tip: boolean) => {
    const Icon = link.icon;
    const current = active === link.key;
    const label = screenLabel(link.key, link.label, locale);
    return (
      <AppLink key={link.key} href={link.href} className={current ? 'active' : undefined} aria-current={current ? 'page' : undefined}
        title={tip ? label : undefined}>
        <Icon size={18} aria-hidden="true" />
        <span className="nav-label">{label}</span>
      </AppLink>
    );
  };

  const renderGroup = (section: NavSection): ReactNode => {
    const title = sectionTitle(section.title, locale);
    if (section.panel) {
      // One entry for the whole section: marked on each of its screens, and the way back from them.
      const [home] = section.links;
      const inside = section.links.some((l) => l.key === active);
      const Icon = section.icon;
      return home && (
        <div key={section.title} className="nav-group single">
          <AppLink href={home.href} className={inside ? 'active' : undefined} aria-current={active === home.key ? 'page' : inside ? 'true' : undefined}
            title={collapsed ? title : undefined}>
            <Icon size={18} aria-hidden="true" />
            <span className="nav-label">{title}</span>
          </AppLink>
        </div>
      );
    }
    if (section.pinned) {
      return <div key={section.title} role="group" aria-label={title} className="nav-group pinned">{section.links.map((l) => renderLink(l, collapsed))}</div>;
    }
    const GroupIcon = section.icon;
    const open = openGroup === section.title;
    const holdsActive = section.links.some((l) => l.key === active);
    const id = groupId(section.title);
    const flyoutOpen = flyout?.title === section.title;
    return (
      <div key={section.title} role="group" aria-label={title}
        className={['nav-group', open ? 'open' : 'closed', holdsActive && 'has-active'].filter(Boolean).join(' ')}>
        <button type="button" className="nav-group-toggle" data-group={section.title}
          aria-expanded={iconMode ? flyoutOpen : open} aria-controls={iconMode ? (flyoutOpen ? 'nav-flyout' : undefined) : id}
          title={iconMode && !flyoutOpen ? title : undefined}
          onClick={(event) => {
            if (!iconMode) { toggleGroup(section.title, event.currentTarget); return; }
            if (flyoutOpen && event.detail > 0) { setFlyout(null); return; }
            openFlyout(section.title, event.currentTarget, event.detail === 0);
          }}
          onMouseEnter={iconMode ? (event) => openFlyout(section.title, event.currentTarget) : undefined}
          onMouseLeave={iconMode ? closeSoon : undefined}
          onKeyDown={flyoutOpen ? (event) => { if (event.key === 'Escape') setFlyout(null); } : undefined}>
          <GroupIcon size={18} aria-hidden="true" className="nav-group-icon" />
          <span className="nav-label">{title}</span>
          <ChevronDown size={15} aria-hidden="true" className="nav-chevron" />
        </button>
        <div className="nav-group-links" id={id} inert={!open || iconMode}>
          <div className="nav-group-inner">{section.links.map((l) => renderLink(l, false))}</div>
        </div>
      </div>
    );
  };
  const flyoutSection = iconMode && flyout ? sections.find((s) => s.title === flyout.title) : undefined;

  const signOutAndLeave = () => void signOut().then(() => globalThis.location.assign('/sign-in'));
  const sidebarClass = ['sidebar', collapsed && 'collapsed', drawerOpen && 'open'].filter(Boolean).join(' ');

  return (
    <>
      <a className="skip-link no-print" href="#main" onClick={skipToContent}>{t('menu.skip')}</a>
      <aside className={sidebarClass} aria-label={t('menu.main')} ref={drawerRef} inert={drawer && !drawerOpen} onKeyDown={onDrawerKey}>
        <div className="sidebar-top">
          <AppLink className="brand" href="/" title="Impact Accounting System">
            <BrandMark />
            <span className="brand-text">Impact Accounting System<small>{t('brand.tagline')}</small></span>
          </AppLink>
          <button type="button" className="drawer-close" aria-label={t('menu.close')} onClick={closeDrawer}>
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

        <nav className="nav" aria-label="Main" ref={navRef}
          onTransitionEnd={(event) => { if (event.propertyName === 'grid-template-rows') keepInView(); }}>
          {sections.map(renderGroup)}
        </nav>

        {flyoutSection && flyout && (
          <div className="nav-flyout" id="nav-flyout" role="group" aria-label={sectionTitle(flyoutSection.title, locale)} ref={flyoutRef}
            style={{ top: flyout.top }} onMouseEnter={cancelClose} onMouseLeave={closeSoon}
            onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); closeFlyout(true); } }}
            onBlur={(event) => {
              const next = event.relatedTarget;
              if (next && !event.currentTarget.contains(next) && !toggleOf(flyoutSection.title)?.contains(next)) setFlyout(null);
            }}>
            <div className="nav-flyout-title">{sectionTitle(flyoutSection.title, locale)}</div>
            {flyoutSection.links.map((l) => renderLink(l, false))}
          </div>
        )}

        <div className="sidebar-foot">
          <button type="button" className="collapse-toggle" onClick={() => setCollapsed(!collapsed)}
            aria-label={collapsed ? t('menu.expand') : t('menu.collapse')} title={collapsed ? t('menu.expand') : t('menu.collapse')}>
            {collapsed ? <PanelLeftOpen size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}
            <span className="nav-label">{t('menu.collapse')}</span>
          </button>
        </div>
      </aside>
      {drawerOpen && <div className="drawer-backdrop" onClick={closeDrawer} aria-hidden="true" />}

      <header className="app-header">
        <button type="button" className="header-icon menu-button" aria-label={t('menu.open')} ref={menuButtonRef} aria-expanded={drawerOpen} onClick={() => setDrawerOpen(true)}>
          <Menu size={20} aria-hidden="true" />
        </button>
        {crumb && (
          <nav className="breadcrumb" aria-label={t('breadcrumb')}>
            {crumb.section !== crumb.label && (
              <>
                {crumb.href ? <AppLink href={crumb.href}>{crumb.section}</AppLink> : <span>{crumb.section}</span>}
                <ChevronRight size={14} aria-hidden="true" />
              </>
            )}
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
