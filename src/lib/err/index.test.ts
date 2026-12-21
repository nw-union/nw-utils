import { describe, expect, it } from "bun:test";
import { match } from "../match/index.js";
import {
  type AppError,
  AuthError,
  BaseError,
  isAppError,
  mergeValidationError,
  NotFoundError,
  SystemError,
  toAppError,
  ValidationError,
} from "./index.js";

class ConflictError extends BaseError {
  get type() {
    return "ConflictError" as const;
  }
}

describe("BaseError", () => {
  it("標準の Error で, type・name・message・details を持つ", () => {
    const e = new ValidationError("name is invalid", ["name: too long"]);

    expect(e).toBeInstanceOf(Error);
    expect(e).toBeInstanceOf(BaseError);
    expect(e).toBeInstanceOf(ValidationError);
    expect(e).not.toBeInstanceOf(NotFoundError);
    expect(e.type).toBe("ValidationError");
    expect(e.name).toBe("ValidationError");
    expect(e.message).toBe("name is invalid");
    expect(e.details).toEqual(["name: too long"]);
    expect(e.stack).toContain("ValidationError: name is invalid");
  });

  it("details と cause は省略できる", () => {
    const e = new NotFoundError("user not found");

    expect(e.details).toEqual([]);
    expect(e.cause).toBeUndefined();
    expect("cause" in e).toBe(false);
  });

  it("cause に元のエラーを持つ", () => {
    const cause = new Error("connection refused");
    const e = new SystemError("db error", [], cause);

    expect(e.cause).toBe(cause);
    expect(Object.keys(e)).not.toContain("cause");
  });

  it("JSON にしても message・stack・cause が残る", () => {
    const e = new SystemError("db error", ["users"], new Error("boom"));
    const json = JSON.parse(JSON.stringify(e));

    expect(json.type).toBe("SystemError");
    expect(json.message).toBe("db error");
    expect(json.details).toEqual(["users"]);
    expect(json.stack).toContain("SystemError: db error");
    expect(json.cause.message).toBe("boom");
    expect(json.cause.stack).toContain("boom");
  });

  it("cause が BaseError なら入れ子で JSON になる", () => {
    const inner = new AuthError("expired");
    const json = JSON.parse(
      JSON.stringify(new SystemError("outer", [], inner)),
    );

    expect(json.cause.type).toBe("AuthError");
    expect(json.cause.message).toBe("expired");
  });

  it("throw して catch できる", () => {
    expect(() => {
      throw new AuthError("no token");
    }).toThrow(AuthError);
  });
});

describe("判別共用体", () => {
  const status = (e: AppError | ConflictError) =>
    match(e)
      .with({ type: "ValidationError" }, () => 400)
      .with({ type: "AuthError" }, () => 401)
      .with({ type: "NotFoundError" }, () => 404)
      .with({ type: "ConflictError" }, () => 409)
      .with({ type: "SystemError" }, () => 500)
      .exhaustive();

  it("type で漏れなく分岐できる (アプリ独自のエラーも)", () => {
    expect(status(new ValidationError("x"))).toBe(400);
    expect(status(new AuthError("x"))).toBe(401);
    expect(status(new NotFoundError("x"))).toBe(404);
    expect(status(new ConflictError("x"))).toBe(409);
    expect(status(new SystemError("x"))).toBe(500);
  });

  it("type で絞り込める", () => {
    const e: AppError = new ValidationError("x", ["a"]);
    if (e.type === "ValidationError") {
      const v: ValidationError = e;
      expect(v.details).toEqual(["a"]);
    }
  });

  it("分岐が足りないと型エラー", () => {
    const partial = (e: AppError) =>
      match(e)
        .with({ type: "ValidationError" }, () => 400)
        // @ts-expect-error NotFoundError・AuthError・SystemError がない
        .exhaustive();
    expect(partial(new ValidationError("x"))).toBe(400);
  });
});

describe("isAppError", () => {
  it("このライブラリのエラーだけ true", () => {
    expect(isAppError(new SystemError("x"))).toBe(true);
    expect(isAppError(new ValidationError("x"))).toBe(true);
    expect(isAppError(new ConflictError("x"))).toBe(false);
    expect(isAppError(new Error("x"))).toBe(false);
    expect(isAppError({ type: "SystemError", message: "x" })).toBe(false);
    expect(isAppError("x")).toBe(false);
  });
});

describe("toAppError", () => {
  it("AppError はそのまま返す", () => {
    const e = new NotFoundError("x");
    expect(toAppError(e)).toBe(e);
  });

  it("Error は SystemError にして cause に入れる", () => {
    const cause = new TypeError("bad");
    const e = toAppError(cause);

    expect(e.type).toBe("SystemError");
    expect(e.message).toBe("bad");
    expect(e.cause).toBe(cause);
  });

  it("Error でない値も SystemError にする", () => {
    const e = toAppError("oops");

    expect(e.type).toBe("SystemError");
    expect(e.message).toBe("unknown error: oops");
    expect(e.cause).toBe("oops");
  });
});

describe("mergeValidationError", () => {
  it("details を連結した ValidationError を返す", () => {
    const e = mergeValidationError([
      new ValidationError("a", ["name: too long"]),
      new ValidationError("b", ["color: invalid", "color: empty"]),
    ]);

    expect(e.type).toBe("ValidationError");
    expect(e.details).toEqual([
      "name: too long",
      "color: invalid",
      "color: empty",
    ]);
  });
});
