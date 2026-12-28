'use client';

import { useEffect, useState } from 'react';
import { lookupPrices, type PriceLookup } from '../lib/price-lists';

/**
 * The customer's list prices for a document being entered (customer, date, currency), or null while
 * there is no customer, the user may not read prices, or the lookup failed (lines are then priced by hand).
 */
export function usePriceLookup(token: string | null, entityId: string, query: { customerId: string; date: string; currency: string } | null, allowed: boolean): PriceLookup | null {
  const [lookup, setLookup] = useState<PriceLookup | null>(null);
  const customerId = query?.customerId ?? '';
  const date = query?.date ?? '';
  const currency = query?.currency ?? '';
  useEffect(() => {
    if (!token || !entityId || !allowed || !customerId || !/^\d{4}-\d{2}-\d{2}$/.test(date) || currency.length !== 3) {
      setLookup(null);
      return;
    }
    let current = true;
    lookupPrices(token, entityId, { customerId, date, currency }).then((l) => { if (current) setLookup(l); }, () => { if (current) setLookup(null); });
    return () => { current = false; };
  }, [token, entityId, allowed, customerId, date, currency]);
  return lookup;
}
