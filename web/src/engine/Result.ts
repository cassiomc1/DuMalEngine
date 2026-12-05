/**
 * Result Type for Error Handling
 *
 * A discriminated union type that represents either a successful value or an error.
 * This avoids exceptions for expected error conditions and makes error handling explicit.
 *
 * @example
 * ```ts
 * function parseJson<T>(json: string): Result<T, SyntaxError> {
 *   try {
 *     return { ok: true, value: JSON.parse(json) };
 *   } catch (e) {
 *     return { ok: false, error: e as SyntaxError };
 *   }
 * }
 *
 * const result = parseJson('{"valid": true}');
 * if (result.ok) {
 *   console.log(result.value);
 * } else {
 *   console.error(result.error.message);
 * }
 * ```
 */
export type Result<T, E = Error> =
  | { ok: true; value: T }
  | { ok: false; error: E };

/**
 * Creates a successful Result.
 */
export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

/**
 * Creates a failed Result.
 */
export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

/**
 * Maps a Result value through a function if successful.
 */
export function map<T, U, E>(result: Result<T, E>, fn: (value: T) => U): Result<U, E> {
  if (result.ok) {
    return ok(fn(result.value));
  }
  return result;
}

/**
 * Flat-maps a Result through a function that returns a Result.
 */
export function flatMap<T, U, E>(result: Result<T, E>, fn: (value: T) => Result<U, E>): Result<U, E> {
  if (result.ok) {
    return fn(result.value);
  }
  return result;
}

/**
 * Unwraps a Result, throwing if it's an error.
 * Use sparingly - prefer pattern matching with if/else.
 */
export function unwrap<T, E>(result: Result<T, E>): T {
  if (result.ok) {
    return result.value;
  }
  throw result.error;
}

/**
 * Returns the value if successful, or a default if failed.
 */
export function unwrapOr<T, E>(result: Result<T, E>, defaultValue: T): T {
  return result.ok ? result.value : defaultValue;
}

/**
 * Runs a function and wraps any thrown error in a Result.
 */
export function tryCatch<T>(fn: () => T): Result<T, Error> {
  try {
    return ok(fn());
  } catch (e) {
    return err(e instanceof Error ? e : new Error(String(e)));
  }
}

/**
 * Runs an async function and wraps any thrown error in a Result.
 */
export async function tryCatchAsync<T>(fn: () => Promise<T>): Promise<Result<T, Error>> {
  try {
    return ok(await fn());
  } catch (e) {
    return err(e instanceof Error ? e : new Error(String(e)));
  }
}
