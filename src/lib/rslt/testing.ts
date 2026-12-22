/**
 * テストで Result を扱うための関数 (`*.test.ts` からだけ使う)
 *
 * 例外を投げる `unwrap` をアプリのコードで使わないよう、`lib/rslt` からは export せず、別のサブパスにしている
 *
 * @example
 * ```typescript
 * import { errAsync, okAsync, unwrap, unwrapErr } from "@nw-union/nw-utils/lib/rslt/testing";
 *
 * expect(unwrap(newEmail("a@example.com"))).toBe("a@example.com");
 * expect(unwrapErr(newEmail("invalid")).type).toBe("ValidationError");
 *
 * const repo: UserRepo = {
 *   find: () => okAsync(user),
 *   save: () => errAsync(new SystemError("db is down")),
 * };
 * ```
 */
import { err, isErr, ok, type Result, type ResultAsync } from "./result.js";

/**
 * 成功値を取り出す。失敗なら例外にする (テストを落とす)。元のエラーは `cause` に入る
 */
export const unwrap = <T, E>(r: Result<T, E>): T => {
  if (isErr(r)) {
    throw new Error(`Success を期待したが Failure: ${show(r.error)}`, {
      cause: r.error,
    });
  }
  return r.value;
};

/**
 * エラーを取り出す。成功なら例外にする (テストを落とす)
 */
export const unwrapErr = <T, E>(r: Result<T, E>): E => {
  if (isErr(r)) return r.error;
  throw new Error(`Failure を期待したが Success: ${show(r.value)}`);
};

/**
 * 成功の ResultAsync を作る (fake の Port で使う)
 */
export function okAsync(): ResultAsync<void, never>;
export function okAsync<T>(value: T): ResultAsync<T, never>;
export function okAsync<T>(value?: T): ResultAsync<T | undefined, never> {
  return Promise.resolve(ok(value));
}

/**
 * 失敗の ResultAsync を作る (fake の Port で使う)
 */
export const errAsync = <E>(error: E): ResultAsync<never, E> =>
  Promise.resolve(err(error));

/**
 * 例外のメッセージに載せる文字列にする
 *
 * 標準の Error は JSON にすると `{}` になるので、文字列にする。JSON にできない値 (BigInt や循環参照) も同じ
 */
const show = (value: unknown): string => {
  if (value instanceof Error) return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};
