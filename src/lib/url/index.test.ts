import { describe, expect, it } from "bun:test";
import { isErr, ok } from "../rslt/index.js";
import { base64urlToBytes, bytesToBase64url, isHttpUrl } from "./index.js";

describe("isHttpUrl", () => {
  it.each([
    "https://example.com",
    "http://localhost:3000/a?b=c#d",
    "HTTPS://EXAMPLE.COM",
  ])("%s は true", (value) => {
    expect(isHttpUrl(value)).toBe(true);
  });

  it.each([
    "javascript:alert(1)",
    " javascript:alert(1)",
    "data:text/html,a",
    "ftp://example.com",
    "/path",
    "//example.com",
    "example.com",
    "",
  ])("%s は false", (value) => {
    expect(isHttpUrl(value)).toBe(false);
  });
});

describe("bytesToBase64url / base64urlToBytes", () => {
  it.each([
    [[], ""],
    [[0], "AA"],
    [[0, 0], "AAA"],
    [[0, 0, 0], "AAAA"],
    [[0xfb, 0xff, 0xfe], "-__-"],
  ])("%j と %s を相互に変換する", (src, text) => {
    const bytes = new Uint8Array(src);
    expect(bytesToBase64url(bytes)).toBe(text);
    expect(base64urlToBytes(text)).toEqual(ok(bytes));
  });

  it("大きなバイト列も変換できる", () => {
    const bytes = new Uint8Array(1_000_000).map((_, i) => i % 256);
    const r = base64urlToBytes(bytesToBase64url(bytes));
    expect(!isErr(r) && Buffer.from(r.value).equals(bytes)).toBe(true);
  });

  it.each(["A", "AAAAA", "AA==", "+/+/", "AA A", "AA\n", "あ"])(
    "%j は Failure",
    (value) => {
      expect(isErr(base64urlToBytes(value))).toBe(true);
    },
  );
});
