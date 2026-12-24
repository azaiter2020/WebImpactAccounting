'use client';

import { useEffect, useState } from 'react';
import { seriesFor, type Series, type SeriesType } from '../lib/document-series';

/**
 * The company's numbering series for a document, or null without one (numbers are then typed in).
 * Read again whenever `refresh` changes, so the next number shown stays current after a save.
 */
export function useSeries(token: string | null, entityId: string | null, type: SeriesType, allowed: boolean, refresh: unknown = null): Series | null {
  const [series, setSeries] = useState<Series | null>(null);
  useEffect(() => {
    if (!allowed || !token || !entityId) return;
    let current = true;
    void seriesFor(token, entityId, type).then((s) => { if (current) setSeries(s); });
    return () => { current = false; };
  }, [token, entityId, type, allowed, refresh]);
  return series;
}
