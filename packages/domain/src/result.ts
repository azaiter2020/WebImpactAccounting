export type Result<T, E = Error> =
  | { ok: true; value: T }
  | { ok: false; error: E };

export const Result = {
  ok<T>(value: T): Result<T, never> {
    return { ok: true, value };
  },

  err<E>(error: E): Result<never, E> {
    return { ok: false, error };
  },

  isOk<T, E>(result: Result<T, E>): result is { ok: true; value: T } {
    return result.ok;
  },

  isErr<T, E>(result: Result<T, E>): result is { ok: false; error: E } {
    return !result.ok;
  },

  map<T, U, E>(result: Result<T, E>, fn: (value: T) => U): Result<U, E> {
    if (result.ok) {
      return Result.ok(fn(result.value));
    }
    return result;
  },

  mapErr<T, E, F>(result: Result<T, E>, fn: (error: E) => F): Result<T, F> {
    if (!result.ok) {
      return Result.err(fn(result.error));
    }
    return result;
  },

  flatMap<T, U, E>(result: Result<T, E>, fn: (value: T) => Result<U, E>): Result<U, E> {
    if (result.ok) {
      return fn(result.value);
    }
    return result;
  },

  unwrap<T, E>(result: Result<T, E>): T {
    if (!result.ok) {
      throw result.error;
    }
    return result.value;
  },

  unwrapOr<T, E>(result: Result<T, E>, defaultValue: T): T {
    return result.ok ? result.value : defaultValue;
  },

  match<T, U, E>(
    result: Result<T, E>,
    onOk: (value: T) => U,
    onErr: (error: E) => U
  ): U {
    return result.ok ? onOk(result.value) : onErr(result.error);
  },

  async asyncMap<T, U, E>(
    result: Result<T, E>,
    fn: (value: T) => Promise<U>
  ): Promise<Result<U, E>> {
    if (result.ok) {
      return Result.ok(await fn(result.value));
    }
    return result;
  },

  async asyncFlatMap<T, U, E>(
    result: Result<T, E>,
    fn: (value: T) => Promise<Result<U, E>>
  ): Promise<Result<U, E>> {
    if (result.ok) {
      return fn(result.value);
    }
    return result;
  },
};

export type AsyncResult<T, E = Error> = Promise<Result<T, E>>;

export function toResult<T>(promise: Promise<T>): AsyncResult<T, Error> {
  return promise.then(Result.ok).catch(Result.err);
}

export function combineResults<T, E>(
  results: Result<T, E>[]
): Result<T[], E> {
  const values: T[] = [];
  for (const result of results) {
    if (!result.ok) {
      return result;
    }
    values.push(result.value);
  }
  return Result.ok(values);
}

export function partitionResults<T, E>(
  results: Result<T, E>[]
): { ok: T[]; err: E[] } {
  const ok: T[] = [];
  const err: E[] = [];
  for (const result of results) {
    if (result.ok) {
      ok.push(result.value);
    } else {
      err.push(result.error);
    }
  }
  return { ok, err };
}