'use client';

import { useEffect, useState } from 'react';
import { seriesFor, type Series, type SeriesType } from '../lib/document-series';

/**
 * The company's numbering series for a document, or null when it stopped it (numbers are then typed in).
 * Read again whenever `refresh` changes, so the next number shown stays current after a save, and
 * whenever the document's `date` does: a series may restart each year or month.
 */
export function useSeries(token: string | null, entityId: string | null, type: SeriesType, allowed: boolean, refresh: unknown = null, date: string | null = null): Series | null {
  const [series, setSeries] = useState<Series | null>(null);
  useEffect(() => {
    if (!allowed || !token || !entityId) return;
    let current = true;
    void seriesFor(token, entityId, type, date).then((s) => { if (current) setSeries(s); });
    return () => { current = false; };
  }, [token, entityId, type, allowed, refresh, date]);
  return series;
}
