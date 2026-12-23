'use client';

import { useEffect, useState } from 'react';
import { getLastPrices, type LastPrices } from '../lib/item-prices';

/**
 * The last prices paid to the supplier of a purchase order being entered, in its currency, or null
 * while there is no supplier, the user may not read supplier invoices, or the lookup failed.
 */
export function useLastPrices(token: string | null, entityId: string, query: { supplierId: string; currency: string } | null, allowed: boolean): LastPrices | null {
  const [last, setLast] = useState<LastPrices | null>(null);
  const supplierId = query?.supplierId ?? '';
  const currency = query?.currency ?? '';
  useEffect(() => {
    if (!token || !entityId || !allowed || !supplierId || currency.length !== 3) {
      setLast(null);
      return;
    }
    let current = true;
    getLastPrices(token, entityId, supplierId, currency).then((l) => { if (current) setLast(l); }, () => { if (current) setLast(null); });
    return () => { current = false; };
  }, [token, entityId, allowed, supplierId, currency]);
  return last;
}
