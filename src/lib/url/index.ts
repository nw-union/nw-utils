/**
 * URL の判定と、URL に載せられる文字列 (Base64URL) への変換
 *
 * 標準 Web API だけを使うので、ブラウザでも Cloudflare Workers でも動く
 *
 * @example
 * ```typescript
 * import { base64urlToBytes, bytesToBase64url, isHttpUrl } from "@nw-union/nw-utils/lib/url";
 *
 * isHttpUrl("https://example.com"); // true
 * isHttpUrl("javascript:alert(1)"); // false
 *
 * const id = bytesToBase64url(crypto.getRandomValues(new Uint8Array(16))); // 22 文字
 * const bytes = base64urlToBytes(id); // Result<Uint8Array, Error>
 * ```
 */
import { err, ok, type Result } from "../rslt/index.js";

/**
 * http(s) の URL か
 *
 * 外から来た URL を href / src に埋め込む前に、`javascript:` などを弾くために使う。相対 URL は false
 */
export const isHttpUrl = (value: string): boolean => {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
};

/**
 * バイト列を Base64URL (パディングなし) にする
 */
export const bytesToBase64url = (bytes: Uint8Array): string => {
  // String.fromCharCode(...bytes) は、大きなバイト列だと引数が多すぎて例外になる
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};

/**
 * Base64URL (パディングなし) をバイト列に戻す。使えない文字 (`=` を含む) があるか、長さがおかしければ Failure
 */
export const base64urlToBytes = (
  value: string,
): Result<Uint8Array<ArrayBuffer>, Error> => {
  // エラーは値を載せない (鍵やトークンのことがあるため)
  if (!/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1)
    return err(new Error("Invalid Base64URL"));

  // atob はパディングがなくても読める
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return ok(bytes);
};
