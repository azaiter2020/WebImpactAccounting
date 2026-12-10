import type { ReactNode } from 'react';
import { screenIcon, type SidebarKey } from '../lib/navigation';

/**
 * A screen's title block: the screen's menu icon, its title, a line saying what
 * it is for, and the screen's main actions on the right.
 */
export function PageHeader({ screen, title, subtitle, actions, actionsClassName }: {
  screen?: SidebarKey; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode;
  /** Extra classes for the actions, e.g. no-print. */
  actionsClassName?: string;
}) {
  const Icon = screen ? screenIcon(screen) : null;
  return (
    <div className="topbar page-header">
      <div className="page-title">
        {Icon && <span className="page-icon" aria-hidden="true"><Icon size={20} /></span>}
        <div>
          <h1>{title}</h1>
          {subtitle && <p className="subtitle">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className={actionsClassName ? `topbar-actions ${actionsClassName}` : 'topbar-actions'}>{actions}</div>}
    </div>
  );
}
