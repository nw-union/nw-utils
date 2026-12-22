import { describe, expect, it } from "bun:test";
import { ValidationError } from "../err/index.js";
import { err, ok, type Result, type ResultAsync } from "./index.js";
import { errAsync, okAsync, unwrap, unwrapErr } from "./testing.js";

const ok1: Result<number, string> = ok(1);
const ng: Result<number, string> = err("ng");

describe("unwrap", () => {
  it("成功値を返す", () => {
    const value: number = unwrap(ok1);
    expect(value).toBe(1);
  });

  it("失敗なら例外にする", () => {
    expect(() => unwrap(ng)).toThrow('Success を期待したが Failure: "ng"');
  });

  it("エラーのメッセージを載せ、元のエラーを cause に入れる", () => {
    const error = new ValidationError("bad email");
    try {
      unwrap(err(error));
    } catch (e) {
      expect((e as Error).message).toContain("ValidationError: bad email");
      expect((e as Error).cause).toBe(error);
      return;
    }
    throw new Error("例外にならなかった");
  });
});

describe("unwrapErr", () => {
  it("エラーを返す", () => {
    const error: string = unwrapErr(ng);
    expect(error).toBe("ng");
  });

  it("成功なら例外にする (JSON にできない値でも)", () => {
    const message = "Failure を期待したが Success: 1";
    expect(() => unwrapErr(ok1)).toThrow(message);
    expect(() => unwrapErr(ok(1n))).toThrow(message);
    expect(() => unwrapErr(ok())).toThrow("Success: undefined");
  });
});

describe("okAsync / errAsync", () => {
  it("ResultAsync を返す", async () => {
    const a: ResultAsync<number, string> = okAsync(1);
    const b: ResultAsync<void, string> = okAsync();
    const c: ResultAsync<number, string> = errAsync("ng");
    expect(await a).toEqual(ok(1));
    expect(await b).toEqual(ok());
    expect(await c).toEqual(err("ng"));
  });
});
