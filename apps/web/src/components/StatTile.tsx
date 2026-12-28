import { TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';

/** A headline figure: label, the value (the exact amount on hover), and a line under it. */
export function StatTile({ label, icon, value, exact, foot, loading, error }: {
  label: string; icon?: ReactNode; value: ReactNode; exact?: string | undefined; foot?: ReactNode;
  loading?: boolean; error?: string;
}) {
  return (
    <div className="stat-tile">
      <div className="stat-label">{icon && <span className="stat-icon" aria-hidden="true">{icon}</span>}{label}</div>
      {loading ? <div className="stat-value skeleton" aria-label="Loading">&nbsp;</div>
        : error ? <div className="stat-error"><TriangleAlert size={14} aria-hidden="true" /> {error}</div>
          : <div className="stat-value" title={exact}>{value}</div>}
      {!loading && !error && foot && <div className="stat-foot">{foot}</div>}
    </div>
  );
}
