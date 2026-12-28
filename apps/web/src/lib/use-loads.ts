import { useCallback, useMemo, useRef, useState } from 'react';
import { ApiError } from './api-error';

/** A refusal the menu already explains (no permission, or the module is off): not a failure worth a "Try again". */
export const isRefusal = (error: unknown) => error instanceof ApiError && error.status === 403;

/**
 * For a screen that fills itself from several calls: a part that fails is shown empty, and the
 * screen says so (LoadProblem) instead of letting an empty list pass for "there is nothing".
 * "Try again" changes `settle` and `watch`, so an effect that depends on them loads again.
 */
export function useLoads() {
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [attempt, setAttempt] = useState(0);
  const note = useCallback((name: string, bad: boolean) => {
    setFailed((now) => {
      if (now.has(name) === bad) return now;
      const next = new Set(now);
      if (bad) next.add(name); else next.delete(name);
      return next;
    });
  }, []);
  /** The answer, or `empty` when it cannot be had. `name` tells the parts of the screen apart. */
  const settle = useCallback(async <T, E>(name: string, answer: Promise<T>, empty: E): Promise<T | E> => {
    try {
      const value = await answer;
      note(name, false);
      return value;
    } catch (error) {
      note(name, !isRefusal(error));
      return empty;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `attempt`: a new function is what makes the screen load again
  }, [note, attempt]);
  /** For a call whose answer its own `then` puts away: only notes whether it failed. */
  const watch = useCallback((name: string, handled: Promise<unknown>) => { void settle(name, handled, undefined); }, [settle]);
  const retry = useCallback(() => { setFailed(new Set()); setAttempt((n) => n + 1); }, []);
  return useMemo(() => ({ failed: failed.size > 0, settle, watch, retry }), [failed, settle, watch, retry]);
}

/**
 * For a list that loads again when its filter changes: `const latest = begin()` before the call,
 * and `if (!latest()) return` after it, so a slow answer to an earlier filter cannot replace a later one.
 */
export function useLatest() {
  const count = useRef(0);
  return useCallback(() => {
    const mine = ++count.current;
    return () => mine === count.current;
  }, []);
}
