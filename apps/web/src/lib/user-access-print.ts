/**
 * The printable user access review: everyone who can sign in to the company, with their status and
 * roles, as of the day it is printed, for a reviewer to check against who should have access and sign.
 * Worked out from GET users and roles; the page (app/users/print) only lays it out.
 */
import { translate, type Locale, type MessageKey } from './i18n';
import { displayName, emailUnconfirmed, invitationPending, roleLabel, statusLabel, type Role, type User } from './users';

export type UserAccessRow = { key: string; name: string; email: string; status: string; active: boolean; notes: string[]; roles: string; added: string };
export type UserAccessDocument = {
  company: string; asOf: string; rows: UserAccessRow[];
  active: number; inactive: number; noRole: number;
  signatures: [MessageKey, MessageKey];
};

export function userAccessDocument(users: User[], roles: Role[], company: string, asOf: string, locale: Locale = 'en'): UserAccessDocument {
  const T = (key: MessageKey) => translate(locale, key);
  const roleName = (name: string) => { const role = roles.find((r) => r.name === name); return role ? roleLabel(role, locale) : name; };
  const rows = [...users]
    .sort((a, b) => displayName(a).localeCompare(displayName(b)) || a.email.localeCompare(b.email))
    .map((u) => ({
      key: u.id, name: displayName(u), email: u.email, status: statusLabel(u.status, locale), active: u.status === 'ACTIVE',
      notes: [invitationPending(u) ? T('usr.invited') : null, emailUnconfirmed(u) ? T('usr.emailUnconfirmed') : null].filter((x): x is string => !!x),
      roles: u.roles.length ? u.roles.map(roleName).sort((a, b) => a.localeCompare(b)).join(T('per.sep')) : '',
      added: u.createdAt.slice(0, 10),
    }));
  return {
    company: company.trim(), asOf, rows,
    active: rows.filter((r) => r.active).length, inactive: rows.filter((r) => !r.active).length, noRole: rows.filter((r) => !r.roles).length,
    signatures: ['valprint.sign.reviewed', 'ec.approvedBy'],
  };
}

export const USER_ACCESS_HREF = '/users/print';
