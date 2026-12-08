'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  loadSession, refreshDelay, refreshSession, saveSession, sessionFromEnv, signOutOnServer, tokenExpiry, type Session,
} from '../lib/session';
import { sessionEndedUrl, watchSessionEnded } from '../lib/session-ended';
import { ACCESS_REFRESH_MS, accessFromToken, loadAccess, sameAccess, type Access } from '../lib/access';

type SessionContext = {
  /** False until the stored session has been read (on the first render in the browser). */
  ready: boolean;
  session: Session | null;
  /** The access token for the screens; empty while the user must change their password (the API would refuse it). */
  token: string;
  entityId: string;
  /** Replaces the session (after signing in or choosing an entity) and stores it for this tab. */
  setSession: (session: Session | null) => void;
  signOut: () => Promise<void>;
  /** The roles and permissions held now (GET /me, kept fresh); the token's copy until it answers; null when unknown. */
  access: Access | null;
};

const Context = createContext<SessionContext | null>(null);

const store = () => globalThis.sessionStorage;

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [session, setSessionState] = useState<Session | null>(null);
  const [access, setAccess] = useState<Access | null>(null);

  const setSession = useCallback((next: Session | null) => {
    saveSession(store(), next && next.refreshToken ? next : null);
    setSessionState(next);
  }, []);

  useEffect(() => {
    // Read once in the browser; the server render has no storage.
    setSessionState(loadSession(store()) ?? sessionFromEnv(process.env['NEXT_PUBLIC_API_TOKEN'], process.env['NEXT_PUBLIC_ENTITY_ID']));
    setReady(true);
  }, []);

  // The API ended the session (removed, suspended, password reset): forget it and go to sign-in.
  useEffect(() => watchSessionEnded(globalThis, (reason) => {
    saveSession(store(), null);
    setSessionState(null);
    const { pathname, search } = globalThis.location;
    globalThis.location.assign(sessionEndedUrl(reason, `${pathname}${search}`));
  }), []);

  // Refresh the access token a minute before it expires; a failed refresh ends the session.
  useEffect(() => {
    if (!session?.refreshToken) return;
    const expiresAt = tokenExpiry(session.accessToken);
    if (expiresAt === null) return;
    const timer = globalThis.setTimeout(() => {
      refreshSession(session).then(setSession, () => setSession(null));
    }, refreshDelay(expiresAt, Date.now()));
    return () => globalThis.clearTimeout(timer);
  }, [session, setSession]);

  // Keep the menu in step with the roles held now: read /me on load, after each token
  // refresh, when the tab is shown again, and every minute while it is open.
  const accessToken = session?.user?.passwordChangeRequired ? '' : session?.accessToken ?? '';
  useEffect(() => {
    if (!accessToken) { setAccess(null); return; }
    let current = true;
    const keep = (next: Access | null) => { if (current) setAccess((prev) => (sameAccess(prev, next) ? prev : next)); };
    keep(accessFromToken(accessToken));
    const reload = () => { loadAccess(accessToken).then(keep, () => undefined); };
    reload();
    const timer = globalThis.setInterval(reload, ACCESS_REFRESH_MS);
    const onVisible = () => { if (globalThis.document.visibilityState === 'visible') reload(); };
    globalThis.document.addEventListener('visibilitychange', onVisible);
    globalThis.addEventListener('focus', reload);
    return () => {
      current = false;
      globalThis.clearInterval(timer);
      globalThis.document.removeEventListener('visibilitychange', onVisible);
      globalThis.removeEventListener('focus', reload);
    };
  }, [accessToken]);

  const signOut = useCallback(async () => {
    if (session) await signOutOnServer(session).catch(() => undefined);
    setSession(null);
  }, [session, setSession]);

  const value = useMemo<SessionContext>(() => ({
    ready, session, setSession, signOut, access,
    token: session?.user?.passwordChangeRequired ? '' : session?.accessToken ?? '',
    entityId: session?.entityId ?? '',
  }), [ready, session, setSession, signOut, access]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSession(): SessionContext {
  const context = useContext(Context);
  if (!context) throw new Error('useSession needs the SessionProvider (app/layout.tsx)');
  return context;
}
