'use client';

import { Building2, ChevronDown, Fingerprint, KeyRound, Languages, LogOut } from 'lucide-react';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { roleName } from '../lib/i18n';
import type { SessionUser } from '../lib/session';
import { userInitials, userName } from '../lib/session';
import { AppLink } from './AppLink';
import { useLocale } from './LocaleProvider';

/** The header's account button: who is signed in, the account actions, and the interface language. */
export function UserMenu({ user, onSignOut }: { user: SessionUser; onSignOut: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<ComponentRef<'div'>>(null);
  const { locale, setLocale, t } = useLocale();

  // Close on a click elsewhere or Esc.
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: globalThis.PointerEvent) => { if (!ref.current?.contains(event.target as globalThis.Node)) setOpen(false); };
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    globalThis.addEventListener('pointerdown', onPointer);
    globalThis.addEventListener('keydown', onKey);
    return () => { globalThis.removeEventListener('pointerdown', onPointer); globalThis.removeEventListener('keydown', onKey); };
  }, [open]);

  const role = user.roles[0];
  // Narrow screens show the initials only: the name is said all the same.
  const label = role ? `${userName(user)}, ${roleName(locale, role)}` : userName(user);
  return (
    <div className="user-menu" ref={ref}>
      <button type="button" className="user-button" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="avatar" aria-hidden="true">{userInitials(user)}</span>
        <span className="user-button-text">
          <strong>{userName(user)}</strong>
          {role && <span>{roleName(locale, role)}</span>}
        </span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div className="menu-popover" role="menu">
          <div className="menu-head">
            <span className="avatar" aria-hidden="true">{userInitials(user)}</span>
            <div>
              <strong>{userName(user)}</strong>
              <span>{user.email}</span>
            </div>
          </div>
          {user.roles.length > 0 && (
            <div className="menu-roles">{user.roles.map((r) => <span key={r} className="tag">{roleName(locale, r)}</span>)}</div>
          )}
          <a role="menuitem" href="/sign-in"><Building2 size={16} aria-hidden="true" /> {t('user.switch')}</a>
          <AppLink role="menuitem" href="/account/password"><KeyRound size={16} aria-hidden="true" /> {t('user.password')}</AppLink>
          <AppLink role="menuitem" href="/account/security"><Fingerprint size={16} aria-hidden="true" /> {t('user.security')}</AppLink>
          <button role="menuitem" type="button" lang={locale === 'en' ? 'ar' : 'en'} title={t('language.switch')}
            onClick={() => { setLocale(locale === 'en' ? 'ar' : 'en'); setOpen(false); }}>
            <Languages size={16} aria-hidden="true" /> {t('language.other')}
          </button>
          <hr />
          <button role="menuitem" type="button" className="danger-item" onClick={onSignOut}><LogOut size={16} aria-hidden="true" /> {t('user.signOut')}</button>
        </div>
      )}
    </div>
  );
}
