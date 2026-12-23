/**
 * The prices an item was sold at (API GET /entities/:id/items/:itemId/sales-prices) or bought at
 * (.../purchase-prices): posted invoice lines, newest first, with the lowest, highest and
 * quantity-weighted average unit price in the company's currency.
 */
import { readApiError } from './api-error';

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
