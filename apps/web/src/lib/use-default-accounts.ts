import { useEffect, useState } from 'react';
import { NO_DEFAULT_ACCOUNTS, getDefaultAccounts, type DefaultAccounts } from './default-accounts';

/** The company's default accounts for a form, loaded once `wanted`; none if they cannot be read (every account is then asked for, as without any). */
export function useDefaultAccounts(token: string | null, entityId: string, wanted: boolean): DefaultAccounts {
  const [defaults, setDefaults] = useState<DefaultAccounts>(NO_DEFAULT_ACCOUNTS);
  useEffect(() => {
    if (!token || !entityId || !wanted) return;
    let current = true;
    getDefaultAccounts(token, entityId).then((found) => { if (current) setDefaults(found); }, () => { if (current) setDefaults(NO_DEFAULT_ACCOUNTS); });
    return () => { current = false; };
  }, [token, entityId, wanted]);
  return defaults;
}
