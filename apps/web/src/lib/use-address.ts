import { useEffect, useState } from 'react';

/** What the screen's address asks for, read once in the browser: null until then, so nothing opens before it is known. */
export function useAddress(): globalThis.URLSearchParams | null {
  const [params, setParams] = useState<globalThis.URLSearchParams | null>(null);
  useEffect(() => { setParams(new URL(globalThis.location.href).searchParams); }, []);
  return params;
}

/** A record named in the address, or null when there is none or it is not an id. */
export function addressId(params: { get(name: string): string | null } | null, key: string): string | null {
  const value = params?.get(key);
  return value && /^[0-9a-f-]{36}$/i.test(value) ? value : null;
}
