import { err, ok, type Result, rslt } from "../rslt/index.js";
import { base64urlToBytes, bytesToBase64url } from "../url/index.js";

/**
 * Web Crypto API を使用した UUID v4 生成
 * (Cloudflare Workers 環境対応)
 */
export const uuidv4 = (): string => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);

  // バージョンとバリアントの設定
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // Version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // Variant bits

  // バイト配列を16進文字列に変換
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  // UUID フォーマットに整形
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
};

// --------------------------------------------
// UUID v4 短縮/復元（Base64URL）
// --------------------------------------------
/**
 * UUID文字列(例: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)をBase64URLで可逆に短縮する
 * - 出力はURLセーフな 22 文字
 * - 入力はUUID v4 前提だが、16バイトのUUIDであれば一般に動作
 */
export const toShortUuid = (uuid: string): Result<string, Error> =>
  rslt.pipe(uuidToBytes(uuid), rslt.map(bytesToBase64url));

/**
 * Base64URLで短縮されたUUID文字列(22文字)を通常のUUID表記に復元する
 */
export const fromShortUuid = (short: string): Result<string, Error> =>
  rslt.pipe(shortToBytes(short), rslt.andThen(bytesToUuid));

// ----------------------------------------------------------------------------
// Internal Utils
// ----------------------------------------------------------------------------
const uuidRegex =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

const uuidToBytes = (uuid: string): Result<Uint8Array, Error> => {
  if (!uuidRegex.test(uuid)) {
    return err(new Error(`Invalid UUID format: ${uuid}`));
  }
  const hex = uuid.replace(/-/g, "").toLowerCase();
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    const v = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(v)) return err(new Error("Invalid hex in UUID"));
    bytes[i] = v;
  }
  return ok(bytes);
};

const bytesToUuid = (bytes: Uint8Array): Result<string, Error> => {
  if (bytes.length !== 16) {
    return err(new Error(`Invalid byte length for UUID: ${bytes.length}`));
  }
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return ok(
    [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20, 32),
    ].join("-"),
  );
};

const shortToBytes = (short: string): Result<Uint8Array, Error> =>
  /^[A-Za-z0-9_-]{22,24}$/.test(short)
    ? base64urlToBytes(short)
    : err(new Error(`Invalid short UUID format: ${short}`));
