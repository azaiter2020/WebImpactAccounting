import { useEffect, useState } from 'react';
import { listAccounts, type Account } from './fx-revaluation';
import type { useLoads } from './use-loads';

/** The entity's accounts for a screen's choices: null while they load, empty when they cannot be had. */
export function useAccounts(token: string, entityId: string, watch: ReturnType<typeof useLoads>['watch']): Account[] | null {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  useEffect(() => {
    if (!entityId || !token) return;
    let current = true;
    watch('listAccounts', listAccounts(token, entityId).then((loaded) => { if (current) setAccounts(loaded); }, (e: unknown) => { if (current) setAccounts([]); throw e; }));
    return () => { current = false; };
  }, [entityId, token, watch]);
  return accounts;
}
