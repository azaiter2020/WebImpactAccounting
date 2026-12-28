'use client';

import { useEffect, useRef } from 'react';

const UUID = /^[0-9a-f-]{36}$/i;

/**
 * Opens the record named in the address (?id=, from a notification or a link) once the
 * screen is `ready`, and only that once: the access token is renewed while the screen is
 * open, which must not bring the record back over what the user has opened since.
 */
export function useRecordInAddress(ready: boolean, open: (id: string) => void): void {
  const done = useRef(false);
  useEffect(() => {
    if (!ready || done.current) return;
    done.current = true;
    const id = new URL(globalThis.location.href).searchParams.get('id');
    if (id && UUID.test(id)) open(id);
  });
}
