/**
 * 外部依存のない最小限の JWT (JWS Compact) 検証 / 署名
 *
 * jose の `jwtVerify` + `createLocalJWKSet` / `SignJWT` のうち、必要なものだけを Web Crypto API で実装したもの
 * (Cloudflare Workers 環境対応)
 *
 * - 対応アルゴリズム: `EdDSA` (Ed25519), `ES256`, `ES384`, `RS256`
 * - 鍵は JWKS (公開鍵の一覧) で渡す。取得 (fetch) やキャッシュは呼び出し側で行う
 * - JWE (暗号化) や `crit` ヘッダーは扱わない (`crit` があれば拒否する)
 *
 * @example
 * ```typescript
 * import { verifyJwt } from "@nw-union/nw-utils/lib/jwt";
 *
 * const r = await verifyJwt(token, jwks, {
 *   issuer: "https://example.com",
 *   audience: "https://example.com/api",
 *   typ: "at+jwt",
 *   requiredClaims: ["exp", "sub"],
 * });
 * if (isErr(r)) return null;
 * r.value.payload.sub;
 * ```
 */
import { AuthError } from "../../error.js";
import { err, ok, type Result, type ResultAsync } from "../rslt/index.js";

// ----------------------------------------------------------------------------
// 型
// ----------------------------------------------------------------------------

/** 対応している署名アルゴリズム */
export type JwsAlg = "EdDSA" | "ES256" | "ES384" | "RS256";

/** JSON Web Key (使うものだけ。それ以外のメンバーがあってもよい) */
export type Jwk = {
  kty: string;
  kid?: string;
  alg?: string;
  use?: string;
  crv?: string;
  x?: string;
  y?: string;
  n?: string;
  e?: string;
  [key: string]: unknown;
};

/** JSON Web Key Set */
export type Jwks = { keys: Jwk[] };

export type JwtHeader = {
  alg: string;
  kid?: string;
  typ?: string;
  [key: string]: unknown;
};

export type JwtPayload = {
  iss?: string;
  sub?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  iat?: number;
  jti?: string;
  [key: string]: unknown;
};

export type JwtVerifyOptions = {
  /** iss の期待値 (どれかと一致すればよい) */
  issuer?: string | string[];
  /** aud の期待値 (aud にどれかが含まれていればよい) */
  audience?: string | string[];
  /** ヘッダーの typ の期待値 (大文字小文字と "application/" を無視して比べる) */
  typ?: string;
  /** なければ拒否するクレーム */
  requiredClaims?: string[];
  /** exp / nbf の許容誤差 (秒)。既定 0 */
  clockTolerance?: number;
  /** 現在時刻 (テスト用)。既定 `new Date()` */
  currentDate?: Date;
  /** 受け付けるアルゴリズム。既定はすべて */
  algorithms?: JwsAlg[];
};

export type JwtVerifyResult = { header: JwtHeader; payload: JwtPayload };

// ----------------------------------------------------------------------------
// 検証
// ----------------------------------------------------------------------------

/**
 * JWT を JWKS の公開鍵で検証し、ヘッダーとペイロードを返す
 *
 * 次のどれかに当てはまれば `AuthError` の Failure:
 * - 形式が JWS Compact でない / ヘッダー・ペイロードが JSON オブジェクトでない
 * - alg が未対応 (`none` を含む) / `algorithms` にない / `crit` ヘッダーがある
 * - kid・alg・kty が合う鍵が JWKS になく、どの鍵でも署名が検証できない
 * - typ・iss・aud が違う / requiredClaims がない
 * - exp を過ぎている / nbf より前 / exp・nbf・iat が数値でない
 */
export const verifyJwt = async (
  token: string,
  jwks: Jwks,
  options: JwtVerifyOptions = {},
): ResultAsync<JwtVerifyResult, AuthError> => {
  // 1. 分解
  const parts = token.split(".");
  if (parts.length !== 3) return fail("invalid JWT format");
  const [headerB64, payloadB64, signatureB64] = parts;

  const header = decodeJson(headerB64) as JwtHeader | null;
  if (!header) return fail("invalid JWT header");
  const signature = base64UrlDecode(signatureB64);
  if (!signature) return fail("invalid JWT signature encoding");

  // 2. ヘッダー
  const alg = header.alg;
  if (!isJwsAlg(alg)) return fail(`unsupported alg: ${String(alg)}`);
  if (options.algorithms && !options.algorithms.includes(alg))
    return fail(`alg not allowed: ${alg}`);
  if (header.crit !== undefined) return fail("crit header is not supported");
  if (
    options.typ !== undefined &&
    (typeof header.typ !== "string" ||
      normalizeTyp(header.typ) !== normalizeTyp(options.typ))
  )
    return fail(`unexpected typ: ${String(header.typ)}`);

  // 3. 署名 (ペイロードを信用する前に確かめる)
  const data = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const candidates = jwks.keys.filter((k) => matchesKey(k, header, alg));
  if (candidates.length === 0) return fail("no matching key in JWKS");
  let verified = false;
  for (const jwk of candidates) {
    if (await verifyWith(jwk, alg, signature, data)) {
      verified = true;
      break;
    }
  }
  if (!verified) return fail("signature verification failed");

  // 4. ペイロード
  const payload = decodeJson(payloadB64) as JwtPayload | null;
  if (!payload) return fail("invalid JWT payload");
  const claims = validateClaims(payload, options);
  if (claims.type === "Failure") return claims;

  return ok({ header, payload });
};

// ----------------------------------------------------------------------------
// 署名
// ----------------------------------------------------------------------------

/**
 * ペイロードに署名して JWT を作る (主にテスト用)
 *
 * header の alg は必須。typ を省くと "JWT"。exp / iat などはペイロードに直接入れる
 */
export const signJwt = async (
  payload: JwtPayload,
  privateKey: CryptoKey,
  header: { alg: JwsAlg; kid?: string; typ?: string },
): Promise<string> => {
  const h = { typ: "JWT", ...header };
  const input = `${encodeJson(h)}.${encodeJson(payload)}`;
  const sig = await crypto.subtle.sign(
    signParams(header.alg),
    privateKey,
    new TextEncoder().encode(input),
  );
  return `${input}.${base64UrlEncode(new Uint8Array(sig))}`;
};

// ----------------------------------------------------------------------------
// 内部
// ----------------------------------------------------------------------------

const fail = (message: string): Result<never, AuthError> =>
  err(new AuthError(`invalid JWT: ${message}`));

const ALGS: readonly string[] = ["EdDSA", "ES256", "ES384", "RS256"];
const isJwsAlg = (alg: unknown): alg is JwsAlg =>
  typeof alg === "string" && ALGS.includes(alg);

const normalizeTyp = (typ: string) =>
  typ.toLowerCase().replace(/^application\//, "");

// alg ごとの鍵の種類と Web Crypto のパラメーター
const keySpec = (
  alg: JwsAlg,
): {
  kty: string;
  crv?: string;
  import: RsaHashedImportParams | EcKeyImportParams | Algorithm;
} => {
  switch (alg) {
    case "EdDSA":
      return { kty: "OKP", crv: "Ed25519", import: { name: "Ed25519" } };
    case "ES256":
      return {
        kty: "EC",
        crv: "P-256",
        import: { name: "ECDSA", namedCurve: "P-256" },
      };
    case "ES384":
      return {
        kty: "EC",
        crv: "P-384",
        import: { name: "ECDSA", namedCurve: "P-384" },
      };
    case "RS256":
      return {
        kty: "RSA",
        import: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      };
  }
};

const signParams = (alg: JwsAlg): Algorithm | EcdsaParams => {
  switch (alg) {
    case "EdDSA":
      return { name: "Ed25519" };
    case "ES256":
      return { name: "ECDSA", hash: "SHA-256" };
    case "ES384":
      return { name: "ECDSA", hash: "SHA-384" };
    case "RS256":
      return { name: "RSASSA-PKCS1-v1_5" };
  }
};

// JWKS の鍵がこのトークンの検証に使えるか (kid・alg・use・kty・crv)
const matchesKey = (jwk: Jwk, header: JwtHeader, alg: JwsAlg): boolean => {
  const spec = keySpec(alg);
  if (header.kid !== undefined && jwk.kid !== header.kid) return false;
  if (jwk.alg !== undefined && jwk.alg !== alg) return false;
  if (jwk.use !== undefined && jwk.use !== "sig") return false;
  if (jwk.kty !== spec.kty) return false;
  if (spec.crv !== undefined && jwk.crv !== spec.crv) return false;
  return true;
};

const verifyWith = async (
  jwk: Jwk,
  alg: JwsAlg,
  signature: Uint8Array<ArrayBuffer>,
  data: Uint8Array<ArrayBuffer>,
): Promise<boolean> => {
  try {
    // 公開鍵の成分だけを渡す (key_ops などで import が失敗しないように)
    const { kty, crv, x, y, n, e } = jwk;
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty, crv, x, y, n, e } as JsonWebKey,
      keySpec(alg).import,
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(signParams(alg), key, signature, data);
  } catch {
    return false;
  }
};

const isNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

const validateClaims = (
  payload: JwtPayload,
  options: JwtVerifyOptions,
): Result<void, AuthError> => {
  for (const claim of options.requiredClaims ?? []) {
    if (payload[claim] === undefined) return fail(`missing claim: ${claim}`);
  }

  const now = Math.floor((options.currentDate ?? new Date()).getTime() / 1000);
  const tolerance = options.clockTolerance ?? 0;

  if (payload.iat !== undefined && !isNumber(payload.iat))
    return fail("iat must be a number");
  if (payload.exp !== undefined) {
    if (!isNumber(payload.exp)) return fail("exp must be a number");
    if (payload.exp <= now - tolerance) return fail("token has expired");
  }
  if (payload.nbf !== undefined) {
    if (!isNumber(payload.nbf)) return fail("nbf must be a number");
    if (payload.nbf > now + tolerance) return fail("token is not yet valid");
  }

  if (options.issuer !== undefined) {
    const issuers = toArray(options.issuer);
    if (typeof payload.iss !== "string" || !issuers.includes(payload.iss))
      return fail(`unexpected iss: ${String(payload.iss)}`);
  }

  if (options.audience !== undefined) {
    const expected = toArray(options.audience);
    const actual =
      typeof payload.aud === "string"
        ? [payload.aud]
        : Array.isArray(payload.aud)
          ? payload.aud
          : [];
    if (!actual.some((a) => expected.includes(a)))
      return fail(`unexpected aud: ${String(payload.aud)}`);
  }

  return ok(undefined);
};

const toArray = (v: string | string[]): string[] =>
  Array.isArray(v) ? v : [v];

// Base64URL (パディングなし) をバイト列に。不正な文字があれば null
const base64UrlDecode = (s: string): Uint8Array<ArrayBuffer> | null => {
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) return null;
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
};

const base64UrlEncode = (bytes: Uint8Array): string => {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

// Base64URL の JSON オブジェクトを読む。オブジェクトでなければ null
const decodeJson = (s: string): Record<string, unknown> | null => {
  const bytes = base64UrlDecode(s);
  if (!bytes) return null;
  try {
    const v: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
    return typeof v === "object" && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const encodeJson = (v: unknown): string =>
  base64UrlEncode(new TextEncoder().encode(JSON.stringify(v)));
