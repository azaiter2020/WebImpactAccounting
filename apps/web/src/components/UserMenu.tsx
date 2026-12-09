'use client';

import { Building2, ChevronDown, KeyRound, LogOut } from 'lucide-react';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import type { SessionUser } from '../lib/session';
import { userInitials, userName } from '../lib/session';

const ROLE_LABELS: Record<string, string> = {
  tenant_admin: 'Administrator', chief_accountant: 'Chief accountant', general_accountant: 'Accountant', finance_director: 'Finance director',
  ap_clerk: 'AP clerk', ar_clerk: 'AR clerk', cashier: 'Cashier', auditor: 'Auditor', external_auditor: 'External auditor', executive: 'Executive',
  payroll_officer: 'Payroll officer', procurement_officer: 'Procurement officer', sales_officer: 'Sales officer', warehouse_operator: 'Warehouse operator',
  platform_operator: 'Platform operator',
};
const roleLabel = (role: string) => ROLE_LABELS[role] ?? role.replace(/_/g, ' ');

/** The header's account button: who is signed in, and the account actions. */
export function UserMenu({ user, onSignOut }: { user: SessionUser; onSignOut: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<ComponentRef<'div'>>(null);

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
  return (
    <div className="user-menu" ref={ref}>
      <button type="button" className="user-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="avatar" aria-hidden="true">{userInitials(user)}</span>
        <span className="user-button-text">
          <strong>{userName(user)}</strong>
          {role && <span>{roleLabel(role)}</span>}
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
            <div className="menu-roles">{user.roles.map((r) => <span key={r} className="tag">{roleLabel(r)}</span>)}</div>
          )}
          <a role="menuitem" href="/sign-in"><Building2 size={16} aria-hidden="true" /> Switch company or entity</a>
          <a role="menuitem" href="/account/password"><KeyRound size={16} aria-hidden="true" /> Change password</a>
          <hr />
          <button role="menuitem" type="button" className="danger-item" onClick={onSignOut}><LogOut size={16} aria-hidden="true" /> Sign out</button>
        </div>
      )}
    </div>
  );
}
