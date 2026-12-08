/**
 * The currencies a company uses: those it chose (tenant_currency) and the base
 * currency of each of its legal entities, as long as the catalogue has them
 * active (migration 20261208220000).
 */

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/** SQL true when currency `c` is in use by tenant `$tenant` (pass the placeholder, e.g. '$1'). */
export const IN_USE_SQL = (tenant: string) => `c.is_active AND (
  EXISTS (SELECT 1 FROM tenant_currency tc WHERE tc.tenant_id = ${tenant} AND tc.currency_code = c.code)
  OR EXISTS (SELECT 1 FROM legal_entity e WHERE e.tenant_id = ${tenant} AND e.base_currency = c.code))`;

/** Of `codes`, those the company does not use (unknown, inactive or not chosen), in the order given. */
export async function currenciesNotInUse(pg: Queryable, tenantId: string, codes: string[]): Promise<string[]> {
  const wanted = [...new Set(codes)];
  if (wanted.length === 0) return [];
  const found = await pg.query(
    `SELECT c.code FROM currency c WHERE c.code = ANY($2::text[]) AND ${IN_USE_SQL('$1')}`,
    [tenantId, wanted]
  );
  const inUse = new Set(found.rows.map((r) => String(r.code).trim()));
  return wanted.filter((c) => !inUse.has(c));
}
