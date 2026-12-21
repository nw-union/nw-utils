/**
 * 標準の Error を継承し、種類を文字列リテラルの `type` で持つエラー
 *
 * - 標準の Error なので、スタックトレースと `cause` (元のエラー) を持ち、`throw` してもそのまま扱える
 * - `type` が文字列リテラルなので、`AppError` (判別共用体) を `match(e).with({ type: ... }).exhaustive()` で
 *   漏れなく分岐できる (クラスの継承だけでは、形が同じクラスを型で見分けられない)
 * - アプリ独自のエラーは `BaseError` を継承して `type` (文字列リテラルを返すゲッター) を持たせ、自分の判別共用体を作る
 *
 * @example
 * ```typescript
 * import { BaseError, NotFoundError, type AppError } from "@nw-union/nw-utils/lib/err";
 *
 * class ConflictError extends BaseError {
 *   get type() {
    return "ConflictError" as const;
  }
 * }
 * type MyError = AppError | ConflictError;
 *
 * const status = (e: MyError) =>
 *   match(e)
 *     .with({ type: "ValidationError" }, () => 400)
 *     .with({ type: "AuthError" }, () => 401)
 *     .with({ type: "NotFoundError" }, () => 404)
 *     .with({ type: "ConflictError" }, () => 409)
 *     .with({ type: "SystemError" }, () => 500)
 *     .exhaustive();
 * ```
 */

// ----------------------------------------------------------------------------
// 基底クラス
// ----------------------------------------------------------------------------

/**
 * エラーの基底クラス。直接は作らず、継承して `type` を文字列リテラルで持たせる
 *
 * - `name` は `type` と同じ (スタックトレースの先頭に出る。クラス名はビルドで縮められることがあるので使わない)
 * - `cause` は元のエラー (標準の Error の cause と同じ意味)。スタックトレースは連結しない
 * - `JSON.stringify` しても message・stack・cause が残る (標準の Error では列挙されず消える)
 */
export abstract class BaseError extends Error {
  /**
   * エラーの種類。継承したクラスで、文字列リテラルを返すゲッターにする
   *
   * フィールド (`readonly type = "…"`) ではなくゲッターにするのは、スタックトレースが `super()` の中で作られ、
   * そのときに `name` (= `type`) を読むため (子クラスのフィールドは `super()` の後に入る)
   */
  abstract get type(): string;
  /** 詳細 (どのフィールドがなぜだめか、など) */
  readonly details: readonly string[];
  /** 元のエラー */
  declare readonly cause?: unknown;

  constructor(
    message: string,
    details: readonly string[] = [],
    cause?: unknown,
  ) {
    super(message);
    // V8 (Cloudflare Workers・Node) はスタックの先頭に name を使うが、
    // Bun (JavaScriptCore) は name のゲッターを読まず "Error" になるので、先頭を直す
    if (this.stack?.startsWith("Error") && !this.stack.startsWith(this.name)) {
      this.stack = this.name + this.stack.slice("Error".length);
    }
    this.details = details;
    if (cause !== undefined) {
      Object.defineProperty(this, "cause", {
        value: cause,
        writable: false,
        enumerable: false,
        configurable: true,
      });
    }
  }

  override get name(): string {
    return this.type;
  }

  toJSON(): ErrorJson {
    return {
      type: this.type,
      message: this.message,
      details: this.details,
      stack: this.stack,
      ...(this.cause === undefined ? {} : { cause: toJson(this.cause) }),
    };
  }
}

/** `BaseError#toJSON` の形 */
export type ErrorJson = {
  readonly type: string;
  readonly message: string;
  readonly details: readonly string[];
  readonly stack?: string;
  readonly cause?: unknown;
};

const toJson = (cause: unknown): unknown =>
  cause instanceof BaseError
    ? cause.toJSON()
    : cause instanceof Error
      ? { name: cause.name, message: cause.message, stack: cause.stack }
      : cause;

// ----------------------------------------------------------------------------
// エラー
// ----------------------------------------------------------------------------

/** システム起因のエラー (DB・ストレージ・外部サービスなど) */
export class SystemError extends BaseError {
  get type() {
    return "SystemError" as const;
  }
}

/** バリデーションエラー */
export class ValidationError extends BaseError {
  get type() {
    return "ValidationError" as const;
  }
}

/** データが見つからないエラー */
export class NotFoundError extends BaseError {
  get type() {
    return "NotFoundError" as const;
  }
}

/** 認証エラー */
export class AuthError extends BaseError {
  get type() {
    return "AuthError" as const;
  }
}

/** ユーザー起因のエラー */
export type UserError = ValidationError | NotFoundError | AuthError;

/** このライブラリのエラー */
export type AppError = SystemError | UserError;

const APP_ERROR_TYPES: ReadonlySet<string> = new Set<AppError["type"]>([
  "SystemError",
  "ValidationError",
  "NotFoundError",
  "AuthError",
]);

// ----------------------------------------------------------------------------
// ヘルパー
// ----------------------------------------------------------------------------

/** このライブラリのエラーかどうか (型ガード) */
export const isAppError = (e: unknown): e is AppError =>
  e instanceof BaseError && APP_ERROR_TYPES.has(e.type);

/**
 * 何でも AppError にする (`rslt.try` の onError など、catch した値を Result に入れるとき用)
 *
 * AppError はそのまま返す。それ以外は SystemError にし、Error なら cause に入れる
 */
export const toAppError = (e: unknown): AppError =>
  isAppError(e)
    ? e
    : e instanceof Error
      ? new SystemError(e.message, [], e)
      : new SystemError(`unknown error: ${String(e)}`, [], e);

/** 複数の ValidationError を 1 つにまとめる (details を連結する) */
export const mergeValidationError = (
  es: readonly ValidationError[],
): ValidationError =>
  new ValidationError(
    "multiple values are invalid",
    es.flatMap((e) => e.details),
  );
