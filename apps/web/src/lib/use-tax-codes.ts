import { useEffect, useState } from 'react';
import { listTaxCodes, type TaxCode } from './tax-codes';

/** The company's tax codes for a form's lines, loaded once `wanted`; none if they cannot be read (tax is then typed, as without codes). */
export function useTaxCodes(token: string, entityId: string, wanted: boolean): TaxCode[] {
  const [codes, setCodes] = useState<TaxCode[]>([]);
  useEffect(() => {
    if (!token || !entityId || !wanted) return;
    let current = true;
    listTaxCodes(token, entityId).then((list) => { if (current) setCodes(list); }, () => { /* Then lines name no code. */ });
    return () => { current = false; };
  }, [token, entityId, wanted]);
  return codes;
}
