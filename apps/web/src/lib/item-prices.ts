/**
 * The prices an item was sold at (API GET /entities/:id/items/:itemId/sales-prices) or bought at
 * (.../purchase-prices): posted invoice lines, newest first, with the lowest, highest and
 * quantity-weighted average unit price in the company's currency.
 */
import { readApiError } from './api-error';
import { amountString, parseAmount } from './amounts';

type Fetch = typeof fetch;
export type PriceSide = 'sales' | 'purchases';

export type ItemPrices = {
  item: { id: string; code: string; name: string; nameAr: string | null };
  currency: string | null;
  lines: Array<{
    invoiceId: string; invoiceNumber: string; date: string; partyId: string; partyCode: string; partyName: string; partyNameAr: string | null;
    quantity: string; unitPrice: string; currency: string; unitPriceFunctional: string;
  }>;
  summary: { lowest: string; highest: string; average: string; quantity: string } | null;
};

const ROUTES: Record<PriceSide, string> = { sales: 'sales-prices', purchases: 'purchase-prices' };

export async function getItemPrices(token: string | null, entityId: string, itemId: string, side: PriceSide, fetcher: Fetch = fetch): Promise<ItemPrices> {
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/items/${encodeURIComponent(itemId)}/${ROUTES[side]}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, 'Unable to load the prices');
  return response.json();
}

/** Where an invoice of the side opens. */
export const invoiceHref = (side: PriceSide, invoiceId: string) => `/${side === 'sales' ? 'ar' : 'ap'}/invoices?id=${encodeURIComponent(invoiceId)}`;

/** Which sides this user may see: sales for customer-invoice readers, purchases for supplier-invoice readers. */
export const priceSides = (readSales: boolean, readPurchases: boolean): PriceSide[] =>
  [...(readSales ? ['sales' as const] : []), ...(readPurchases ? ['purchases' as const] : [])];

/** The last price paid to a supplier for each item, in one currency (GET .../suppliers/:id/last-prices). */
export type LastPrices = { currency: string; prices: Array<{ itemId: string; unitPrice: string; date: string; invoiceNumber: string }> };

export async function getLastPrices(token: string | null, entityId: string, supplierId: string, currency: string, fetcher: Fetch = fetch): Promise<LastPrices> {
  const query = new globalThis.URLSearchParams({ currency });
  const response = await fetcher(`/api/v1/entities/${encodeURIComponent(entityId)}/suppliers/${encodeURIComponent(supplierId)}/last-prices?${query}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, 'Unable to load the prices');
  return response.json();
}

/** The last prices by item, as typed text ('1.2500' -> '1.25'), for order lines to start at. */
export function lastPriceMap(last: LastPrices | null): Record<string, string> {
  if (!last) return {};
  return Object.fromEntries(last.prices.map((p) => [p.itemId, amountString(parseAmount(p.unitPrice) ?? BigInt(0))]));
}
