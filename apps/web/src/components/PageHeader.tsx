'use client';

import type { ReactNode } from 'react';
import { MESSAGES, type MessageKey } from '../lib/i18n';
import { screenBlocked } from '../lib/access';
import { screenHref, screenIcon, screenLabel, type SidebarKey } from '../lib/navigation';
import { useLocale } from './LocaleProvider';
import { usePageTitle } from './PageTitle';
import { useSession } from './SessionProvider';

/**
 * A screen's title block: the screen's menu icon, its title, a line saying what
 * it is for, and the screen's main actions on the right. In Arabic the title is
 * the screen's Arabic name; without a `subtitle`, the line is the screen's
 * `page.<screen>` text from the catalogue. When the user may not open the screen (the menu
 * does not offer it, but the address was typed or kept), a note under the title says so, and
 * says when it is because its module is switched off for the company.
 */
export function PageHeader({ screen, title, subtitle, actions, actionsClassName }: {
  screen?: SidebarKey; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode;
  /** Extra classes for the actions, e.g. no-print. */
  actionsClassName?: string;
}) {
  const { locale, t } = useLocale();
  const Icon = screen ? screenIcon(screen) : null;
  const shownTitle = screen && locale === 'ar' && typeof title === 'string' ? screenLabel(screen, title, locale) : title;
  usePageTitle(typeof shownTitle === 'string' ? shownTitle : null);
  const pageKey = screen ? (`page.${screen}` as MessageKey) : null;
  const shownSubtitle = subtitle ?? (pageKey && pageKey in MESSAGES.en ? t(pageKey) : undefined);
  const { access } = useSession();
  const href = screen ? screenHref(screen) : null;
  const blocked = href ? screenBlocked(href, access) : null;
  return (
    <>
    <div className="topbar page-header">
      <div className="page-title">
        {Icon && <span className="page-icon" aria-hidden="true"><Icon size={20} /></span>}
        <div>
          <h1>{shownTitle}</h1>
          {shownSubtitle && <p className="subtitle">{shownSubtitle}</p>}
        </div>
      </div>
      {actions && <div className={actionsClassName ? `topbar-actions ${actionsClassName}` : 'topbar-actions'}>{actions}</div>}
    </div>
    {blocked && (
      <p className="warning-text" role="note">
        {blocked.reason === 'off'
          ? t('screen.moduleOff', { module: t(`mod.${blocked.module}` as MessageKey) })
          : t('screen.notOpen')}
      </p>
    )}
    </>
  );
}
